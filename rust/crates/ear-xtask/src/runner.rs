use std::path::{Path, PathBuf};

use crate::crate_dag::check_crate_dag;
use crate::file_lines::{check_file_lines, DEFAULT_MAX_FILE_LINES};
use crate::loop_depth::{check_loop_depth, DEFAULT_MAX_LOOP_DEPTH};
use crate::violation::CheckReport;
use crate::zero_comments::check_zero_comments;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    CheckFileLines {
        dir: PathBuf,
        max_lines: usize,
    },
    CheckLoopDepth {
        dir: PathBuf,
        max_depth: usize,
    },
    CheckZeroComments {
        dir: PathBuf,
    },
    CheckCrateDag {
        workspace: PathBuf,
    },
    CheckAll {
        dir: PathBuf,
        workspace: Option<PathBuf>,
        max_lines: usize,
        max_depth: usize,
    },
}

pub fn parse_args(args: &[String]) -> Result<Command, String> {
    let Some(subcmd) = args.first().map(String::as_str) else {
        return Err(usage_text().to_string());
    };
    let rest = &args[1..];
    match subcmd {
        "check-file-lines" => parse_file_lines_args(rest),
        "check-loop-depth" => parse_loop_depth_args(rest),
        "check-zero-comments" => parse_single_path(rest, "check-zero-comments")
            .map(|dir| Command::CheckZeroComments { dir }),
        "check-crate-dag" => parse_single_path(rest, "check-crate-dag")
            .map(|workspace| Command::CheckCrateDag { workspace }),
        "check-all" => parse_check_all_args(rest),
        other => Err(format!("unknown subcommand '{other}'\n\n{}", usage_text())),
    }
}

pub fn execute_command(command: &Command) -> Result<CheckReport, String> {
    match command {
        Command::CheckFileLines { dir, max_lines } => check_file_lines(dir, *max_lines),
        Command::CheckLoopDepth { dir, max_depth } => check_loop_depth(dir, *max_depth),
        Command::CheckZeroComments { dir } => check_zero_comments(dir),
        Command::CheckCrateDag { workspace } => check_crate_dag(workspace),
        Command::CheckAll {
            dir,
            workspace,
            max_lines,
            max_depth,
        } => {
            let resolved_dir = resolve_target_dir(dir)?;
            let mut combined = CheckReport::default();
            combined.merge(check_file_lines(&resolved_dir, *max_lines)?);
            combined.merge(check_loop_depth(&resolved_dir, *max_depth)?);
            combined.merge(check_zero_comments(&resolved_dir)?);
            let ws_root = match workspace {
                Some(path) => path.clone(),
                None => infer_workspace_root(&resolved_dir)?,
            };
            combined.merge(check_crate_dag(&ws_root)?);
            Ok(combined)
        }
    }
}

fn resolve_target_dir(dir: &Path) -> Result<PathBuf, String> {
    if dir.exists() {
        return Ok(dir.to_path_buf());
    }
    if let Ok(stripped) = dir.strip_prefix("rust/") {
        if stripped.exists() {
            return Ok(stripped.to_path_buf());
        }
    }
    Err(format!("target directory not found: {}", dir.display()))
}

fn infer_workspace_root(dir: &Path) -> Result<PathBuf, String> {
    let abs = if dir.is_absolute() {
        dir.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|err| format!("failed to get cwd: {err}"))?
            .join(dir)
    };
    let mut cursor = Some(abs.as_path());
    while let Some(current) = cursor {
        let candidate = current.join("Cargo.toml");
        if candidate.is_file() {
            if let Ok(content) = std::fs::read_to_string(&candidate) {
                if content.contains("[workspace]") {
                    return Ok(current.to_path_buf());
                }
            }
        }
        cursor = current.parent();
    }
    Ok(abs)
}

fn parse_file_lines_args(args: &[String]) -> Result<Command, String> {
    let (max_lines, dir) = parse_max_and_path(args, DEFAULT_MAX_FILE_LINES, "check-file-lines")?;
    Ok(Command::CheckFileLines { dir, max_lines })
}

fn parse_loop_depth_args(args: &[String]) -> Result<Command, String> {
    let (max_depth, dir) = parse_max_and_path(args, DEFAULT_MAX_LOOP_DEPTH, "check-loop-depth")?;
    Ok(Command::CheckLoopDepth { dir, max_depth })
}

fn parse_max_and_path(
    args: &[String],
    default_max: usize,
    name: &str,
) -> Result<(usize, PathBuf), String> {
    let mut max_value = default_max;
    let mut target: Option<PathBuf> = None;
    let mut idx = 0_usize;
    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--max" {
            let Some(val_str) = args.get(idx + 1) else {
                return Err(format!("{name}: --max requires a value"));
            };
            max_value = val_str
                .parse::<usize>()
                .map_err(|err| format!("{name}: invalid --max value '{val_str}': {err}"))?;
            idx += 2;
            continue;
        }
        if target.is_none() {
            target = Some(PathBuf::from(arg));
            idx += 1;
            continue;
        }
        return Err(format!("{name}: unexpected argument '{arg}'"));
    }
    let dir = target.ok_or_else(|| format!("{name}: missing <dir> argument"))?;
    Ok((max_value, dir))
}

fn parse_single_path(args: &[String], name: &str) -> Result<PathBuf, String> {
    if args.len() != 1 {
        return Err(format!("{name}: expected exactly 1 path argument"));
    }
    Ok(PathBuf::from(&args[0]))
}

fn parse_check_all_args(args: &[String]) -> Result<Command, String> {
    let mut max_lines = DEFAULT_MAX_FILE_LINES;
    let mut max_depth = DEFAULT_MAX_LOOP_DEPTH;
    let mut workspace: Option<PathBuf> = None;
    let mut dir: Option<PathBuf> = None;
    let mut idx = 0_usize;
    while idx < args.len() {
        let arg = args[idx].as_str();
        match arg {
            "--max-lines" => {
                let Some(v) = args.get(idx + 1) else {
                    return Err("check-all: --max-lines requires a value".to_string());
                };
                max_lines = v
                    .parse::<usize>()
                    .map_err(|err| format!("check-all: invalid --max-lines '{v}': {err}"))?;
                idx += 2;
            }
            "--max-loop-depth" => {
                let Some(v) = args.get(idx + 1) else {
                    return Err("check-all: --max-loop-depth requires a value".to_string());
                };
                max_depth = v
                    .parse::<usize>()
                    .map_err(|err| format!("check-all: invalid --max-loop-depth '{v}': {err}"))?;
                idx += 2;
            }
            "--workspace" => {
                let Some(v) = args.get(idx + 1) else {
                    return Err("check-all: --workspace requires a path".to_string());
                };
                workspace = Some(PathBuf::from(v));
                idx += 2;
            }
            _ => {
                if dir.is_none() {
                    dir = Some(PathBuf::from(arg));
                    idx += 1;
                } else {
                    return Err(format!("check-all: unexpected argument '{arg}'"));
                }
            }
        }
    }
    let dir = dir.ok_or_else(|| "check-all: missing <dir> argument".to_string())?;
    Ok(Command::CheckAll {
        dir,
        workspace,
        max_lines,
        max_depth,
    })
}

pub fn usage_text() -> &'static str {
    "Usage:\n  \
     ear-xtask check-file-lines [--max 1000] <dir>\n  \
     ear-xtask check-loop-depth [--max 3] <dir>\n  \
     ear-xtask check-zero-comments <dir>\n  \
     ear-xtask check-crate-dag <workspace>\n  \
     ear-xtask check-all [--workspace <path>] [--max-lines 1000] [--max-loop-depth 3] <dir>"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_subcommands() -> Result<(), String> {
        let cmd1 = parse_args(&[
            "check-file-lines".to_string(),
            "--max".to_string(),
            "500".to_string(),
            "rust/crates".to_string(),
        ])?;
        assert_eq!(
            cmd1,
            Command::CheckFileLines {
                dir: PathBuf::from("rust/crates"),
                max_lines: 500
            }
        );

        let cmd2 = parse_args(&[
            "check-loop-depth".to_string(),
            "--max".to_string(),
            "2".to_string(),
            "rust/crates".to_string(),
        ])?;
        assert_eq!(
            cmd2,
            Command::CheckLoopDepth {
                dir: PathBuf::from("rust/crates"),
                max_depth: 2
            }
        );

        let cmd3 = parse_args(&["check-zero-comments".to_string(), "rust/crates".to_string()])?;
        assert_eq!(
            cmd3,
            Command::CheckZeroComments {
                dir: PathBuf::from("rust/crates")
            }
        );

        let cmd4 = parse_args(&["check-crate-dag".to_string(), "rust".to_string()])?;
        assert_eq!(
            cmd4,
            Command::CheckCrateDag {
                workspace: PathBuf::from("rust")
            }
        );

        let cmd5 = parse_args(&["check-all".to_string(), "rust/crates".to_string()])?;
        assert_eq!(
            cmd5,
            Command::CheckAll {
                dir: PathBuf::from("rust/crates"),
                workspace: None,
                max_lines: DEFAULT_MAX_FILE_LINES,
                max_depth: DEFAULT_MAX_LOOP_DEPTH
            }
        );
        Ok(())
    }
}
