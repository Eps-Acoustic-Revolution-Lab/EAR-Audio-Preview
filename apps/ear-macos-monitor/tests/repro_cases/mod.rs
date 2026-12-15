pub mod dsp_precision;
pub mod dsp_precision_ext;
pub mod file_decode;
pub mod metering;
pub mod ring_concurrency;
pub mod rt_audio;
pub mod ui_and_lifecycle;

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct ProbeResult {
    pub id: &'static str,
    pub status: &'static str,
    pub fixed: bool,
    pub metric: &'static str,
    pub observed: String,
    pub expected_fixed: &'static str,
}

impl ProbeResult {
    pub fn from_check(
        id: &'static str,
        fixed: bool,
        metric: &'static str,
        observed: String,
        expected_fixed: &'static str,
    ) -> Self {
        Self {
            id,
            status: if fixed { "FIXED" } else { "REPRODUCED" },
            fixed,
            metric,
            observed,
            expected_fixed,
        }
    }
}

pub fn app_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

pub fn read_app_file(rel: &str) -> Result<String, String> {
    let path = app_root().join(rel);
    fs::read_to_string(&path).map_err(|e| format!("failed to read {}: {e}", path.display()))
}

pub fn read_app_file_or_empty(rel: &str) -> String {
    read_app_file(rel).unwrap_or_default()
}

pub fn file_exists(rel: &str) -> bool {
    Path::new(&app_root().join(rel)).exists()
}

pub fn extract_fn_body<'a>(src: &'a str, needle: &str) -> &'a str {
    let Some(start) = src.find(needle) else {
        return "";
    };
    let tail = &src[start..];
    let Some(open_rel) = tail.find('{') else {
        return tail;
    };
    let mut depth = 0_i32;
    let mut end_rel = tail.len();
    for (idx, ch) in tail[open_rel..].char_indices() {
        if ch == '{' {
            depth += 1;
        } else if ch == '}' {
            depth -= 1;
            if depth == 0 {
                end_rel = open_rel + idx + 1;
                break;
            }
        }
    }
    &tail[..end_rel]
}

pub fn strict_mode() -> bool {
    env::var("EAR_REPRO_STRICT")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

pub fn emit_and_check(res: ProbeResult) -> Result<(), String> {
    if let Ok(json) = serde_json::to_string(&res) {
        println!("EAR_REPRO_JSON:{json}");
    }
    if strict_mode() && !res.fixed {
        return Err(format!(
            "{} still reproduced (observed={}, expected={})",
            res.id, res.observed, res.expected_fixed
        ));
    }
    Ok(())
}

pub fn collect_all_probes() -> Vec<ProbeResult> {
    let mut all = Vec::with_capacity(100);
    all.extend(rt_audio::run_all());
    all.extend(ring_concurrency::run_all());
    all.extend(dsp_precision::run_all());
    all.extend(metering::run_all());
    all.extend(file_decode::run_all());
    all.extend(ui_and_lifecycle::run_all());
    all
}
