use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use toml::Value;

use crate::violation::{CheckReport, CheckViolation};

#[derive(Debug, Clone)]
pub struct CrateNode {
    pub name: String,
    pub manifest_path: PathBuf,
    pub dependencies: BTreeSet<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VisitState {
    Unvisited,
    Visiting,
    Visited,
}

pub fn crate_layer(name: &str) -> Option<u8> {
    match name {
        "ear-core" => Some(0),
        "ear-protocol" | "ear-dsp" | "ear-codecs" | "ear-spatial" => Some(1),
        "ear-stft" | "ear-export" => Some(2),
        "ear-analysis" => Some(3),
        "ear-engine" | "ear-wasm" | "ear-cli" | "ear-ffi" => Some(4),
        _ => None,
    }
}

pub fn check_crate_dag(workspace_path: &Path) -> Result<CheckReport, String> {
    let manifest_paths = discover_crate_manifests(workspace_path)?;
    let mut nodes = BTreeMap::new();
    for manifest_path in manifest_paths {
        let node = parse_crate_manifest(&manifest_path)?;
        nodes.insert(node.name.clone(), node);
    }
    let violations = validate_graph(&nodes);
    Ok(CheckReport {
        files_checked: nodes.len(),
        violations,
    })
}

pub fn validate_graph(nodes: &BTreeMap<String, CrateNode>) -> Vec<CheckViolation> {
    let mut violations = Vec::new();
    check_layer_rules(nodes, &mut violations);
    check_cycles(nodes, &mut violations);
    violations
}

fn check_layer_rules(nodes: &BTreeMap<String, CrateNode>, violations: &mut Vec<CheckViolation>) {
    for node in nodes.values() {
        for dep in &node.dependencies {
            if !nodes.contains_key(dep) && !dep.starts_with("ear-") {
                continue;
            }
            if dep == "ear-xtask" {
                violations.push(CheckViolation {
                    rule: "crate-dag",
                    path: node.manifest_path.clone(),
                    line: 1,
                    detail: format!(
                        "crate '{}' must not depend on tooling crate 'ear-xtask'",
                        node.name
                    ),
                });
                continue;
            }
            if node.name == "ear-protocol" && dep != "ear-core" {
                violations.push(CheckViolation {
                    rule: "crate-dag",
                    path: node.manifest_path.clone(),
                    line: 1,
                    detail: format!(
                        "crate 'ear-protocol' may only depend on 'ear-core', found '{dep}'"
                    ),
                });
                continue;
            }
            if let (Some(src_layer), Some(dep_layer)) = (crate_layer(&node.name), crate_layer(dep))
            {
                if dep_layer >= src_layer {
                    violations.push(CheckViolation {
                        rule: "crate-dag",
                        path: node.manifest_path.clone(),
                        line: 1,
                        detail: format!(
                            "layer inversion: '{}' (layer {src_layer}) cannot depend on '{dep}' (layer {dep_layer})",
                            node.name
                        ),
                    });
                }
            }
        }
    }
}

fn check_cycles(nodes: &BTreeMap<String, CrateNode>, violations: &mut Vec<CheckViolation>) {
    let mut states: BTreeMap<String, VisitState> = nodes
        .keys()
        .map(|name| (name.clone(), VisitState::Unvisited))
        .collect();
    let mut stack = Vec::new();
    for name in nodes.keys() {
        if states.get(name).copied() == Some(VisitState::Unvisited) {
            dfs_cycle(name, nodes, &mut states, &mut stack, violations);
        }
    }
}

fn dfs_cycle(
    current: &str,
    nodes: &BTreeMap<String, CrateNode>,
    states: &mut BTreeMap<String, VisitState>,
    stack: &mut Vec<String>,
    violations: &mut Vec<CheckViolation>,
) {
    states.insert(current.to_string(), VisitState::Visiting);
    stack.push(current.to_string());
    if let Some(node) = nodes.get(current) {
        for dep in &node.dependencies {
            if !nodes.contains_key(dep) {
                continue;
            }
            match states.get(dep).copied() {
                Some(VisitState::Visiting) => {
                    let cycle = format_cycle_path(stack, dep);
                    violations.push(CheckViolation {
                        rule: "crate-dag",
                        path: node.manifest_path.clone(),
                        line: 1,
                        detail: format!("cyclic crate dependency detected: {cycle}"),
                    });
                }
                Some(VisitState::Unvisited) => {
                    dfs_cycle(dep, nodes, states, stack, violations);
                }
                _ => {}
            }
        }
    }
    stack.pop();
    states.insert(current.to_string(), VisitState::Visited);
}

fn format_cycle_path(stack: &[String], target: &str) -> String {
    let start = stack.iter().position(|item| item == target).unwrap_or(0);
    let mut path: Vec<&str> = stack[start..].iter().map(String::as_str).collect();
    path.push(target);
    path.join(" -> ")
}

fn discover_crate_manifests(workspace_path: &Path) -> Result<Vec<PathBuf>, String> {
    let (workspace_dir, root_manifest) = if workspace_path.is_file() {
        let dir = workspace_path
            .parent()
            .ok_or_else(|| format!("invalid manifest path: {}", workspace_path.display()))?;
        (dir.to_path_buf(), workspace_path.to_path_buf())
    } else {
        (
            workspace_path.to_path_buf(),
            workspace_path.join("Cargo.toml"),
        )
    };

    if !root_manifest.exists() {
        return Err(format!(
            "workspace Cargo.toml not found at {}",
            root_manifest.display()
        ));
    }
    let raw = fs::read_to_string(&root_manifest)
        .map_err(|err| format!("failed to read {}: {err}", root_manifest.display()))?;
    let parsed: Value = toml::from_str(&raw)
        .map_err(|err| format!("failed to parse {}: {err}", root_manifest.display()))?;

    let mut manifests = BTreeSet::new();
    if let Some(members) = parsed
        .get("workspace")
        .and_then(|ws| ws.get("members"))
        .and_then(Value::as_array)
    {
        for member in members {
            let Some(pattern) = member.as_str() else {
                continue;
            };
            collect_member_pattern(&workspace_dir, pattern, &mut manifests)?;
        }
    } else if parsed.get("package").is_some() {
        manifests.insert(root_manifest);
    }

    let crates_dir = workspace_dir.join("crates");
    if crates_dir.is_dir() {
        collect_child_manifests(&crates_dir, &mut manifests)?;
    }

    Ok(manifests.into_iter().collect())
}

fn collect_member_pattern(
    workspace_dir: &Path,
    pattern: &str,
    manifests: &mut BTreeSet<PathBuf>,
) -> Result<(), String> {
    if let Some(prefix) = pattern.strip_suffix(concat!("/", "*")) {
        let dir = workspace_dir.join(prefix);
        if dir.is_dir() {
            collect_child_manifests(&dir, manifests)?;
        }
        return Ok(());
    }
    let manifest = workspace_dir.join(pattern).join("Cargo.toml");
    if manifest.exists() {
        manifests.insert(manifest);
    }
    Ok(())
}

fn collect_child_manifests(dir: &Path, manifests: &mut BTreeSet<PathBuf>) -> Result<(), String> {
    let entries =
        fs::read_dir(dir).map_err(|err| format!("failed to read dir {}: {err}", dir.display()))?;
    for entry_res in entries {
        let entry = entry_res.map_err(|err| format!("dir entry error: {err}"))?;
        let candidate = entry.path().join("Cargo.toml");
        if candidate.is_file() {
            manifests.insert(candidate);
        }
    }
    Ok(())
}

fn parse_crate_manifest(path: &Path) -> Result<CrateNode, String> {
    let raw = fs::read_to_string(path)
        .map_err(|err| format!("failed to read {}: {err}", path.display()))?;
    let parsed: Value =
        toml::from_str(&raw).map_err(|err| format!("failed to parse {}: {err}", path.display()))?;
    let name = parsed
        .get("package")
        .and_then(|pkg| pkg.get("name"))
        .and_then(Value::as_str)
        .ok_or_else(|| format!("missing [package].name in {}", path.display()))?
        .to_string();

    let mut dependencies = BTreeSet::new();
    collect_dep_section(&parsed, "dependencies", &mut dependencies);
    collect_dep_section(&parsed, "build-dependencies", &mut dependencies);

    Ok(CrateNode {
        name,
        manifest_path: path.to_path_buf(),
        dependencies,
    })
}

fn collect_dep_section(parsed: &Value, section: &str, out: &mut BTreeSet<String>) {
    let Some(table) = parsed.get(section).and_then(Value::as_table) else {
        return;
    };
    for (dep_key, dep_val) in table {
        let package_name = dep_val
            .as_table()
            .and_then(|tbl| tbl.get("package"))
            .and_then(Value::as_str)
            .unwrap_or(dep_key.as_str());
        out.insert(package_name.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(name: &str, deps: &[&str]) -> (String, CrateNode) {
        (
            name.to_string(),
            CrateNode {
                name: name.to_string(),
                manifest_path: PathBuf::from(format!("{name}/Cargo.toml")),
                dependencies: deps.iter().map(|d| (*d).to_string()).collect(),
            },
        )
    }

    #[test]
    fn accepts_valid_layered_dag() {
        let nodes = BTreeMap::from([
            node("ear-core", &[]),
            node("ear-protocol", &["ear-core"]),
            node("ear-dsp", &["ear-core"]),
            node("ear-stft", &["ear-core", "ear-dsp"]),
            node("ear-analysis", &["ear-core", "ear-dsp", "ear-stft"]),
        ]);
        let violations = validate_graph(&nodes);
        assert!(violations.is_empty());
    }

    #[test]
    fn rejects_layer_inversion_and_cycles() {
        let inverted = BTreeMap::from([
            node("ear-core", &["ear-protocol"]),
            node("ear-protocol", &[]),
        ]);
        let inv_violations = validate_graph(&inverted);
        assert_eq!(inv_violations.len(), 1);
        assert!(inv_violations[0].detail.contains("layer inversion"));

        let cyclic = BTreeMap::from([node("crate-a", &["crate-b"]), node("crate-b", &["crate-a"])]);
        let cycle_violations = validate_graph(&cyclic);
        assert!(!cycle_violations.is_empty());
        assert!(cycle_violations[0].detail.contains("cyclic"));
    }
}
