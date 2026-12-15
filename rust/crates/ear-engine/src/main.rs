#![forbid(unsafe_code)]

use std::io::{self, BufReader, BufWriter};
use std::process::ExitCode;

use ear_engine::EngineSession;

fn main() -> ExitCode {
    let mut reader = BufReader::new(io::stdin());
    let mut writer = BufWriter::new(io::stdout());
    let mut session = EngineSession::default();
    match session.serve_stdio(&mut reader, &mut writer) {
        Ok(_) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("ear-engine error: {err}");
            ExitCode::FAILURE
        }
    }
}
