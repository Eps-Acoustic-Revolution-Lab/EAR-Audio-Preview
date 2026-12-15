#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::env;
use std::path::PathBuf;
use std::process::ExitCode;

use ear_macos_monitor::cli::{run_bench_rt, run_list_devices, run_self_test};
use ear_macos_monitor::ui::launch_gui;

fn print_usage() {
    println!(
        "EAR Monitor — Native Rust macOS Audio Monitoring Cockpit\n\
         Usage:\n  \
         ear-macos-monitor [audio-file]     Launch native GUI (optionally opening an audio file)\n  \
         ear-macos-monitor --list-devices   Print CoreAudio input/output devices as JSON\n  \
         ear-macos-monitor --self-test      Run deterministic DSP/metering/codec self-test\n  \
         ear-macos-monitor --bench-rt       Benchmark 128/256-frame @ 48 kHz RT callback latency\n  \
         ear-macos-monitor --help           Show this help message"
    );
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if let Some(first) = args.first().map(String::as_str) {
        let outcome = match first {
            "--list-devices" => run_list_devices(),
            "--self-test" => run_self_test(),
            "--bench-rt" => run_bench_rt(),
            "--help" | "-h" => {
                print_usage();
                Ok(())
            }
            path_arg => launch_gui(Some(PathBuf::from(path_arg))),
        };
        return match outcome {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("ear-macos-monitor error: {err}");
                ExitCode::FAILURE
            }
        };
    }

    match launch_gui(None) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("ear-macos-monitor error: {err}");
            ExitCode::FAILURE
        }
    }
}
