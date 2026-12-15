use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

use ear_dsp::biquad::BiquadCoeffs;
use thiserror::Error;

use crate::monitor_dsp::{MonitorDsp, MonitorMode, DEFAULT_BAND_EDGES_HZ, MAX_EQ_BANDS};
use crate::signal_source::{
    ActiveSourceKind, GeneratorConfig, SignalGenerator, StereoRingConsumer, StereoRingProducer,
};

#[derive(Debug, Error)]
pub enum EngineError {
    #[error("device error: {0}")]
    Device(String),
    #[error("stream build error: {0}")]
    Stream(String),
    #[error("source error: {0}")]
    Source(String),
    #[error("metering error: {0}")]
    Metering(String),
}

#[derive(Debug, Clone, Copy)]
#[allow(clippy::large_enum_variant)]
pub enum RtCommand {
    SetMode(MonitorMode),
    SetBandMasks {
        solo_mask: u8,
        mute_mask: u8,
    },
    SetBandEdges([f64; 6]),
    SetHpf {
        enabled: bool,
        freq_hz: f32,
    },
    SetLpf {
        enabled: bool,
        freq_hz: f32,
    },
    SetMasterGainDb(f32),
    SetLimiter {
        enabled: bool,
        ceiling_db: f32,
    },
    SetEqEnabled(bool),
    SetEqPreampDb(f32),
    SetEqBandCount(u8),
    SetEqBand {
        index: u8,
        coeffs: BiquadCoeffs,
    },
    ApplyEqProfile {
        preamp_db: f32,
        band_count: u8,
        coeffs: [BiquadCoeffs; MAX_EQ_BANDS],
        enabled: bool,
    },
    SetSourceKind(ActiveSourceKind),
    SetGeneratorConfig(GeneratorConfig),
    SetPassthroughEnabled(bool),
    SetFilePlaying(bool),
    SetFileEof(bool),
    FlushFileRing,
    ResetDsp,
}

#[derive(Debug, Clone)]
pub struct CachedDspState {
    pub mode: MonitorMode,
    pub solo_mask: u8,
    pub mute_mask: u8,
    pub band_edges_hz: [f64; 6],
    pub hpf_enabled: bool,
    pub hpf_freq_hz: f32,
    pub lpf_enabled: bool,
    pub lpf_freq_hz: f32,
    pub master_gain_db: f32,
    pub limiter_enabled: bool,
    pub limiter_ceiling_db: f32,
    pub eq_enabled: bool,
    pub eq_preamp_db: f32,
    pub eq_band_count: u8,
    pub eq_coeffs: [BiquadCoeffs; MAX_EQ_BANDS],
    pub generator_config: GeneratorConfig,
}

impl Default for CachedDspState {
    fn default() -> Self {
        Self {
            mode: MonitorMode::Lr,
            solo_mask: 0,
            mute_mask: 0,
            band_edges_hz: DEFAULT_BAND_EDGES_HZ,
            hpf_enabled: false,
            hpf_freq_hz: 80.0,
            lpf_enabled: false,
            lpf_freq_hz: 16_000.0,
            master_gain_db: 0.0,
            limiter_enabled: true,
            limiter_ceiling_db: -0.3,
            eq_enabled: false,
            eq_preamp_db: 0.0,
            eq_band_count: 0,
            eq_coeffs: [BiquadCoeffs::identity(); MAX_EQ_BANDS],
            generator_config: GeneratorConfig::default(),
        }
    }
}

impl CachedDspState {
    pub fn apply_command(&mut self, cmd: RtCommand) {
        match cmd {
            RtCommand::SetMode(mode) => self.mode = mode,
            RtCommand::SetBandMasks {
                solo_mask,
                mute_mask,
            } => {
                self.solo_mask = solo_mask;
                self.mute_mask = mute_mask;
            }
            RtCommand::SetBandEdges(edges) => self.band_edges_hz = edges,
            RtCommand::SetHpf { enabled, freq_hz } => {
                self.hpf_enabled = enabled;
                self.hpf_freq_hz = freq_hz;
            }
            RtCommand::SetLpf { enabled, freq_hz } => {
                self.lpf_enabled = enabled;
                self.lpf_freq_hz = freq_hz;
            }
            RtCommand::SetMasterGainDb(db) => self.master_gain_db = db,
            RtCommand::SetLimiter {
                enabled,
                ceiling_db,
            } => {
                self.limiter_enabled = enabled;
                self.limiter_ceiling_db = ceiling_db;
            }
            RtCommand::SetEqEnabled(enabled) => self.eq_enabled = enabled,
            RtCommand::SetEqPreampDb(db) => self.eq_preamp_db = db,
            RtCommand::SetEqBandCount(count) => self.eq_band_count = count,
            RtCommand::SetEqBand { index, coeffs } => {
                if usize::from(index) < MAX_EQ_BANDS {
                    self.eq_coeffs[usize::from(index)] = coeffs;
                }
            }
            RtCommand::ApplyEqProfile {
                preamp_db,
                band_count,
                coeffs,
                enabled,
            } => {
                self.eq_preamp_db = preamp_db;
                self.eq_band_count = band_count;
                self.eq_coeffs = coeffs;
                self.eq_enabled = enabled;
            }
            RtCommand::SetGeneratorConfig(cfg) => self.generator_config = cfg,
            _ => {}
        }
    }

    pub fn replay_commands(&self) -> [RtCommand; 9] {
        [
            RtCommand::SetMode(self.mode),
            RtCommand::SetBandMasks {
                solo_mask: self.solo_mask,
                mute_mask: self.mute_mask,
            },
            RtCommand::SetBandEdges(self.band_edges_hz),
            RtCommand::SetHpf {
                enabled: self.hpf_enabled,
                freq_hz: self.hpf_freq_hz,
            },
            RtCommand::SetLpf {
                enabled: self.lpf_enabled,
                freq_hz: self.lpf_freq_hz,
            },
            RtCommand::SetMasterGainDb(self.master_gain_db),
            RtCommand::SetLimiter {
                enabled: self.limiter_enabled,
                ceiling_db: self.limiter_ceiling_db,
            },
            RtCommand::ApplyEqProfile {
                preamp_db: self.eq_preamp_db,
                band_count: self.eq_band_count,
                coeffs: self.eq_coeffs,
                enabled: self.eq_enabled,
            },
            RtCommand::SetGeneratorConfig(self.generator_config),
        ]
    }
}

pub fn push_converted_input<T: Copy>(
    data: &[T],
    channels: usize,
    to_f32: fn(T) -> f32,
    resampler: &mut InputResamplerState,
    producer: &mut StereoRingProducer,
    overflows: &AtomicU64,
) {
    let mut tmp = [0.0_f32; 16];
    let copy_ch = channels.min(16);
    for frame in data.chunks_exact(channels) {
        for idx in 0..copy_ch {
            tmp[idx] = to_f32(frame[idx]);
        }
        let (l, r) = downmix_input_frame(&tmp[..copy_ch], 0);
        resampler.push_frame(l, r, producer, overflows);
    }
}

pub struct RtTelemetryCounters {
    pub limiter_gr_bits: Arc<AtomicU32>,
    pub callback_frames: Arc<AtomicU64>,
    pub file_played_frames: Arc<AtomicU64>,
    pub file_underflows: Arc<AtomicU64>,
    pub input_underflows: Arc<AtomicU64>,
    pub input_overflows: Arc<AtomicU64>,
    pub telemetry_drops: Arc<AtomicU64>,
    pub output_stream_errors: Arc<AtomicU64>,
    pub input_stream_errors: Arc<AtomicU64>,
    pub file_eof_drained: Arc<AtomicBool>,
}

impl Default for RtTelemetryCounters {
    fn default() -> Self {
        Self {
            limiter_gr_bits: Arc::new(AtomicU32::new(0.0_f32.to_bits())),
            callback_frames: Arc::new(AtomicU64::new(0)),
            file_played_frames: Arc::new(AtomicU64::new(0)),
            file_underflows: Arc::new(AtomicU64::new(0)),
            input_underflows: Arc::new(AtomicU64::new(0)),
            input_overflows: Arc::new(AtomicU64::new(0)),
            telemetry_drops: Arc::new(AtomicU64::new(0)),
            output_stream_errors: Arc::new(AtomicU64::new(0)),
            input_stream_errors: Arc::new(AtomicU64::new(0)),
            file_eof_drained: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct XrunStats {
    pub file_underflows: u64,
    pub input_underflows: u64,
    pub input_overflows: u64,
    pub telemetry_drops: u64,
    pub output_stream_errors: u64,
    pub input_stream_errors: u64,
    pub command_drops: u64,
}

impl RtTelemetryCounters {
    pub fn xrun_stats(&self, command_drops: u64) -> XrunStats {
        XrunStats {
            file_underflows: self.file_underflows.load(Ordering::Relaxed),
            input_underflows: self.input_underflows.load(Ordering::Relaxed),
            input_overflows: self.input_overflows.load(Ordering::Relaxed),
            telemetry_drops: self.telemetry_drops.load(Ordering::Relaxed),
            output_stream_errors: self.output_stream_errors.load(Ordering::Relaxed),
            input_stream_errors: self.input_stream_errors.load(Ordering::Relaxed),
            command_drops,
        }
    }

    pub fn clone_shared(&self) -> Self {
        Self {
            limiter_gr_bits: Arc::clone(&self.limiter_gr_bits),
            callback_frames: Arc::clone(&self.callback_frames),
            file_played_frames: Arc::clone(&self.file_played_frames),
            file_underflows: Arc::clone(&self.file_underflows),
            input_underflows: Arc::clone(&self.input_underflows),
            input_overflows: Arc::clone(&self.input_overflows),
            telemetry_drops: Arc::clone(&self.telemetry_drops),
            output_stream_errors: Arc::clone(&self.output_stream_errors),
            input_stream_errors: Arc::clone(&self.input_stream_errors),
            file_eof_drained: Arc::clone(&self.file_eof_drained),
        }
    }
}

#[inline]
pub fn latch_min_gr_db(slot: &AtomicU32, gr_db: f32) {
    if !gr_db.is_finite() || gr_db >= 0.0 {
        return;
    }
    let mut cur_bits = slot.load(Ordering::Relaxed);
    loop {
        let cur_val = f32::from_bits(cur_bits);
        if cur_val <= gr_db {
            return;
        }
        match slot.compare_exchange_weak(
            cur_bits,
            gr_db.to_bits(),
            Ordering::Release,
            Ordering::Relaxed,
        ) {
            Ok(_) => return,
            Err(next) => cur_bits = next,
        }
    }
}

#[inline]
pub fn sanitize_sample(s: f32) -> f32 {
    if s.is_finite() {
        s.clamp(-8.0, 8.0)
    } else {
        0.0
    }
}

#[inline]
pub fn downmix_input_frame(frame: &[f32], channel_offset: usize) -> (f32, f32) {
    let ch = frame.len();
    if ch == 0 {
        return (0.0, 0.0);
    }
    let base = channel_offset.min(ch.saturating_sub(1));
    let mut l = sanitize_sample(frame[base]);
    if ch == 1 {
        return (l, l);
    }
    let mut r = sanitize_sample(frame[(base + 1).min(ch - 1)]);
    if ch > 2 {
        let mut extra_l = 0.0_f32;
        let mut extra_r = 0.0_f32;
        for (idx, &sample) in frame.iter().enumerate().skip(2) {
            let s = sanitize_sample(sample) * 0.5;
            if idx % 2 == 0 {
                extra_l += s;
            } else {
                extra_r += s;
            }
        }
        let scale = 1.0 / (1.0 + 0.25 * ((ch - 2) as f32));
        l = (l + extra_l) * scale;
        r = (r + extra_r) * scale;
    }
    (l, r)
}

pub struct InputResamplerState {
    input_rate: u32,
    target_rate: u32,
    ratio: f64,
    phase: f64,
    prev: (f32, f32),
    has_prev: bool,
}

impl InputResamplerState {
    pub fn new(input_rate: u32, target_rate: u32) -> Self {
        let ir = input_rate.max(1);
        let tr = target_rate.max(1);
        Self {
            input_rate: ir,
            target_rate: tr,
            ratio: f64::from(ir) / f64::from(tr),
            phase: 0.0,
            prev: (0.0, 0.0),
            has_prev: false,
        }
    }

    #[inline]
    pub fn push_frame(
        &mut self,
        l: f32,
        r: f32,
        producer: &mut StereoRingProducer,
        overflows: &AtomicU64,
    ) {
        if self.input_rate == self.target_rate {
            if !producer.push_frame(l, r) {
                overflows.fetch_add(1, Ordering::Relaxed);
            }
            return;
        }
        if !self.has_prev {
            self.prev = (l, r);
            self.has_prev = true;
            if !producer.push_frame(l, r) {
                overflows.fetch_add(1, Ordering::Relaxed);
            }
            return;
        }
        while self.phase < 1.0 {
            let frac = self.phase as f32;
            let ol = self.prev.0 + (l - self.prev.0) * frac;
            let or = self.prev.1 + (r - self.prev.1) * frac;
            if !producer.push_frame(ol, or) {
                overflows.fetch_add(1, Ordering::Relaxed);
            }
            self.phase += self.ratio;
        }
        self.phase -= 1.0;
        self.prev = (l, r);
    }
}

#[inline]
pub fn write_output_frame_i32(frame: &mut [i32], l: f32, r: f32, audible_gain: f32) {
    let ol = if l.is_finite() { l * audible_gain } else { 0.0 };
    let or = if r.is_finite() { r * audible_gain } else { 0.0 };
    if frame.len() == 1 {
        let mono = 0.5 * (f64::from(ol) + f64::from(or));
        frame[0] = (mono.clamp(-1.0, 1.0) * 2_147_483_647.0).round() as i32;
    } else {
        frame[0] = (f64::from(ol).clamp(-1.0, 1.0) * 2_147_483_647.0).round() as i32;
        frame[1] = (f64::from(or).clamp(-1.0, 1.0) * 2_147_483_647.0).round() as i32;
        for extra in frame.iter_mut().skip(2) {
            *extra = 0;
        }
    }
}

#[inline]
pub fn write_output_frame_u16(frame: &mut [u16], l: f32, r: f32, audible_gain: f32) {
    let ol = if l.is_finite() { l * audible_gain } else { 0.0 };
    let or = if r.is_finite() { r * audible_gain } else { 0.0 };
    if frame.len() == 1 {
        let mono = 0.5 * (ol + or);
        frame[0] = ((mono.clamp(-1.0, 1.0) * 0.5 + 0.5) * 65_535.0).round() as u16;
    } else {
        frame[0] = ((ol.clamp(-1.0, 1.0) * 0.5 + 0.5) * 65_535.0).round() as u16;
        frame[1] = ((or.clamp(-1.0, 1.0) * 0.5 + 0.5) * 65_535.0).round() as u16;
        for extra in frame.iter_mut().skip(2) {
            *extra = 32_768;
        }
    }
}

#[inline]
pub fn write_output_frame_f64(frame: &mut [f64], l: f32, r: f32, audible_gain: f32) {
    let ol = if l.is_finite() {
        f64::from(l * audible_gain)
    } else {
        0.0
    };
    let or = if r.is_finite() {
        f64::from(r * audible_gain)
    } else {
        0.0
    };
    if frame.len() == 1 {
        frame[0] = 0.5 * (ol + or);
    } else {
        frame[0] = ol;
        frame[1] = or;
        for extra in frame.iter_mut().skip(2) {
            *extra = 0.0;
        }
    }
}

#[inline]
pub fn i16_to_f32(s: i16) -> f32 {
    f32::from(s) * (1.0 / 32_768.0)
}

#[inline]
pub fn i32_to_f32(s: i32) -> f32 {
    (f64::from(s) * (1.0 / 2_147_483_648.0)) as f32
}

#[inline]
pub fn u16_to_f32(s: u16) -> f32 {
    (f32::from(s) * (2.0 / 65_535.0)) - 1.0
}

#[inline]
pub fn f64_to_f32(s: f64) -> f32 {
    s as f32
}

#[allow(clippy::too_many_arguments)]
pub fn run_software_fallback_block(
    dsp: &mut MonitorDsp,
    active_source: ActiveSourceKind,
    software_gen: &mut SignalGenerator,
    file_playing: &mut bool,
    file_eof_reached: bool,
    fallback_file_cons: &mut Option<StereoRingConsumer>,
    counters: &RtTelemetryCounters,
    scratch: &mut [f32],
) -> f32 {
    let mut worst_gr = 0.0_f32;
    for pair in scratch.as_chunks_mut::<2>().0 {
        let (l, r) = match active_source {
            ActiveSourceKind::Generator => software_gen.next_frame(),
            ActiveSourceKind::LocalFile => {
                if *file_playing {
                    if let Some(cons) = fallback_file_cons.as_mut() {
                        if let Some(frame) = cons.pop_frame() {
                            counters.file_played_frames.fetch_add(1, Ordering::Relaxed);
                            frame
                        } else if file_eof_reached {
                            *file_playing = false;
                            counters.file_eof_drained.store(true, Ordering::Release);
                            (0.0, 0.0)
                        } else {
                            (0.0, 0.0)
                        }
                    } else {
                        (0.0, 0.0)
                    }
                } else {
                    (0.0, 0.0)
                }
            }
            ActiveSourceKind::LiveInput => (0.0, 0.0),
        };
        let (ol, or) = dsp.process_frame(l, r);
        worst_gr = worst_gr.min(dsp.last_gain_reduction_db());
        pair[0] = ol;
        pair[1] = or;
    }
    worst_gr
}

pub fn apply_dsp_only(dsp: &mut MonitorDsp, cmd: RtCommand) {
    match cmd {
        RtCommand::SetMode(mode) => dsp.set_mode(mode),
        RtCommand::SetBandMasks {
            solo_mask,
            mute_mask,
        } => dsp.set_band_masks(solo_mask, mute_mask),
        RtCommand::SetBandEdges(edges) => dsp.set_band_edges_hz(edges),
        RtCommand::SetHpf { enabled, freq_hz } => dsp.set_hpf(enabled, freq_hz),
        RtCommand::SetLpf { enabled, freq_hz } => dsp.set_lpf(enabled, freq_hz),
        RtCommand::SetMasterGainDb(db) => dsp.set_master_gain_db(db),
        RtCommand::SetLimiter {
            enabled,
            ceiling_db,
        } => dsp.set_limiter(enabled, ceiling_db),
        RtCommand::SetEqEnabled(enabled) => dsp.set_eq_enabled(enabled),
        RtCommand::SetEqPreampDb(db) => dsp.set_eq_preamp_db(db),
        RtCommand::SetEqBandCount(count) => dsp.set_eq_band_count(usize::from(count)),
        RtCommand::SetEqBand { index, coeffs } => {
            dsp.set_eq_band_coeffs(usize::from(index), coeffs);
        }
        RtCommand::ApplyEqProfile {
            preamp_db,
            band_count,
            coeffs,
            enabled,
        } => {
            dsp.set_eq_preamp_db(preamp_db);
            dsp.set_eq_band_count(usize::from(band_count));
            for (idx, c) in coeffs.iter().enumerate().take(usize::from(band_count)) {
                dsp.set_eq_band_coeffs(idx, *c);
            }
            dsp.set_eq_enabled(enabled);
        }
        RtCommand::ResetDsp => dsp.reset_states(),
        _ => {}
    }
}
