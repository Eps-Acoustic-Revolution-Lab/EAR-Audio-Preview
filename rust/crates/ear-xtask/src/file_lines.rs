use std::fs;
use std::path::Path;

use crate::violation::{collect_rust_files, CheckReport, CheckViolation};

pub const DEFAULT_MAX_FILE_LINES: usize = 1000;

pub fn count_lines(source: &str) -> usize {
    source.lines().count()
}

pub fn check_file_lines_in_source(
    path: &Path,
    source: &str,
    max_lines: usize,
) -> Option<CheckViolation> {
    let line_count = count_lines(source);
    if line_count > max_lines {
        return Some(CheckViolation {
            rule: "file-lines",
            path: path.to_path_buf(),
            line: line_count,
            detail: format!("file has {line_count} lines (max {max_lines})"),
        });
    }
    None
}

pub fn check_file_lines(root: &Path, max_lines: usize) -> Result<CheckReport, String> {
    let files = collect_rust_files(root)?;
    let mut report = CheckReport {
        files_checked: files.len(),
        violations: Vec::new(),
    };
    for path in files {
        let source = fs::read_to_string(&path)
            .map_err(|err| format!("failed to read {}: {err}", path.display()))?;
        if let Some(violation) = check_file_lines_in_source(&path, &source, max_lines) {
            report.violations.push(violation);
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    #[test]
    fn accepts_file_within_line_limit() {
        let source = "fn ok() {}\n".repeat(10);
        let result = check_file_lines_in_source(&PathBuf::from("ok.rs"), &source, 1000);
        assert!(result.is_none());
    }

    #[test]
    fn rejects_file_exceeding_line_limit() {
        let source = "fn line() {}\n".repeat(1001);
        let result = check_file_lines_in_source(&PathBuf::from("too_long.rs"), &source, 1000);
        assert!(result.is_some());
    }
}
