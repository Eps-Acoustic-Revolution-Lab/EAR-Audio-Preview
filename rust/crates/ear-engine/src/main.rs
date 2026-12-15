#![forbid(unsafe_code)]

use std::io::{self, BufReader, BufWriter};
use std::process::ExitCode;

use ear_engine::EngineSession;

fn main() -> ExitCode {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = BufWriter::new(stdout.lock());
    let mut session = EngineSession::default();
    match session.serve_stdio(&mut reader, &mut writer) {
        Ok(_) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("ear-engine error: {err}");
            ExitCode::FAILURE
        }
    }
}
