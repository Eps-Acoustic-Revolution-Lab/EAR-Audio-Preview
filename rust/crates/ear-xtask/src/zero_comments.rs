use std::fs;
use std::path::Path;

use crate::violation::{collect_rust_files, CheckReport, CheckViolation};

pub fn check_zero_comments_in_source(path: &Path, source: &str) -> Vec<CheckViolation> {
    let bytes = source.as_bytes();
    let len = bytes.len();
    let mut idx = 0_usize;
    let mut line = 1_usize;
    let mut violations = Vec::new();

    while idx < len {
        let byte = bytes[idx];
        if byte == b'\n' {
            line += 1;
            idx += 1;
            continue;
        }
        if let Some((next_idx, added_lines)) = try_skip_raw_string(bytes, idx) {
            idx = next_idx;
            line += added_lines;
            continue;
        }
        if byte == b'"' {
            let (next_idx, added_lines) = skip_quoted_string(bytes, idx);
            idx = next_idx;
            line += added_lines;
            continue;
        }
        if byte == b'\'' {
            let (next_idx, added_lines) = skip_char_or_lifetime(bytes, idx);
            idx = next_idx;
            line += added_lines;
            continue;
        }
        if byte == b'/' && idx + 1 < len {
            let next = bytes[idx + 1];
            if next == b'/' {
                let kind = classify_line_comment(bytes, idx);
                violations.push(CheckViolation {
                    rule: "zero-comments",
                    path: path.to_path_buf(),
                    line,
                    detail: format!("forbidden {kind} comment token"),
                });
                idx = skip_to_line_end(bytes, idx + 2);
                continue;
            }
            if next == b'*' {
                let kind = classify_block_comment(bytes, idx);
                violations.push(CheckViolation {
                    rule: "zero-comments",
                    path: path.to_path_buf(),
                    line,
                    detail: format!("forbidden {kind} comment token"),
                });
                let (next_idx, added_lines) = skip_block_comment(bytes, idx + 2);
                idx = next_idx;
                line += added_lines;
                continue;
            }
        }
        idx += 1;
    }

    violations
}

pub fn check_zero_comments(root: &Path) -> Result<CheckReport, String> {
    let files = collect_rust_files(root)?;
    let mut report = CheckReport {
        files_checked: files.len(),
        violations: Vec::new(),
    };
    for path in files {
        let source = fs::read_to_string(&path)
            .map_err(|err| format!("failed to read {}: {err}", path.display()))?;
        report
            .violations
            .extend(check_zero_comments_in_source(&path, &source));
    }
    Ok(report)
}

fn classify_line_comment(bytes: &[u8], idx: usize) -> &'static str {
    match bytes.get(idx + 2).copied() {
        Some(b'/') => "outer-doc-line",
        Some(b'!') => "inner-doc-line",
        _ => "line",
    }
}

fn classify_block_comment(bytes: &[u8], idx: usize) -> &'static str {
    match bytes.get(idx + 2).copied() {
        Some(b'*') => "outer-doc-block",
        Some(b'!') => "inner-doc-block",
        _ => "block",
    }
}

fn skip_to_line_end(bytes: &[u8], mut idx: usize) -> usize {
    while idx < bytes.len() && bytes[idx] != b'\n' {
        idx += 1;
    }
    idx
}

fn skip_block_comment(bytes: &[u8], mut idx: usize) -> (usize, usize) {
    let mut depth = 1_usize;
    let mut added_lines = 0_usize;
    while idx < bytes.len() && depth > 0 {
        if bytes[idx] == b'\n' {
            added_lines += 1;
            idx += 1;
            continue;
        }
        if bytes[idx] == b'/' && bytes.get(idx + 1) == Some(&b'*') {
            depth += 1;
            idx += 2;
            continue;
        }
        if bytes[idx] == b'*' && bytes.get(idx + 1) == Some(&b'/') {
            depth -= 1;
            idx += 2;
            continue;
        }
        idx += 1;
    }
    (idx, added_lines)
}

fn skip_quoted_string(bytes: &[u8], start: usize) -> (usize, usize) {
    let mut idx = start + 1;
    let mut added_lines = 0_usize;
    while idx < bytes.len() {
        match bytes[idx] {
            b'\\' => {
                if bytes.get(idx + 1) == Some(&b'\n') {
                    added_lines += 1;
                }
                idx = (idx + 2).min(bytes.len());
            }
            b'"' => return (idx + 1, added_lines),
            b'\n' => {
                added_lines += 1;
                idx += 1;
            }
            _ => idx += 1,
        }
    }
    (idx, added_lines)
}

fn is_ident_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn try_skip_raw_string(bytes: &[u8], idx: usize) -> Option<(usize, usize)> {
    let r_pos = match bytes[idx] {
        b'r' => {
            if idx > 0 && is_ident_byte(bytes[idx - 1]) {
                return None;
            }
            idx
        }
        b'b' | b'c' => {
            if idx > 0 && is_ident_byte(bytes[idx - 1]) {
                return None;
            }
            if bytes.get(idx + 1) != Some(&b'r') {
                return None;
            }
            idx + 1
        }
        _ => return None,
    };

    let mut cursor = r_pos + 1;
    let mut hashes = 0_usize;
    while cursor < bytes.len() && bytes[cursor] == b'#' {
        hashes += 1;
        cursor += 1;
    }
    if bytes.get(cursor) != Some(&b'"') {
        return None;
    }
    cursor += 1;
    let mut added_lines = 0_usize;
    while cursor < bytes.len() {
        if bytes[cursor] == b'\n' {
            added_lines += 1;
            cursor += 1;
            continue;
        }
        if bytes[cursor] == b'"' && has_following_hashes(bytes, cursor + 1, hashes) {
            return Some((cursor + 1 + hashes, added_lines));
        }
        cursor += 1;
    }
    Some((cursor, added_lines))
}

fn has_following_hashes(bytes: &[u8], start: usize, count: usize) -> bool {
    let Some(slice) = bytes.get(start..start + count) else {
        return false;
    };
    slice.iter().all(|&b| b == b'#')
}

fn skip_char_or_lifetime(bytes: &[u8], start: usize) -> (usize, usize) {
    let next = start + 1;
    let Some(&first) = bytes.get(next) else {
        return (next, 0);
    };
    if first == b'\\' {
        let mut cursor = next + 2;
        while cursor < bytes.len() && bytes[cursor] != b'\'' && bytes[cursor] != b'\n' {
            cursor += 1;
        }
        if bytes.get(cursor) == Some(&b'\'') {
            return (cursor + 1, 0);
        }
        return (next, 0);
    }
    if first != b'\'' && first != b'\n' && bytes.get(next + 1) == Some(&b'\'') {
        return (next + 2, 0);
    }
    (next, 0)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    #[test]
    fn accepts_clean_rust_including_strings_lifetimes_and_raw_strings() {
        let slash_pair = concat!("/", "/");
        let block_pair = concat!("/", "*", " inside string ", "*", "/");
        let source = format!(
            "pub fn clean<'a>(x: &'a str) -> (&'static str, &'static str, char) {{\n\
             let _ = x;\n\
             let a = \"{slash_pair} url\";\n\
             let b = r#\"{block_pair}\"#;\n\
             (a, b, '/')\n\
             }}\n"
        );
        let violations = check_zero_comments_in_source(&PathBuf::from("clean.rs"), &source);
        assert!(violations.is_empty());
    }

    #[test]
    fn rejects_line_block_and_doc_comments() {
        let line_c = concat!("/", "/", " bad");
        let outer_doc = concat!("/", "/", "/", " doc");
        let inner_doc = concat!("/", "/", "!", " inner");
        let block_c = concat!("/", "*", " block ", "*", "/");
        let source = format!(
            "{inner_doc}\n{outer_doc}\npub fn bad() {{\n{line_c}\nlet x = 1 {block_c};\nlet _ = x;\n}}\n"
        );
        let violations = check_zero_comments_in_source(&PathBuf::from("bad.rs"), &source);
        assert_eq!(violations.len(), 4);
        assert_eq!(violations[0].line, 1);
        assert_eq!(violations[1].line, 2);
        assert_eq!(violations[2].line, 4);
        assert_eq!(violations[3].line, 5);
    }
}
