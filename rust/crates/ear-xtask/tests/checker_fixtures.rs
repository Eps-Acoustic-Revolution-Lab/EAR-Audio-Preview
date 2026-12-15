#![forbid(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use ear_xtask::crate_dag::check_crate_dag;
use ear_xtask::file_lines::check_file_lines;
use ear_xtask::loop_depth::check_loop_depth;
use ear_xtask::runner::{execute_command, Command};
use ear_xtask::zero_comments::check_zero_comments;

static FIXTURE_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempFixtureDir {
    path: PathBuf,
}

impl TempFixtureDir {
    fn new(label: &str) -> Result<Self, String> {
        let seq = FIXTURE_SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("ear_xtask_{label}_{pid}_{seq}"));
        fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
        Ok(Self { path: dir })
    }

    fn write(&self, rel: &str, content: &str) -> Result<PathBuf, String> {
        let full = self.path.join(rel);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
        fs::write(&full, content).map_err(|err| err.to_string())?;
        Ok(full)
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempFixtureDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn file_lines_checker_accepts_valid_and_rejects_oversized_files() -> Result<(), String> {
    let valid_dir = TempFixtureDir::new("lines_ok")?;
    valid_dir.write("ok.rs", &"pub fn a() {}\n".repeat(12))?;
    let ok_report = check_file_lines(valid_dir.path(), 1000)?;
    assert!(ok_report.is_ok());

    let bad_dir = TempFixtureDir::new("lines_bad")?;
    bad_dir.write("huge.rs", &"pub fn a() {}\n".repeat(1005))?;
    let bad_report = check_file_lines(bad_dir.path(), 1000)?;
    assert_eq!(bad_report.violations.len(), 1);
    assert_eq!(bad_report.violations[0].rule, "file-lines");
    Ok(())
}

#[test]
fn loop_depth_checker_accepts_depth_3_and_rejects_depth_4() -> Result<(), String> {
    let valid_dir = TempFixtureDir::new("loop_ok")?;
    valid_dir.write(
        "depth3.rs",
        "pub fn ok() { for _ in 0..1 { while false { loop { break; } } } }\n",
    )?;
    let ok_report = check_loop_depth(valid_dir.path(), 3)?;
    assert!(ok_report.is_ok());

    let bad_dir = TempFixtureDir::new("loop_bad")?;
    bad_dir.write(
        "depth4.rs",
        "pub fn bad() { for _ in 0..1 { for _ in 0..1 { while false { loop { break; } } } } }\n",
    )?;
    let bad_report = check_loop_depth(bad_dir.path(), 3)?;
    assert_eq!(bad_report.violations.len(), 1);
    assert_eq!(bad_report.violations[0].rule, "loop-depth");
    Ok(())
}

#[test]
fn zero_comments_checker_accepts_clean_and_rejects_all_comment_forms() -> Result<(), String> {
    let valid_dir = TempFixtureDir::new("comments_ok")?;
    let slash_pair = concat!("/", "/");
    let valid_src = format!("pub fn ok() -> &'static str {{ \"{slash_pair}\" }}\n");
    valid_dir.write("clean.rs", &valid_src)?;
    let ok_report = check_zero_comments(valid_dir.path())?;
    assert!(ok_report.is_ok());

    let bad_dir = TempFixtureDir::new("comments_bad")?;
    let line_c = concat!("/", "/", " nope");
    let doc_c = concat!("/", "/", "/", " doc");
    let inner_c = concat!("/", "/", "!", " inner");
    let block_c = concat!("/", "*", " block ", "*", "/");
    let bad_src =
        format!("{inner_c}\n{doc_c}\npub fn bad() {{\n{line_c}\nlet _ = 1 {block_c};\n}}\n");
    bad_dir.write("dirty.rs", &bad_src)?;
    let bad_report = check_zero_comments(bad_dir.path())?;
    assert_eq!(bad_report.violations.len(), 4);
    Ok(())
}

#[test]
fn crate_dag_checker_accepts_valid_workspace_and_rejects_cycle_and_inversion() -> Result<(), String>
{
    let ok_ws = TempFixtureDir::new("dag_ok")?;
    ok_ws.write(
        "Cargo.toml",
        "[workspace]\nmembers = [\"crates/ear-core\", \"crates/ear-protocol\"]\n",
    )?;
    ok_ws.write(
        "crates/ear-core/Cargo.toml",
        "[package]\nname = \"ear-core\"\nversion = \"0.1.0\"\n",
    )?;
    ok_ws.write(
        "crates/ear-protocol/Cargo.toml",
        "[package]\nname = \"ear-protocol\"\nversion = \"0.1.0\"\n[dependencies]\near-core = { path = \"../ear-core\" }\n",
    )?;
    let ok_report = check_crate_dag(ok_ws.path())?;
    assert!(ok_report.is_ok());

    let bad_ws = TempFixtureDir::new("dag_bad")?;
    bad_ws.write(
        "Cargo.toml",
        "[workspace]\nmembers = [\"crates/ear-core\", \"crates/ear-protocol\"]\n",
    )?;
    bad_ws.write(
        "crates/ear-core/Cargo.toml",
        "[package]\nname = \"ear-core\"\nversion = \"0.1.0\"\n[dependencies]\near-protocol = { path = \"../ear-protocol\" }\n",
    )?;
    bad_ws.write(
        "crates/ear-protocol/Cargo.toml",
        "[package]\nname = \"ear-protocol\"\nversion = \"0.1.0\"\n[dependencies]\near-core = { path = \"../ear-core\" }\n",
    )?;
    let bad_report = check_crate_dag(bad_ws.path())?;
    assert!(!bad_report.is_ok());
    assert!(bad_report
        .violations
        .iter()
        .any(|v| v.detail.contains("layer inversion")));
    assert!(bad_report
        .violations
        .iter()
        .any(|v| v.detail.contains("cyclic")));
    Ok(())
}

#[test]
fn check_all_runs_all_four_checks_end_to_end() -> Result<(), String> {
    let ws = TempFixtureDir::new("check_all")?;
    ws.write(
        "Cargo.toml",
        "[workspace]\nmembers = [\"crates/ear-core\"]\n",
    )?;
    ws.write(
        "crates/ear-core/Cargo.toml",
        "[package]\nname = \"ear-core\"\nversion = \"0.1.0\"\n",
    )?;
    ws.write(
        "crates/ear-core/src/lib.rs",
        "pub fn clean() -> u32 { 1 }\n",
    )?;
    let report = execute_command(&Command::CheckAll {
        dir: ws.path().join("crates"),
        workspace: None,
        max_lines: 1000,
        max_depth: 3,
    })?;
    assert!(report.is_ok());
    Ok(())
}
