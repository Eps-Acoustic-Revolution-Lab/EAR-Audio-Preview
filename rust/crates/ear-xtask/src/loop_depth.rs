use std::fs;
use std::path::{Path, PathBuf};

use syn::visit::{self, Visit};
use syn::{ExprForLoop, ExprLoop, ExprWhile, ImplItemFn, ItemFn, TraitItemFn};

use crate::violation::{collect_rust_files, CheckReport, CheckViolation};

pub const DEFAULT_MAX_LOOP_DEPTH: usize = 3;

struct LoopDepthVisitor {
    path: PathBuf,
    max_depth: usize,
    current_depth: usize,
    violations: Vec<CheckViolation>,
}

impl LoopDepthVisitor {
    fn new(path: PathBuf, max_depth: usize) -> Self {
        Self {
            path,
            max_depth,
            current_depth: 0,
            violations: Vec::new(),
        }
    }

    fn enter_loop(&mut self, line: usize, kind: &'static str) {
        self.current_depth += 1;
        if self.current_depth > self.max_depth {
            self.violations.push(CheckViolation {
                rule: "loop-depth",
                path: self.path.clone(),
                line,
                detail: format!(
                    "{kind} loop nesting depth {} exceeds max {}",
                    self.current_depth, self.max_depth
                ),
            });
        }
    }

    fn leave_loop(&mut self) {
        self.current_depth = self.current_depth.saturating_sub(1);
    }
}

impl<'ast> Visit<'ast> for LoopDepthVisitor {
    fn visit_item_fn(&mut self, node: &'ast ItemFn) {
        let saved = self.current_depth;
        self.current_depth = 0;
        visit::visit_item_fn(self, node);
        self.current_depth = saved;
    }

    fn visit_impl_item_fn(&mut self, node: &'ast ImplItemFn) {
        let saved = self.current_depth;
        self.current_depth = 0;
        visit::visit_impl_item_fn(self, node);
        self.current_depth = saved;
    }

    fn visit_trait_item_fn(&mut self, node: &'ast TraitItemFn) {
        let saved = self.current_depth;
        self.current_depth = 0;
        visit::visit_trait_item_fn(self, node);
        self.current_depth = saved;
    }

    fn visit_expr_for_loop(&mut self, node: &'ast ExprForLoop) {
        let line = node.for_token.span.start().line;
        self.enter_loop(line, "for");
        visit::visit_expr_for_loop(self, node);
        self.leave_loop();
    }

    fn visit_expr_while(&mut self, node: &'ast ExprWhile) {
        let line = node.while_token.span.start().line;
        self.enter_loop(line, "while");
        visit::visit_expr_while(self, node);
        self.leave_loop();
    }

    fn visit_expr_loop(&mut self, node: &'ast ExprLoop) {
        let line = node.loop_token.span.start().line;
        self.enter_loop(line, "loop");
        visit::visit_expr_loop(self, node);
        self.leave_loop();
    }
}

pub fn check_loop_depth_in_source(
    path: &Path,
    source: &str,
    max_depth: usize,
) -> Result<Vec<CheckViolation>, String> {
    let syntax = syn::parse_file(source)
        .map_err(|err| format!("failed to parse {}: {err}", path.display()))?;
    let mut visitor = LoopDepthVisitor::new(path.to_path_buf(), max_depth);
    visitor.visit_file(&syntax);
    Ok(visitor.violations)
}

pub fn check_loop_depth(root: &Path, max_depth: usize) -> Result<CheckReport, String> {
    let files = collect_rust_files(root)?;
    let mut report = CheckReport {
        files_checked: files.len(),
        violations: Vec::new(),
    };
    for path in files {
        let source = fs::read_to_string(&path)
            .map_err(|err| format!("failed to read {}: {err}", path.display()))?;
        let violations = check_loop_depth_in_source(&path, &source, max_depth)?;
        report.violations.extend(violations);
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    #[test]
    fn accepts_three_nested_loops() -> Result<(), String> {
        let source = r#"
            fn valid() {
                for _ in 0..2 {
                    while false {
                        loop {
                            break;
                        }
                    }
                }
            }
        "#;
        let violations = check_loop_depth_in_source(&PathBuf::from("ok.rs"), source, 3)?;
        assert!(violations.is_empty());
        Ok(())
    }

    #[test]
    fn rejects_four_nested_loops() -> Result<(), String> {
        let source = r#"
            fn too_deep() {
                for _ in 0..2 {
                    for _ in 0..2 {
                        while false {
                            loop {
                                break;
                            }
                        }
                    }
                }
            }
        "#;
        let violations = check_loop_depth_in_source(&PathBuf::from("deep.rs"), source, 3)?;
        assert_eq!(violations.len(), 1);
        assert!(violations[0].detail.contains("depth 4"));
        Ok(())
    }
}
