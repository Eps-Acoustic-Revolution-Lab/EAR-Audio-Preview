use std::fmt;
use std::path::{Path, PathBuf};

use walkdir::WalkDir;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckViolation {
    pub rule: &'static str,
    pub path: PathBuf,
    pub line: usize,
    pub detail: String,
}

impl fmt::Display for CheckViolation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "[{}] {}:{}: {}",
            self.rule,
            self.path.display(),
            self.line,
            self.detail
        )
    }
}

#[derive(Debug, Default, Clone)]
pub struct CheckReport {
    pub files_checked: usize,
    pub violations: Vec<CheckViolation>,
}

impl CheckReport {
    pub fn is_ok(&self) -> bool {
        self.violations.is_empty()
    }

    pub fn merge(&mut self, other: Self) {
        self.files_checked += other.files_checked;
        self.violations.extend(other.violations);
    }
}

pub fn collect_rust_files(root: &Path) -> Result<Vec<PathBuf>, String> {
    if !root.exists() {
        return Err(format!("path does not exist: {}", root.display()));
    }
    if root.is_file() {
        return Ok(vec![root.to_path_buf()]);
    }
    let mut files = Vec::new();
    let walker = WalkDir::new(root)
        .into_iter()
        .filter_entry(|entry| !is_ignored_dir(entry.path()));
    for entry_result in walker {
        let entry = entry_result.map_err(|err| format!("walk error: {err}"))?;
        if entry.file_type().is_file() && is_rust_file(entry.path()) {
            files.push(entry.into_path());
        }
    }
    files.sort();
    Ok(files)
}

fn is_ignored_dir(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    matches!(name, "target" | ".git" | "node_modules")
}

fn is_rust_file(path: &Path) -> bool {
    path.extension().and_then(|ext| ext.to_str()) == Some("rs")
}
