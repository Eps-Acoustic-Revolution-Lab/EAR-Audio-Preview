#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::env;
use std::path::PathBuf;
use std::process::ExitCode;

use ear_macos_monitor::cli::{run_bench_rt, run_list_devices, run_self_test};
use ear_macos_monitor::ui::{launch_gui, run_bench_ui_60hz};

const PKG_VERSION: &str = env!("CARGO_PKG_VERSION");

fn print_usage() {
    println!(
        "EAR Monitor {PKG_VERSION} — Native Rust macOS Audio Monitoring Cockpit\n\
         Usage:\n  \
         ear-macos-monitor [audio-file]     Launch native GUI (optionally opening an audio file)\n  \
         ear-macos-monitor --list-devices   Print CoreAudio input/output devices as JSON\n  \
         ear-macos-monitor --self-test      Run deterministic DSP/metering/codec/soak self-test\n  \
         ear-macos-monitor --bench-rt       Benchmark multi-rate RT callback latency\n  \
         ear-macos-monitor --bench-ui-60hz  Benchmark 60Hz cockpit UI update + tessellation latency\n  \
         ear-macos-monitor --version, -V    Show version\n  \
         ear-macos-monitor --help, -h       Show this help message"
    );
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with("-psn_"))
        .collect();

    if args.len() > 1 {
        eprintln!("ear-macos-monitor error: unexpected argument '{}'", args[1]);
        return ExitCode::FAILURE;
    }

    let outcome = match args.as_slice() {
        [] => launch_gui(None),
        [flag] => match flag.as_str() {
            "--list-devices" => run_list_devices(),
            "--self-test" => run_self_test(),
            "--bench-rt" => run_bench_rt(),
            "--bench-ui-60hz" => run_bench_ui_60hz(),
            "--version" | "-V" => {
                println!("ear-macos-monitor {PKG_VERSION}");
                Ok(())
            }
            "--help" | "-h" => {
                print_usage();
                Ok(())
            }
            other if other.starts_with('-') => Err(format!("unknown flag '{other}'")),
            path_arg => launch_gui(Some(PathBuf::from(path_arg))),
        },
        _ => Err("unexpected argument count".to_string()),
    };

    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("ear-macos-monitor error: {err}");
            ExitCode::FAILURE
        }
    }
}
