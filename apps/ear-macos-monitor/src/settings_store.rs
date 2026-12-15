use std::fs;
use std::path::{Path, PathBuf};

use ear_dsp::weighting::WeightingKind;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::autoeq::HeadphoneEqProfile;
use crate::metering::{GoniometerMode, MeterChannelMode, MeteringConfig, ALLOWED_FFT_SIZES};
use crate::monitor_dsp::DEFAULT_BAND_EDGES_HZ;
use crate::parity_ballistics::{
    clamp_live_spectrum_peak_hold_sec, clamp_polar_sample_fill_brightness_pct,
    clamp_polar_sample_radius_gamma, clamp_release_db_per_sec, LIVE_RELEASE_DBPS_DEFAULT,
    POLAR_SAMPLE_FILL_BRIGHTNESS_DEFAULT, POLAR_SAMPLE_RADIUS_GAMMA_DEFAULT,
};

pub const SETTINGS_SCHEMA_VERSION: u32 = 1;
pub const ALLOWED_TILT_VALUES: [f32; 5] = [0.0, 1.5, 3.0, 4.5, 6.0];
pub const ALLOWED_LOUDNESS_TARGETS: [f32; 3] = [-14.0, -16.0, -23.0];

#[derive(Debug, Error)]
pub enum SettingsStoreError {
    #[error("settings I/O error: {0}")]
    Io(String),
    #[error("settings JSON error: {0}")]
    Json(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VolumeScaleMode {
    Linear,
    #[default]
    Decibel,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpectrumSettings {
    pub fft_size: usize,
    pub tilt_db_per_oct: f32,
    pub weighting: WeightingKind,
    pub release_db_per_sec: f32,
    pub peak_hold_sec: f32,
    pub smoothing_enabled: bool,
}

impl Default for SpectrumSettings {
    fn default() -> Self {
        Self {
            fft_size: 2048,
            tilt_db_per_oct: 3.0,
            weighting: WeightingKind::Z,
            release_db_per_sec: LIVE_RELEASE_DBPS_DEFAULT as f32,
            peak_hold_sec: 1.6,
            smoothing_enabled: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct GoniometerSettings {
    pub mode: GoniometerMode,
    pub radial_gamma: f32,
    pub fill_brightness_pct: u8,
    pub gate_db: f32,
    pub release_db_per_sec: f32,
}

impl Default for GoniometerSettings {
    fn default() -> Self {
        Self {
            mode: GoniometerMode::PolarSample,
            radial_gamma: POLAR_SAMPLE_RADIUS_GAMMA_DEFAULT,
            fill_brightness_pct: POLAR_SAMPLE_FILL_BRIGHTNESS_DEFAULT,
            gate_db: -11.0,
            release_db_per_sec: LIVE_RELEASE_DBPS_DEFAULT as f32,
        }
    }
}

impl GoniometerSettings {
    pub fn gate_floor_ratio(&self) -> f32 {
        if !self.gate_db.is_finite() || self.gate_db <= -59.5 {
            return 0.0;
        }
        10.0_f64.powf(f64::from(self.gate_db.clamp(-60.0, 0.0)) / 20.0) as f32
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LevelsSettings {
    pub channel_mode: MeterChannelMode,
    pub peak_hold_sec: f32,
    pub release_db_per_sec: f32,
    pub volume_scale: VolumeScaleMode,
}

impl Default for LevelsSettings {
    fn default() -> Self {
        Self {
            channel_mode: MeterChannelMode::Lr,
            peak_hold_sec: 2.0,
            release_db_per_sec: LIVE_RELEASE_DBPS_DEFAULT as f32,
            volume_scale: VolumeScaleMode::Decibel,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LoudnessSettings {
    pub target_lufs: f32,
}

impl Default for LoudnessSettings {
    fn default() -> Self {
        Self { target_lufs: -14.0 }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FilterCrossoverSettings {
    pub hpf_enabled: bool,
    pub hpf_freq_hz: f32,
    pub lpf_enabled: bool,
    pub lpf_freq_hz: f32,
    pub band_edges_hz: [f64; 6],
    pub limiter_enabled: bool,
    pub limiter_ceiling_db: f32,
}

impl Default for FilterCrossoverSettings {
    fn default() -> Self {
        Self {
            hpf_enabled: false,
            hpf_freq_hz: 80.0,
            lpf_enabled: false,
            lpf_freq_hz: 16_000.0,
            band_edges_hz: DEFAULT_BAND_EDGES_HZ,
            limiter_enabled: true,
            limiter_ceiling_db: -0.3,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioIoSettings {
    pub preferred_input: Option<String>,
    pub preferred_output: Option<String>,
    pub passthrough_safety_lock: bool,
}

impl Default for AudioIoSettings {
    fn default() -> Self {
        Self {
            preferred_input: None,
            preferred_output: None,
            passthrough_safety_lock: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub schema_version: u32,
    pub spectrum: SpectrumSettings,
    pub goniometer: GoniometerSettings,
    pub levels: LevelsSettings,
    pub loudness: LoudnessSettings,
    pub filters: FilterCrossoverSettings,
    pub audio_io: AudioIoSettings,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: SETTINGS_SCHEMA_VERSION,
            spectrum: SpectrumSettings::default(),
            goniometer: GoniometerSettings::default(),
            levels: LevelsSettings::default(),
            loudness: LoudnessSettings::default(),
            filters: FilterCrossoverSettings::default(),
            audio_io: AudioIoSettings::default(),
        }
    }
}

impl AppSettings {
    pub fn sanitized(mut self) -> Self {
        self.schema_version = SETTINGS_SCHEMA_VERSION;
        self.spectrum.fft_size = snap_fft_size(self.spectrum.fft_size);
        self.spectrum.tilt_db_per_oct = snap_tilt(self.spectrum.tilt_db_per_oct);
        if !matches!(
            self.spectrum.weighting,
            WeightingKind::Z | WeightingKind::A | WeightingKind::C
        ) {
            self.spectrum.weighting = WeightingKind::Z;
        }
        self.spectrum.release_db_per_sec =
            clamp_release_db_per_sec(f64::from(self.spectrum.release_db_per_sec)) as f32;
        self.spectrum.peak_hold_sec =
            clamp_live_spectrum_peak_hold_sec(f64::from(self.spectrum.peak_hold_sec)) as f32;

        self.goniometer.radial_gamma =
            clamp_polar_sample_radius_gamma(self.goniometer.radial_gamma);
        self.goniometer.fill_brightness_pct =
            clamp_polar_sample_fill_brightness_pct(f32::from(self.goniometer.fill_brightness_pct));
        self.goniometer.gate_db = if self.goniometer.gate_db.is_finite() {
            self.goniometer.gate_db.clamp(-60.0, 0.0)
        } else {
            -11.0
        };
        self.goniometer.release_db_per_sec =
            clamp_release_db_per_sec(f64::from(self.goniometer.release_db_per_sec)) as f32;

        self.levels.peak_hold_sec = if self.levels.peak_hold_sec.is_finite() {
            self.levels.peak_hold_sec.clamp(0.0, 5.0)
        } else {
            2.0
        };
        self.levels.release_db_per_sec =
            clamp_release_db_per_sec(f64::from(self.levels.release_db_per_sec)) as f32;

        self.loudness.target_lufs = snap_loudness_target(self.loudness.target_lufs);

        self.filters.hpf_freq_hz = if self.filters.hpf_freq_hz.is_finite() {
            self.filters.hpf_freq_hz.clamp(20.0, 1000.0)
        } else {
            80.0
        };
        self.filters.lpf_freq_hz = if self.filters.lpf_freq_hz.is_finite() {
            self.filters.lpf_freq_hz.clamp(1000.0, 22_000.0)
        } else {
            16_000.0
        };
        self.filters.band_edges_hz = sanitize_band_edges(self.filters.band_edges_hz, 48_000.0);
        self.filters.limiter_ceiling_db = if self.filters.limiter_ceiling_db.is_finite() {
            self.filters.limiter_ceiling_db.clamp(-12.0, 0.0)
        } else {
            -0.3
        };
        self
    }

    pub fn to_metering_config(&self) -> MeteringConfig {
        MeteringConfig {
            fft_size: snap_fft_size(self.spectrum.fft_size),
            tilt_db_per_oct: snap_tilt(self.spectrum.tilt_db_per_oct),
            weighting: self.spectrum.weighting,
            spectrum_release_db_per_sec: clamp_release_db_per_sec(f64::from(
                self.spectrum.release_db_per_sec,
            )) as f32,
            spectrum_peak_hold_sec: clamp_live_spectrum_peak_hold_sec(f64::from(
                self.spectrum.peak_hold_sec,
            )) as f32,
            spectrum_smoothing: self.spectrum.smoothing_enabled,
            level_release_db_per_sec: clamp_release_db_per_sec(f64::from(
                self.levels.release_db_per_sec,
            )) as f32,
            level_peak_hold_sec: self.levels.peak_hold_sec.clamp(0.0, 5.0),
            polar_release_db_per_sec: clamp_release_db_per_sec(f64::from(
                self.goniometer.release_db_per_sec,
            )) as f32,
            polar_gate_floor_ratio: self.goniometer.gate_floor_ratio(),
            band_edges_hz: self.filters.band_edges_hz,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct HeadphoneEqPersistedState {
    pub bypassed: bool,
    pub listen_match: bool,
    pub profile: Option<HeadphoneEqProfile>,
}

impl Default for HeadphoneEqPersistedState {
    fn default() -> Self {
        Self {
            bypassed: true,
            listen_match: true,
            profile: None,
        }
    }
}

pub fn snap_fft_size(raw: usize) -> usize {
    let mut best = ALLOWED_FFT_SIZES[1];
    let mut best_dist = usize::MAX;
    for &sz in &ALLOWED_FFT_SIZES {
        let d = sz.abs_diff(raw);
        if d < best_dist {
            best_dist = d;
            best = sz;
        }
    }
    best
}

pub fn snap_tilt(raw: f32) -> f32 {
    if !raw.is_finite() {
        return 3.0;
    }
    let mut best = 3.0_f32;
    let mut best_dist = f32::INFINITY;
    for &v in &ALLOWED_TILT_VALUES {
        let d = (v - raw).abs();
        if d < best_dist {
            best_dist = d;
            best = v;
        }
    }
    best
}

pub fn snap_loudness_target(raw: f32) -> f32 {
    if !raw.is_finite() {
        return -14.0;
    }
    let mut best = -14.0_f32;
    let mut best_dist = f32::INFINITY;
    for &v in &ALLOWED_LOUDNESS_TARGETS {
        let d = (v - raw).abs();
        if d < best_dist {
            best_dist = d;
            best = v;
        }
    }
    best
}

pub fn sanitize_band_edges(raw: [f64; 6], sample_rate_hz: f64) -> [f64; 6] {
    let sr = if sample_rate_hz.is_finite() && sample_rate_hz >= 8_000.0 {
        sample_rate_hz
    } else {
        48_000.0
    };
    let ny_hi = (sr * 0.496).min(sr * 0.5).max(22_050.0);
    let mut edges = DEFAULT_BAND_EDGES_HZ;
    for i in 0..6 {
        let v = raw[i];
        edges[i] = if v.is_finite() {
            v.clamp(10.0, ny_hi)
        } else {
            DEFAULT_BAND_EDGES_HZ[i].clamp(10.0, ny_hi)
        };
    }
    for i in 1..6 {
        if edges[i] <= edges[i - 1] {
            edges[i] = (edges[i - 1] + 10.0).min(ny_hi);
        }
    }
    edges[5] = edges[5].min(ny_hi);
    if edges[5] <= edges[4] {
        edges[5] = (edges[4] + 10.0).min(ny_hi);
    }
    edges
}

pub fn app_support_dir() -> PathBuf {
    match std::env::var_os("HOME") {
        Some(home) => PathBuf::from(home).join("Library/Application Support/EAR Monitor"),
        None => std::env::temp_dir().join("ear-monitor"),
    }
}

pub fn settings_path() -> PathBuf {
    app_support_dir().join("settings.json")
}

pub fn headphone_eq_path() -> PathBuf {
    app_support_dir().join("headphone-eq.json")
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), SettingsStoreError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| SettingsStoreError::Io(err.to_string()))?;
    }
    let json = serde_json::to_string_pretty(value)
        .map_err(|err| SettingsStoreError::Json(err.to_string()))?;
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("state.json");
    let tmp_path = path.with_file_name(format!(".{file_name}.{}.tmp", std::process::id()));
    fs::write(&tmp_path, json.as_bytes()).map_err(|err| SettingsStoreError::Io(err.to_string()))?;
    fs::rename(&tmp_path, path).map_err(|err| {
        let _ = fs::remove_file(&tmp_path);
        SettingsStoreError::Io(err.to_string())
    })?;
    Ok(())
}

pub fn load_settings() -> AppSettings {
    load_settings_from(&settings_path()).unwrap_or_default()
}

pub fn load_settings_from(path: &Path) -> Result<AppSettings, SettingsStoreError> {
    if !path.exists() {
        return Ok(AppSettings::default());
    }
    let text = fs::read_to_string(path).map_err(|err| SettingsStoreError::Io(err.to_string()))?;
    let parsed: AppSettings =
        serde_json::from_str(&text).map_err(|err| SettingsStoreError::Json(err.to_string()))?;
    Ok(parsed.sanitized())
}

pub fn save_settings(settings: &AppSettings) -> Result<(), SettingsStoreError> {
    save_settings_to(&settings_path(), settings)
}

pub fn save_settings_to(path: &Path, settings: &AppSettings) -> Result<(), SettingsStoreError> {
    let clean = settings.clone().sanitized();
    atomic_write_json(path, &clean)
}

pub fn load_headphone_eq() -> HeadphoneEqPersistedState {
    load_headphone_eq_from(&headphone_eq_path()).unwrap_or_default()
}

pub fn load_headphone_eq_from(
    path: &Path,
) -> Result<HeadphoneEqPersistedState, SettingsStoreError> {
    if !path.exists() {
        return Ok(HeadphoneEqPersistedState::default());
    }
    let text = fs::read_to_string(path).map_err(|err| SettingsStoreError::Io(err.to_string()))?;
    serde_json::from_str::<HeadphoneEqPersistedState>(&text)
        .map_err(|err| SettingsStoreError::Json(err.to_string()))
}

pub fn save_headphone_eq(state: &HeadphoneEqPersistedState) -> Result<(), SettingsStoreError> {
    save_headphone_eq_to(&headphone_eq_path(), state)
}

pub fn save_headphone_eq_to(
    path: &Path,
    state: &HeadphoneEqPersistedState,
) -> Result<(), SettingsStoreError> {
    atomic_write_json(path, state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip_and_sanitization() -> Result<(), SettingsStoreError> {
        let dir = std::env::temp_dir().join(format!("ear-settings-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("settings.json");

        let mut s = AppSettings::default();
        s.spectrum.fft_size = 4096;
        s.spectrum.tilt_db_per_oct = 4.5;
        s.spectrum.weighting = WeightingKind::A;
        s.goniometer.mode = GoniometerMode::PolarLevel;
        s.goniometer.radial_gamma = 0.65;
        s.goniometer.gate_db = -14.0;
        s.levels.channel_mode = MeterChannelMode::Ms;
        s.levels.volume_scale = VolumeScaleMode::Linear;
        s.loudness.target_lufs = -23.0;
        s.filters.hpf_enabled = true;
        s.filters.hpf_freq_hz = 120.0;
        s.audio_io.preferred_output = Some("Built-in Output".to_string());

        save_settings_to(&path, &s)?;
        let loaded = load_settings_from(&path)?;
        assert_eq!(loaded.spectrum.fft_size, 4096);
        assert!((loaded.spectrum.tilt_db_per_oct - 4.5).abs() < 1e-6);
        assert_eq!(loaded.spectrum.weighting, WeightingKind::A);
        assert_eq!(loaded.goniometer.mode, GoniometerMode::PolarLevel);
        assert_eq!(loaded.levels.volume_scale, VolumeScaleMode::Linear);
        assert!((loaded.loudness.target_lufs - (-23.0)).abs() < 1e-6);
        assert_eq!(
            loaded.audio_io.preferred_output.as_deref(),
            Some("Built-in Output")
        );

        let eq_path = dir.join("headphone-eq.json");
        let eq_state = HeadphoneEqPersistedState {
            bypassed: false,
            listen_match: true,
            profile: None,
        };
        save_headphone_eq_to(&eq_path, &eq_state)?;
        let eq_loaded = load_headphone_eq_from(&eq_path)?;
        assert_eq!(eq_loaded, eq_state);

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn sanitizes_out_of_range_and_nan_values() {
        let mut s = AppSettings::default();
        s.spectrum.fft_size = 3000;
        s.spectrum.tilt_db_per_oct = f32::NAN;
        s.goniometer.radial_gamma = 9.0;
        s.loudness.target_lufs = -17.0;
        s.filters.band_edges_hz = [100.0, 50.0, 20.0, 500.0, 400.0, 300.0];
        let clean = s.sanitized();
        assert_eq!(clean.spectrum.fft_size, 2048);
        assert!((clean.spectrum.tilt_db_per_oct - 3.0).abs() < 1e-6);
        assert!((clean.goniometer.radial_gamma - 1.0).abs() < 1e-6);
        assert!((clean.loudness.target_lufs - (-16.0)).abs() < 1e-6);
        for w in clean.filters.band_edges_hz.windows(2) {
            assert!(w[1] > w[0]);
        }
    }
}
