#![forbid(unsafe_code)]

use std::env;
use std::process::ExitCode;

use ear_xtask::runner::{execute_command, parse_args};

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let command = match parse_args(&args) {
        Ok(cmd) => cmd,
        Err(msg) => {
            eprintln!("{msg}");
            return ExitCode::from(2);
        }
    };
    match execute_command(&command) {
        Ok(report) => {
            if report.is_ok() {
                println!(
                    "ear-xtask OK: {} checks/files passed with 0 violations",
                    report.files_checked
                );
                ExitCode::SUCCESS
            } else {
                for violation in &report.violations {
                    eprintln!("{violation}");
                }
                eprintln!(
                    "ear-xtask FAILED: {} violation(s) found",
                    report.violations.len()
                );
                ExitCode::FAILURE
            }
        }
        Err(err) => {
            eprintln!("ear-xtask ERROR: {err}");
            ExitCode::from(2)
        }
    }
}
