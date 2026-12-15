use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use ear_dsp::biquad::{EqFilterBand, EqFilterType};
use ear_dsp::eq_preset::{parse_eq_preset, sanitize_preset_file_name, EqPreset};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use thiserror::Error;

pub const AUTOEQ_BASE_URL: &str = "https://autoeq.app";
pub const AUTOEQ_DEFAULT_FR_F_STEP: f64 = 1.01;
pub const AUTOEQ_DEFAULT_PEQ_CONFIG: &str = "8_PEAKING_WITH_SHELVES";
pub const AUTOEQ_TIMEOUT_SECS: u64 = 20;
pub const AUTOEQ_MAX_REDIRECTS: u32 = 3;
pub const AUTOEQ_MAX_RESPONSE_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_LOCAL_PRESET_BYTES: u64 = 512 * 1024;
const MAX_ERROR_BODY_CHARS: usize = 300;

#[derive(Debug, Error)]
pub enum AutoEqError {
    #[error("AutoEq request failed: {0}")]
    Request(String),
    #[error("AutoEq HTTP error {status}: {detail}")]
    HttpStatus { status: u16, detail: String },
    #[error("AutoEq parse error: {0}")]
    Parse(String),
    #[error("local preset I/O error: {0}")]
    Io(String),
}

fn deserialize_null_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    let out = match val {
        Some(Value::String(s)) => s,
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    };
    Ok(out)
}

fn deserialize_null_opt_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    let out = match val {
        Some(Value::String(s)) if !s.is_empty() => Some(s),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    };
    Ok(out)
}

fn deserialize_null_vec<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Option::<Vec<T>>::deserialize(deserializer)?.unwrap_or_default())
}

fn deserialize_null_f64<'de, D>(deserializer: D) -> Result<f64, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    Ok(val.as_ref().and_then(json_as_f64).unwrap_or(0.0))
}

fn deserialize_null_bool<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(Option::<bool>::deserialize(deserializer)?.unwrap_or(false))
}

fn json_as_f64(val: &Value) -> Option<f64> {
    val.as_f64()
        .or_else(|| val.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        .filter(|v| v.is_finite())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutoEqEntryVariant {
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub source: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub rig: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub form: String,
}

pub type AutoEqEntries = BTreeMap<String, Vec<AutoEqEntryVariant>>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutoEqTargetCompat {
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub source: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub form: String,
    #[serde(default, deserialize_with = "deserialize_null_opt_string")]
    pub rig: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AutoEqTarget {
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub label: String,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub compatible: Vec<AutoEqTargetCompat>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub recommended: Vec<AutoEqTargetCompat>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutoEqEqualizeRequest {
    pub name: String,
    pub source: String,
    pub rig: String,
    pub target: String,
    pub fs: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AutoEqResponseRequirements {
    pub fr_f_step: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AutoEqEqualizePayload {
    pub name: String,
    pub source: String,
    pub rig: String,
    pub target: String,
    pub parametric_eq: bool,
    pub parametric_eq_config: String,
    pub fs: u32,
    pub response: AutoEqResponseRequirements,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadphoneEqProfileMeta {
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub name: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub source: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub rig: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub form: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub target_label: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub origin: String,
    #[serde(default, deserialize_with = "deserialize_null_opt_string")]
    pub imported_from: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadphoneEqProfile {
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub id: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub display_name: String,
    pub meta: HeadphoneEqProfileMeta,
    #[serde(default, deserialize_with = "deserialize_null_f64")]
    pub preamp_db: f64,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub filters: Vec<EqFilterBand>,
    #[serde(default, deserialize_with = "deserialize_null_bool")]
    pub is_customized: bool,
}

impl HeadphoneEqProfile {
    pub fn to_eq_preset(&self) -> EqPreset {
        EqPreset {
            name: self.display_name.clone(),
            preamp_db: self.preamp_db,
            filters: self.filters.clone(),
        }
    }

    pub fn to_equalizer_apo_text(&self) -> String {
        let mut out = format!("Preamp: {:.2} dB\n", self.preamp_db);
        for (idx, band) in self.filters.iter().enumerate() {
            let state = if band.enabled { "ON" } else { "OFF" };
            let kind = match band.filter_type {
                EqFilterType::Peaking => "PK",
                EqFilterType::LowShelf => "LSC",
                EqFilterType::HighShelf => "HSC",
            };
            out.push_str(&format!(
                "Filter {}: {} {} Fc {:.1} Hz Gain {:.2} dB Q {:.3}\n",
                idx + 1,
                state,
                kind,
                band.frequency_hz,
                band.gain_db,
                band.q
            ));
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalPresetEntry {
    pub file_name: String,
    pub path: PathBuf,
    pub display_name: String,
}

#[derive(Debug, Clone)]
#[allow(clippy::large_enum_variant)]
pub enum AutoEqEvent {
    EntriesLoaded(AutoEqEntries),
    TargetsLoaded(Vec<AutoEqTarget>),
    ProfileEqualized(HeadphoneEqProfile),
    Error { operation: String, message: String },
}

enum WorkerCommand {
    FetchEntries,
    FetchTargets,
    Equalize {
        request: AutoEqEqualizeRequest,
        variant: AutoEqEntryVariant,
    },
}

pub fn build_equalize_payload(req: &AutoEqEqualizeRequest) -> AutoEqEqualizePayload {
    AutoEqEqualizePayload {
        name: req.name.clone(),
        source: req.source.clone(),
        rig: req.rig.clone(),
        target: req.target.clone(),
        parametric_eq: true,
        parametric_eq_config: AUTOEQ_DEFAULT_PEQ_CONFIG.to_string(),
        fs: req.fs,
        response: AutoEqResponseRequirements {
            fr_f_step: AUTOEQ_DEFAULT_FR_F_STEP,
        },
    }
}

pub fn build_profile_id(name: &str, variant: &AutoEqEntryVariant, target_label: &str) -> String {
    format!("{name}|{}|{}|{target_label}", variant.source, variant.rig)
}

pub fn build_display_name(name: &str, target_label: &str) -> String {
    format!("{name} · {target_label}")
}

pub fn parse_entries_json(text: &str) -> Result<AutoEqEntries, AutoEqError> {
    let raw = serde_json::from_str::<BTreeMap<String, Option<Vec<AutoEqEntryVariant>>>>(text)
        .map_err(|err| AutoEqError::Parse(format!("entries JSON invalid: {err}")))?;
    Ok(raw
        .into_iter()
        .map(|(k, v)| (k, v.unwrap_or_default()))
        .collect())
}

pub fn parse_targets_json(text: &str) -> Result<Vec<AutoEqTarget>, AutoEqError> {
    let raw = serde_json::from_str::<Option<Vec<AutoEqTarget>>>(text)
        .map_err(|err| AutoEqError::Parse(format!("targets JSON invalid: {err}")))?;
    Ok(raw.unwrap_or_default())
}

fn map_filter_type(raw: &str) -> EqFilterType {
    match raw.trim().to_ascii_uppercase().as_str() {
        "LOW_SHELF" | "LOWSHELF" | "LSC" | "LS" => EqFilterType::LowShelf,
        "HIGH_SHELF" | "HIGHSHELF" | "HSC" | "HS" => EqFilterType::HighShelf,
        _ => EqFilterType::Peaking,
    }
}

pub fn parse_equalize_response(
    name: &str,
    variant: &AutoEqEntryVariant,
    target_label: &str,
    text: &str,
) -> Result<HeadphoneEqProfile, AutoEqError> {
    let root: Value = serde_json::from_str(text)
        .map_err(|err| AutoEqError::Parse(format!("equalize JSON invalid: {err}")))?;
    let peq = root
        .get("parametric_eq")
        .and_then(Value::as_object)
        .ok_or_else(|| AutoEqError::Parse("AutoEq returned no parametric_eq object".to_string()))?;
    let raw_filters = peq
        .get("filters")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| {
            AutoEqError::Parse("AutoEq returned no parametric EQ filters".to_string())
        })?;

    let mut filters = Vec::with_capacity(raw_filters.len());
    for item in raw_filters {
        let Some(map) = item.as_object() else {
            continue;
        };
        let enabled = map.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        let raw_type = map.get("type").and_then(Value::as_str).unwrap_or("PEAKING");
        let frequency_hz = map
            .get("fc")
            .and_then(json_as_f64)
            .filter(|v| *v > 0.0)
            .unwrap_or(1000.0);
        let gain_db = map.get("gain").and_then(json_as_f64).unwrap_or(0.0);
        let q = map
            .get("q")
            .and_then(json_as_f64)
            .filter(|v| *v > 0.0)
            .unwrap_or(1.0);
        filters.push(EqFilterBand {
            enabled,
            filter_type: map_filter_type(raw_type),
            frequency_hz,
            gain_db,
            q,
        });
    }
    if filters.is_empty() {
        return Err(AutoEqError::Parse(
            "AutoEq returned no valid parametric EQ filters".to_string(),
        ));
    }
    let preamp_db = peq.get("preamp").and_then(json_as_f64).unwrap_or_else(|| {
        let max_boost = filters
            .iter()
            .filter(|f| f.gain_db > 0.0)
            .map(|f| f.gain_db)
            .fold(0.0_f64, f64::max);
        -max_boost
    });

    Ok(HeadphoneEqProfile {
        id: build_profile_id(name, variant, target_label),
        display_name: build_display_name(name, target_label),
        meta: HeadphoneEqProfileMeta {
            name: name.to_string(),
            source: variant.source.clone(),
            rig: variant.rig.clone(),
            form: variant.form.clone(),
            target_label: target_label.to_string(),
            origin: "autoeq".to_string(),
            imported_from: None,
        },
        preamp_db,
        filters,
        is_customized: false,
    })
}

pub fn compatible_targets<'a>(
    targets: &'a [AutoEqTarget],
    variant: &AutoEqEntryVariant,
) -> Vec<&'a AutoEqTarget> {
    targets
        .iter()
        .filter(|target| {
            target.compatible.iter().any(|c| {
                c.source == variant.source
                    && c.form == variant.form
                    && c.rig
                        .as_deref()
                        .is_none_or(|rig| rig.is_empty() || rig == variant.rig)
            })
        })
        .collect()
}

pub fn search_entries(entries: &AutoEqEntries, query: &str, limit: usize) -> Vec<String> {
    let tokens: Vec<String> = query
        .split_whitespace()
        .map(str::to_ascii_lowercase)
        .collect();
    let mut results = Vec::new();
    for name in entries.keys() {
        if results.len() >= limit {
            break;
        }
        if tokens.is_empty() {
            results.push(name.clone());
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if tokens.iter().all(|tok| lower.contains(tok.as_str())) {
            results.push(name.clone());
        }
    }
    results
}

pub fn parse_preset_file(
    text: &str,
    file_name: Option<&str>,
) -> Result<HeadphoneEqProfile, AutoEqError> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(AutoEqError::Parse("empty preset file".to_string()));
    }
    if trimmed.starts_with('{') {
        if let Ok(profile) = serde_json::from_str::<HeadphoneEqProfile>(trimmed) {
            if !profile.filters.is_empty() {
                return Ok(profile);
            }
        }
    }
    let preset =
        parse_eq_preset(trimmed, file_name).map_err(|err| AutoEqError::Parse(err.to_string()))?;
    let id_base = sanitize_preset_file_name(&preset.name)
        .trim_end_matches(".json")
        .to_string();
    Ok(HeadphoneEqProfile {
        id: format!("imported|{id_base}"),
        display_name: preset.name.clone(),
        meta: HeadphoneEqProfileMeta {
            name: preset.name,
            source: "imported".to_string(),
            rig: String::new(),
            form: "custom".to_string(),
            target_label: "Custom".to_string(),
            origin: "imported".to_string(),
            imported_from: file_name.map(ToString::to_string),
        },
        preamp_db: preset.preamp_db,
        filters: preset.filters,
        is_customized: false,
    })
}

pub fn presets_dir() -> PathBuf {
    let base = match std::env::var_os("HOME") {
        Some(home) => PathBuf::from(home).join("Library/Application Support/EAR Monitor"),
        None => std::env::temp_dir().join("ear-monitor"),
    };
    base.join("presets")
}

pub fn list_local_presets() -> Result<Vec<LocalPresetEntry>, AutoEqError> {
    list_local_presets_in(&presets_dir())
}

pub fn list_local_presets_in(dir: &Path) -> Result<Vec<LocalPresetEntry>, AutoEqError> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    let rd = fs::read_dir(dir).map_err(|err| AutoEqError::Io(err.to_string()))?;
    for item in rd.flatten() {
        let path = item.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext != "json" && ext != "txt" {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let display_name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(file_name)
            .to_string();
        entries.push(LocalPresetEntry {
            file_name: file_name.to_string(),
            path,
            display_name,
        });
    }
    entries.sort_by(|a, b| a.file_name.cmp(&b.file_name));
    Ok(entries)
}

pub fn save_local_preset(profile: &HeadphoneEqProfile) -> Result<PathBuf, AutoEqError> {
    save_local_preset_in(&presets_dir(), profile)
}

pub fn save_local_preset_in(
    dir: &Path,
    profile: &HeadphoneEqProfile,
) -> Result<PathBuf, AutoEqError> {
    fs::create_dir_all(dir).map_err(|err| AutoEqError::Io(err.to_string()))?;
    let file_name = sanitize_preset_file_name(&profile.display_name);
    let target = dir.join(&file_name);
    let tmp = dir.join(format!(".{file_name}.tmp"));
    let json =
        serde_json::to_string_pretty(profile).map_err(|err| AutoEqError::Parse(err.to_string()))?;
    fs::write(&tmp, json.as_bytes()).map_err(|err| AutoEqError::Io(err.to_string()))?;
    fs::rename(&tmp, &target).map_err(|err| {
        let _ = fs::remove_file(&tmp);
        AutoEqError::Io(err.to_string())
    })?;
    Ok(target)
}

pub fn load_local_preset(path: &Path) -> Result<HeadphoneEqProfile, AutoEqError> {
    let meta = fs::metadata(path).map_err(|err| AutoEqError::Io(err.to_string()))?;
    if meta.len() > MAX_LOCAL_PRESET_BYTES {
        return Err(AutoEqError::Io(format!(
            "preset exceeds {} bytes",
            MAX_LOCAL_PRESET_BYTES
        )));
    }
    let text = fs::read_to_string(path).map_err(|err| AutoEqError::Io(err.to_string()))?;
    let name = path.file_name().and_then(|s| s.to_str());
    parse_preset_file(&text, name)
}

pub fn import_preset_file(source_path: &Path) -> Result<HeadphoneEqProfile, AutoEqError> {
    import_preset_file_in(&presets_dir(), source_path)
}

pub fn import_preset_file_in(
    dir: &Path,
    source_path: &Path,
) -> Result<HeadphoneEqProfile, AutoEqError> {
    let profile = load_local_preset(source_path)?;
    let _ = save_local_preset_in(dir, &profile)?;
    Ok(profile)
}

pub fn delete_local_preset(file_name: &str) -> Result<(), AutoEqError> {
    delete_local_preset_in(&presets_dir(), file_name)
}

pub fn delete_local_preset_in(dir: &Path, file_name: &str) -> Result<(), AutoEqError> {
    if file_name.is_empty()
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains("..")
    {
        return Err(AutoEqError::Io("invalid preset file name".to_string()));
    }
    let target = dir.join(file_name);
    if target.exists() {
        fs::remove_file(target).map_err(|err| AutoEqError::Io(err.to_string()))?;
    }
    Ok(())
}

fn read_response_capped(
    resp: ureq::Response,
    label: &str,
    max_bytes: u64,
) -> Result<String, AutoEqError> {
    let mut reader = resp.into_reader().take(max_bytes.saturating_add(1));
    let mut buf = Vec::new();
    reader
        .read_to_end(&mut buf)
        .map_err(|err| AutoEqError::Request(format!("{label} read failed: {err}")))?;
    if (buf.len() as u64) > max_bytes {
        return Err(AutoEqError::Request(format!(
            "{label} response exceeded {max_bytes} bytes"
        )));
    }
    String::from_utf8(buf)
        .map_err(|err| AutoEqError::Parse(format!("{label} response not UTF-8: {err}")))
}

fn execute_http_text(
    agent: &ureq::Agent,
    url: &str,
    label: &str,
    post_body: Option<&str>,
) -> Result<String, AutoEqError> {
    let result = match post_body {
        Some(body) => agent
            .post(url)
            .set("Accept", "application/json")
            .set("Content-Type", "application/json")
            .send_string(body),
        None => agent.get(url).set("Accept", "application/json").call(),
    };
    match result {
        Ok(resp) => read_response_capped(resp, label, AUTOEQ_MAX_RESPONSE_BYTES),
        Err(ureq::Error::Status(status, resp)) => {
            let text = read_response_capped(resp, label, 4096).unwrap_or_default();
            let detail: String = text.chars().take(MAX_ERROR_BODY_CHARS).collect();
            Err(AutoEqError::HttpStatus { status, detail })
        }
        Err(ureq::Error::Transport(err)) => Err(AutoEqError::Request(format!("{label}: {err}"))),
    }
}

pub struct AutoEqClient {
    base_url: String,
    timeout: Duration,
    worker_tx: Option<Sender<WorkerCommand>>,
    event_tx: Sender<AutoEqEvent>,
    event_rx: Receiver<AutoEqEvent>,
    in_flight: Arc<AtomicUsize>,
}

impl Default for AutoEqClient {
    fn default() -> Self {
        Self::new()
    }
}

impl AutoEqClient {
    pub fn new() -> Self {
        Self::with_base_url(
            AUTOEQ_BASE_URL.to_string(),
            Duration::from_secs(AUTOEQ_TIMEOUT_SECS),
        )
    }

    pub fn with_base_url(base_url: String, timeout: Duration) -> Self {
        let (event_tx, event_rx) = mpsc::channel();
        Self {
            base_url,
            timeout,
            worker_tx: None,
            event_tx,
            event_rx,
            in_flight: Arc::new(AtomicUsize::new(0)),
        }
    }

    fn ensure_worker(&mut self) -> Result<&Sender<WorkerCommand>, AutoEqError> {
        if self.worker_tx.is_none() {
            let (cmd_tx, cmd_rx) = mpsc::channel::<WorkerCommand>();
            let event_tx = self.event_tx.clone();
            let in_flight = Arc::clone(&self.in_flight);
            let base_url = self.base_url.trim_end_matches('/').to_string();
            let timeout = self.timeout;
            thread::Builder::new()
                .name("ear-autoeq-worker".to_string())
                .spawn(move || run_worker_loop(cmd_rx, event_tx, in_flight, base_url, timeout))
                .map_err(|err| AutoEqError::Request(format!("worker spawn failed: {err}")))?;
            self.worker_tx = Some(cmd_tx);
        }
        self.worker_tx
            .as_ref()
            .ok_or_else(|| AutoEqError::Request("worker channel unavailable".to_string()))
    }

    pub fn request_entries(&mut self) {
        self.enqueue(WorkerCommand::FetchEntries, "entries");
    }

    pub fn request_targets(&mut self) {
        self.enqueue(WorkerCommand::FetchTargets, "targets");
    }

    pub fn request_equalize(
        &mut self,
        request: AutoEqEqualizeRequest,
        variant: AutoEqEntryVariant,
    ) {
        self.enqueue(WorkerCommand::Equalize { request, variant }, "equalize");
    }

    fn enqueue(&mut self, cmd: WorkerCommand, op: &str) {
        let tx = match self.ensure_worker() {
            Ok(tx) => tx.clone(),
            Err(err) => {
                let _ = self.event_tx.send(AutoEqEvent::Error {
                    operation: op.to_string(),
                    message: err.to_string(),
                });
                return;
            }
        };
        self.in_flight.fetch_add(1, Ordering::Relaxed);
        if tx.send(cmd).is_err() {
            self.in_flight.fetch_sub(1, Ordering::Relaxed);
            let _ = self.event_tx.send(AutoEqEvent::Error {
                operation: op.to_string(),
                message: "AutoEq worker channel closed".to_string(),
            });
        }
    }

    pub fn poll_event(&self) -> Option<AutoEqEvent> {
        self.event_rx.try_recv().ok()
    }

    pub fn is_busy(&self) -> bool {
        self.in_flight.load(Ordering::Relaxed) > 0
    }
}

fn run_worker_loop(
    cmd_rx: Receiver<WorkerCommand>,
    event_tx: Sender<AutoEqEvent>,
    in_flight: Arc<AtomicUsize>,
    base_url: String,
    timeout: Duration,
) {
    let agent = ureq::AgentBuilder::new()
        .timeout(timeout)
        .redirects(AUTOEQ_MAX_REDIRECTS)
        .build();
    while let Ok(cmd) = cmd_rx.recv() {
        let ev = match cmd {
            WorkerCommand::FetchEntries => {
                let url = format!("{base_url}/entries");
                match execute_http_text(&agent, &url, "entries", None)
                    .and_then(|txt| parse_entries_json(&txt))
                {
                    Ok(entries) => AutoEqEvent::EntriesLoaded(entries),
                    Err(err) => AutoEqEvent::Error {
                        operation: "entries".to_string(),
                        message: err.to_string(),
                    },
                }
            }
            WorkerCommand::FetchTargets => {
                let url = format!("{base_url}/targets");
                match execute_http_text(&agent, &url, "targets", None)
                    .and_then(|txt| parse_targets_json(&txt))
                {
                    Ok(targets) => AutoEqEvent::TargetsLoaded(targets),
                    Err(err) => AutoEqEvent::Error {
                        operation: "targets".to_string(),
                        message: err.to_string(),
                    },
                }
            }
            WorkerCommand::Equalize { request, variant } => {
                let url = format!("{base_url}/equalize");
                let payload = build_equalize_payload(&request);
                let res = serde_json::to_string(&payload)
                    .map_err(|err| AutoEqError::Parse(err.to_string()))
                    .and_then(|body| execute_http_text(&agent, &url, "equalize", Some(&body)))
                    .and_then(|txt| {
                        parse_equalize_response(&request.name, &variant, &request.target, &txt)
                    });
                match res {
                    Ok(profile) => AutoEqEvent::ProfileEqualized(profile),
                    Err(err) => AutoEqEvent::Error {
                        operation: "equalize".to_string(),
                        message: err.to_string(),
                    },
                }
            }
        };
        in_flight.fetch_sub(1, Ordering::Relaxed);
        if event_tx.send(ev).is_err() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use crate::parity_ballistics::get_total_eq_response_db;

    use super::*;

    #[test]
    fn equalize_payload_matches_autoeq_contract() -> Result<(), AutoEqError> {
        let req = AutoEqEqualizeRequest {
            name: "Sennheiser HD 650".to_string(),
            source: "oratory1990".to_string(),
            rig: "GRAS 43AG-7".to_string(),
            target: "Harman over-ear 2018".to_string(),
            fs: 48_000,
        };
        let payload = build_equalize_payload(&req);
        let v: Value =
            serde_json::to_value(&payload).map_err(|err| AutoEqError::Parse(err.to_string()))?;
        assert_eq!(v["parametric_eq"], Value::Bool(true));
        assert_eq!(v["parametric_eq_config"], AUTOEQ_DEFAULT_PEQ_CONFIG);
        assert_eq!(v["fs"], 48_000);
        assert!((v["response"]["fr_f_step"].as_f64().unwrap_or(0.0) - 1.01).abs() < 1e-12);
        Ok(())
    }

    #[test]
    fn preset_parsing_and_response_curve_accuracy() -> Result<(), AutoEqError> {
        let txt = "\
Preamp: -4.2 dB
Filter 1: ON LSC Fc 105 Hz Gain 4.0 dB Q 0.71
Filter 2: ON PK Fc 1000 Hz Gain 6.0 dB Q 1.41
Filter 3: OFF HSC Fc 10000 Hz Gain -3.0 dB Q 0.71
";
        let profile = parse_preset_file(txt, Some("HD 650.txt"))?;
        assert_eq!(profile.filters.len(), 3);
        assert!((profile.preamp_db - (-4.2)).abs() < 1e-12);
        let exported = profile.to_equalizer_apo_text();
        let reparsed = parse_preset_file(&exported, Some("Roundtrip.txt"))?;
        let resp_a = get_total_eq_response_db(1000.0, profile.preamp_db, &profile.filters);
        let resp_b = get_total_eq_response_db(1000.0, reparsed.preamp_db, &reparsed.filters);
        assert!((resp_a - resp_b).abs() <= 1e-5);
        Ok(())
    }

    #[test]
    fn local_preset_store_crud_and_traversal_guard() -> Result<(), AutoEqError> {
        let tmp = std::env::temp_dir().join(format!("ear-autoeq-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let variant = AutoEqEntryVariant {
            source: "oratory1990".to_string(),
            rig: "GRAS".to_string(),
            form: "over-ear".to_string(),
        };
        let eq_json = r#"{"parametric_eq":{"preamp":-5.5,"filters":[{"type":"LOW_SHELF","fc":105,"gain":5.5,"q":0.71}]}}"#;
        let profile = parse_equalize_response("HD 650", &variant, "Harman 2018", eq_json)?;
        let saved = save_local_preset_in(&tmp, &profile)?;
        let listed = list_local_presets_in(&tmp)?;
        assert_eq!(listed.len(), 1);
        let loaded = load_local_preset(&saved)?;
        assert_eq!(loaded.display_name, profile.display_name);
        assert!(delete_local_preset_in(&tmp, "../escape.json").is_err());
        delete_local_preset_in(&tmp, &listed[0].file_name)?;
        assert!(list_local_presets_in(&tmp)?.is_empty());
        let _ = fs::remove_dir_all(&tmp);
        Ok(())
    }

    #[test]
    fn background_client_handles_http_errors_and_timeouts_offline() -> Result<(), AutoEqError> {
        let listener =
            TcpListener::bind("127.0.0.1:0").map_err(|err| AutoEqError::Io(err.to_string()))?;
        let addr = listener
            .local_addr()
            .map_err(|err| AutoEqError::Io(err.to_string()))?;
        let server = thread::spawn(move || {
            for idx in 0..2 {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut req_buf = [0_u8; 512];
                    let _ = stream.read(&mut req_buf);
                    if idx == 0 {
                        let body = r#"{"HD 650":[{"source":"oratory1990","rig":"GRAS","form":"over-ear"}]}"#;
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    } else {
                        let body = "internal failure";
                        let resp = format!(
                            "HTTP/1.1 500 Internal Server Error\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                }
            }
        });

        let mut client =
            AutoEqClient::with_base_url(format!("http://{addr}"), Duration::from_millis(800));
        client.request_entries();
        let mut got_entries = false;
        for _ in 0..100 {
            if let Some(ev) = client.poll_event() {
                if let AutoEqEvent::EntriesLoaded(map) = ev {
                    got_entries = map.contains_key("HD 650");
                }
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(got_entries);

        client.request_targets();
        let mut got_err = false;
        for _ in 0..100 {
            if let Some(ev) = client.poll_event() {
                if let AutoEqEvent::Error { operation, message } = ev {
                    got_err = operation == "targets" && message.contains("500");
                }
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(got_err);
        let _ = server.join();
        Ok(())
    }

    #[test]
    fn parses_entries_targets_and_equalize_with_null_fields() -> Result<(), AutoEqError> {
        let entries_raw = r#"{
            "Abyss AB-1266 Phi": [
                {"form":"over-ear","rig":"GRAS 43AG-7","source":"crinacle"},
                {"form":"over-ear","rig":null,"source":"Kuulokenurkka"}
            ],
            "Missing Fields Model": [
                {"source":null,"rig":null,"form":null}
            ],
            "Null List Model": null
        }"#;
        let entries = parse_entries_json(entries_raw)?;
        assert_eq!(entries.len(), 3);
        let abyss = entries
            .get("Abyss AB-1266 Phi")
            .ok_or_else(|| AutoEqError::Parse("missing Abyss entry".to_string()))?;
        assert_eq!(abyss.len(), 2);
        assert_eq!(abyss[0].rig, "GRAS 43AG-7");
        assert_eq!(abyss[1].source, "Kuulokenurkka");
        assert_eq!(abyss[1].rig, "");
        assert!(entries.get("Null List Model").is_some_and(Vec::is_empty));

        let targets_raw = r#"[
            {
                "label": "Harman over-ear 2018",
                "compatible": [
                    {"source":"Kuulokenurkka","form":"over-ear","rig":null},
                    {"source":"crinacle","form":"over-ear","rig":"GRAS 43AG-7"}
                ],
                "recommended": null,
                "bassBoost": {"fc": 105, "q": 0.7, "gain": 6}
            },
            {
                "label": null,
                "compatible": null
            }
        ]"#;
        let targets = parse_targets_json(targets_raw)?;
        assert_eq!(targets.len(), 2);
        let compat = compatible_targets(&targets, &abyss[1]);
        assert_eq!(compat.len(), 1);
        assert_eq!(compat[0].label, "Harman over-ear 2018");

        let eq_raw = r#"{"parametric_eq":{"preamp":null,"filters":[{"type":null,"fc":"1000","gain":3.5,"q":null,"enabled":null}]}}"#;
        let profile = parse_equalize_response("Abyss AB-1266 Phi", &abyss[1], "Harman", eq_raw)?;
        assert_eq!(profile.filters.len(), 1);
        assert!((profile.filters[0].frequency_hz - 1000.0).abs() < 1e-6);
        assert!((profile.preamp_db - (-3.5)).abs() < 1e-6);
        Ok(())
    }

    #[test]
    #[ignore]
    fn live_autoeq_smoke_fetches_entries_and_targets() -> Result<(), AutoEqError> {
        let mut client = AutoEqClient::new();
        client.request_entries();
        client.request_targets();
        let mut entries_count = 0_usize;
        let mut targets_count = 0_usize;
        for _ in 0..2000 {
            while let Some(ev) = client.poll_event() {
                match ev {
                    AutoEqEvent::EntriesLoaded(map) => entries_count = map.len(),
                    AutoEqEvent::TargetsLoaded(list) => targets_count = list.len(),
                    AutoEqEvent::Error { operation, message } => {
                        return Err(AutoEqError::Request(format!("{operation}: {message}")));
                    }
                    AutoEqEvent::ProfileEqualized(_) => {}
                }
            }
            if entries_count > 0 && targets_count > 0 {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(entries_count > 1000);
        assert!(targets_count >= 5);
        println!("live AutoEq smoke OK: entries={entries_count}, targets={targets_count}");
        Ok(())
    }
}
