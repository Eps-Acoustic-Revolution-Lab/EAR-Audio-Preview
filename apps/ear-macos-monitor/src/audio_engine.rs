use std::path::Path;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig};
use ear_dsp::biquad::BiquadCoeffs;
use ear_dsp::weighting::WeightingKind;
use rtrb::{Consumer, Producer, RingBuffer};
use thiserror::Error;

use crate::audio_devices::{
    enumerate_devices, find_input_device, find_output_device, select_input_config,
    select_output_config, AudioDeviceInventory,
};
use crate::metering::{MeteringEngine, TelemetrySnapshot};
use crate::monitor_dsp::{MonitorDsp, MonitorMode, PreparedEqProfile};
use crate::signal_source::{
    create_stereo_ring, resample_stereo_linear, ActiveSourceKind, FilePlaybackInfo,
    GeneratorConfig, LocalAudioFileSource, SignalGenerator, StereoRingConsumer, StereoRingProducer,
};

const FILE_RING_CAPACITY_FRAMES: usize = 32_768;
const INPUT_RING_CAPACITY_FRAMES: usize = 16_384;
const TELEMETRY_RING_CAPACITY_FRAMES: usize = 16_384;
const COMMAND_RING_CAPACITY: usize = 256;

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
pub enum RtCommand {
    SetMode(MonitorMode),
    SetBandMasks { solo_mask: u8, mute_mask: u8 },
    SetHpf { enabled: bool, freq_hz: f32 },
    SetLpf { enabled: bool, freq_hz: f32 },
    SetMasterGainDb(f32),
    SetLimiter { enabled: bool, ceiling_db: f32 },
    SetEqEnabled(bool),
    SetEqPreampDb(f32),
    SetEqBandCount(u8),
    SetEqBand { index: u8, coeffs: BiquadCoeffs },
    SetSourceKind(ActiveSourceKind),
    SetGeneratorConfig(GeneratorConfig),
    SetPassthroughEnabled(bool),
    SetFilePlaying(bool),
    ResetDsp,
}

struct RtProcessorState {
    dsp: MonitorDsp,
    generator: SignalGenerator,
    source_kind: ActiveSourceKind,
    passthrough_enabled: bool,
    file_playing: bool,
    cmd_cons: Consumer<RtCommand>,
    file_cons: StereoRingConsumer,
    input_cons: StereoRingConsumer,
    telemetry_prod: StereoRingProducer,
    limiter_gr_bits: Arc<AtomicU32>,
    callback_frames: Arc<AtomicU64>,
}

impl RtProcessorState {
    fn drain_commands(&mut self) {
        while let Ok(cmd) = self.cmd_cons.pop() {
            self.apply_command(cmd);
        }
    }

    fn apply_command(&mut self, cmd: RtCommand) {
        match cmd {
            RtCommand::SetMode(mode) => self.dsp.set_mode(mode),
            RtCommand::SetBandMasks {
                solo_mask,
                mute_mask,
            } => self.dsp.set_band_masks(solo_mask, mute_mask),
            RtCommand::SetHpf { enabled, freq_hz } => self.dsp.set_hpf(enabled, freq_hz),
            RtCommand::SetLpf { enabled, freq_hz } => self.dsp.set_lpf(enabled, freq_hz),
            RtCommand::SetMasterGainDb(db) => self.dsp.set_master_gain_db(db),
            RtCommand::SetLimiter {
                enabled,
                ceiling_db,
            } => self.dsp.set_limiter(enabled, ceiling_db),
            RtCommand::SetEqEnabled(enabled) => self.dsp.set_eq_enabled(enabled),
            RtCommand::SetEqPreampDb(db) => self.dsp.set_eq_preamp_db(db),
            RtCommand::SetEqBandCount(count) => self.dsp.set_eq_band_count(usize::from(count)),
            RtCommand::SetEqBand { index, coeffs } => {
                self.dsp.set_eq_band_coeffs(usize::from(index), coeffs);
            }
            RtCommand::SetSourceKind(kind) => self.source_kind = kind,
            RtCommand::SetGeneratorConfig(cfg) => self.generator.set_config(cfg),
            RtCommand::SetPassthroughEnabled(enabled) => self.passthrough_enabled = enabled,
            RtCommand::SetFilePlaying(playing) => self.file_playing = playing,
            RtCommand::ResetDsp => self.dsp.reset_states(),
        }
    }

    #[inline]
    fn next_processed_frame(&mut self) -> (f32, f32, bool) {
        let (in_l, in_r) = match self.source_kind {
            ActiveSourceKind::Generator => self.generator.next_frame(),
            ActiveSourceKind::LocalFile => {
                if self.file_playing {
                    self.file_cons.pop_frame().unwrap_or((0.0, 0.0))
                } else {
                    (0.0, 0.0)
                }
            }
            ActiveSourceKind::LiveInput => self.input_cons.pop_frame().unwrap_or((0.0, 0.0)),
        };
        let (out_l, out_r) = self.dsp.process_frame(in_l, in_r);
        let _ = self.telemetry_prod.push_frame(out_l, out_r);
        let audible = match self.source_kind {
            ActiveSourceKind::LiveInput => self.passthrough_enabled,
            ActiveSourceKind::LocalFile | ActiveSourceKind::Generator => true,
        };
        (out_l, out_r, audible)
    }

    fn process_output_f32(&mut self, output: &mut [f32], channels: usize) {
        self.drain_commands();
        let ch = channels.max(1);
        let mut worst_gr = 0.0_f32;
        let mut frames = 0_u64;
        for frame in output.chunks_exact_mut(ch) {
            let (l, r, audible) = self.next_processed_frame();
            let gr = self.dsp.last_gain_reduction_db();
            if gr < worst_gr {
                worst_gr = gr;
            }
            write_output_frame_f32(frame, l, r, audible);
            frames += 1;
        }
        self.limiter_gr_bits
            .store(worst_gr.to_bits(), Ordering::Relaxed);
        self.callback_frames.fetch_add(frames, Ordering::Relaxed);
    }

    fn process_output_i16(&mut self, output: &mut [i16], channels: usize) {
        self.drain_commands();
        let ch = channels.max(1);
        let mut worst_gr = 0.0_f32;
        let mut frames = 0_u64;
        for frame in output.chunks_exact_mut(ch) {
            let (l, r, audible) = self.next_processed_frame();
            let gr = self.dsp.last_gain_reduction_db();
            if gr < worst_gr {
                worst_gr = gr;
            }
            let (ol, or) = if audible { (l, r) } else { (0.0, 0.0) };
            let sl = (ol.clamp(-1.0, 1.0) * 32_767.0) as i16;
            let sr = (or.clamp(-1.0, 1.0) * 32_767.0) as i16;
            if frame.len() == 1 {
                frame[0] = ((i32::from(sl) + i32::from(sr)) / 2) as i16;
            } else {
                frame[0] = sl;
                frame[1] = sr;
                for extra in frame.iter_mut().skip(2) {
                    *extra = 0;
                }
            }
            frames += 1;
        }
        self.limiter_gr_bits
            .store(worst_gr.to_bits(), Ordering::Relaxed);
        self.callback_frames.fetch_add(frames, Ordering::Relaxed);
    }
}

#[inline]
fn write_output_frame_f32(frame: &mut [f32], l: f32, r: f32, audible: bool) {
    let (ol, or) = if audible { (l, r) } else { (0.0, 0.0) };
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

fn build_output_stream(
    device: &cpal::Device,
    supported: cpal::SupportedStreamConfig,
    mut state: RtProcessorState,
) -> Result<Stream, EngineError> {
    let channels = usize::from(supported.channels());
    let sample_format = supported.sample_format();
    let config: StreamConfig = supported.into();
    let err_fn = |_err: cpal::StreamError| {};
    let stream = match sample_format {
        SampleFormat::F32 => device.build_output_stream(
            &config,
            move |data: &mut [f32], _| state.process_output_f32(data, channels),
            err_fn,
            None,
        ),
        SampleFormat::I16 => device.build_output_stream(
            &config,
            move |data: &mut [i16], _| state.process_output_i16(data, channels),
            err_fn,
            None,
        ),
        other => {
            return Err(EngineError::Stream(format!(
                "unsupported output sample format: {other:?}"
            )));
        }
    }
    .map_err(|err| EngineError::Stream(err.to_string()))?;
    stream
        .play()
        .map_err(|err| EngineError::Stream(err.to_string()))?;
    Ok(stream)
}

fn build_input_stream(
    device: &cpal::Device,
    supported: cpal::SupportedStreamConfig,
    mut producer: StereoRingProducer,
) -> Result<Stream, EngineError> {
    let channels = usize::from(supported.channels()).max(1);
    let sample_format = supported.sample_format();
    let config: StreamConfig = supported.into();
    let err_fn = |_err: cpal::StreamError| {};
    let stream = match sample_format {
        SampleFormat::F32 => device.build_input_stream(
            &config,
            move |data: &[f32], _| {
                for frame in data.chunks_exact(channels) {
                    let l = frame[0];
                    let r = if channels >= 2 { frame[1] } else { l };
                    let _ = producer.push_frame(l, r);
                }
            },
            err_fn,
            None,
        ),
        SampleFormat::I16 => device.build_input_stream(
            &config,
            move |data: &[i16], _| {
                for frame in data.chunks_exact(channels) {
                    let l = f32::from(frame[0]) * (1.0 / 32_768.0);
                    let r = if channels >= 2 {
                        f32::from(frame[1]) * (1.0 / 32_768.0)
                    } else {
                        l
                    };
                    let _ = producer.push_frame(l, r);
                }
            },
            err_fn,
            None,
        ),
        other => {
            return Err(EngineError::Stream(format!(
                "unsupported input sample format: {other:?}"
            )));
        }
    }
    .map_err(|err| EngineError::Stream(err.to_string()))?;
    stream
        .play()
        .map_err(|err| EngineError::Stream(err.to_string()))?;
    Ok(stream)
}

pub struct AudioMonitorEngine {
    sample_rate_hz: u32,
    devices: AudioDeviceInventory,
    selected_input_name: Option<String>,
    selected_output_name: Option<String>,
    _output_stream: Option<Stream>,
    _input_stream: Option<Stream>,
    cmd_prod: Producer<RtCommand>,
    file_prod: StereoRingProducer,
    telemetry_cons: StereoRingConsumer,
    limiter_gr_bits: Arc<AtomicU32>,
    callback_frames: Arc<AtomicU64>,
    metering: MeteringEngine,
    file_source: Option<LocalAudioFileSource>,
    file_playing: bool,
    file_looping: bool,
    file_decode_scratch: Vec<f32>,
    file_resample_scratch: Vec<f32>,
    last_status: String,
    software_fallback: Option<MonitorDsp>,
    software_gen: SignalGenerator,
    active_source: ActiveSourceKind,
    passthrough_enabled: bool,
}

impl AudioMonitorEngine {
    pub fn new() -> Result<Self, EngineError> {
        let devices = enumerate_devices().map_err(|err| EngineError::Device(err.to_string()))?;
        let selected_input_name = devices.default_input.clone();
        let selected_output_name = devices.default_output.clone();

        let mut engine = Self::build_with_devices(
            devices,
            selected_input_name,
            selected_output_name,
            ActiveSourceKind::Generator,
        )?;
        engine.send_command(RtCommand::SetSourceKind(ActiveSourceKind::Generator));
        engine.send_command(RtCommand::SetPassthroughEnabled(false));
        Ok(engine)
    }

    fn build_with_devices(
        devices: AudioDeviceInventory,
        selected_input_name: Option<String>,
        selected_output_name: Option<String>,
        active_source: ActiveSourceKind,
    ) -> Result<Self, EngineError> {
        let (cmd_prod, cmd_cons) = RingBuffer::<RtCommand>::new(COMMAND_RING_CAPACITY);
        let (file_prod, file_cons) = create_stereo_ring(FILE_RING_CAPACITY_FRAMES);
        let (input_prod, input_cons) = create_stereo_ring(INPUT_RING_CAPACITY_FRAMES);
        let (telemetry_prod, telemetry_cons) = create_stereo_ring(TELEMETRY_RING_CAPACITY_FRAMES);
        let limiter_gr_bits = Arc::new(AtomicU32::new(0.0_f32.to_bits()));
        let callback_frames = Arc::new(AtomicU64::new(0));

        let mut sample_rate_hz = 48_000_u32;
        let mut output_stream = None;
        let mut status = "CoreAudio active".to_string();
        let mut software_fallback = None;

        if let Ok(out_dev) = find_output_device(selected_output_name.as_deref()) {
            if let Ok(out_cfg) = select_output_config(&out_dev, 48_000) {
                sample_rate_hz = out_cfg.sample_rate().0;
                let rt_state = RtProcessorState {
                    dsp: MonitorDsp::new(f64::from(sample_rate_hz)),
                    generator: SignalGenerator::new(
                        f64::from(sample_rate_hz),
                        GeneratorConfig::default(),
                    ),
                    source_kind: active_source,
                    passthrough_enabled: false,
                    file_playing: false,
                    cmd_cons,
                    file_cons,
                    input_cons,
                    telemetry_prod,
                    limiter_gr_bits: Arc::clone(&limiter_gr_bits),
                    callback_frames: Arc::clone(&callback_frames),
                };
                match build_output_stream(&out_dev, out_cfg, rt_state) {
                    Ok(stream) => {
                        output_stream = Some(stream);
                    }
                    Err(err) => {
                        status = format!("Software clock ({err})");
                        software_fallback = Some(MonitorDsp::new(f64::from(sample_rate_hz)));
                    }
                }
            }
        } else {
            status = "Software clock (no output device)".to_string();
            software_fallback = Some(MonitorDsp::new(f64::from(sample_rate_hz)));
        }

        let input_stream = if output_stream.is_some() {
            find_input_device(selected_input_name.as_deref())
                .ok()
                .and_then(|dev| {
                    select_input_config(&dev, sample_rate_hz)
                        .ok()
                        .and_then(|cfg| build_input_stream(&dev, cfg, input_prod).ok())
                })
        } else {
            None
        };

        let metering = MeteringEngine::new(sample_rate_hz)
            .map_err(|err| EngineError::Metering(err.to_string()))?;

        Ok(Self {
            sample_rate_hz,
            devices,
            selected_input_name,
            selected_output_name,
            _output_stream: output_stream,
            _input_stream: input_stream,
            cmd_prod,
            file_prod,
            telemetry_cons,
            limiter_gr_bits,
            callback_frames,
            metering,
            file_source: None,
            file_playing: false,
            file_looping: true,
            file_decode_scratch: Vec::with_capacity(4096),
            file_resample_scratch: Vec::with_capacity(4096),
            last_status: status,
            software_fallback,
            software_gen: SignalGenerator::new(
                f64::from(sample_rate_hz),
                GeneratorConfig::default(),
            ),
            active_source,
            passthrough_enabled: false,
        })
    }

    pub fn sample_rate_hz(&self) -> u32 {
        self.sample_rate_hz
    }

    pub fn devices(&self) -> &AudioDeviceInventory {
        &self.devices
    }

    pub fn selected_input_name(&self) -> Option<&str> {
        self.selected_input_name.as_deref()
    }

    pub fn selected_output_name(&self) -> Option<&str> {
        self.selected_output_name.as_deref()
    }

    pub fn status_text(&self) -> &str {
        &self.last_status
    }

    pub fn callback_frames(&self) -> u64 {
        self.callback_frames.load(Ordering::Relaxed)
    }

    pub fn is_live_coreaudio(&self) -> bool {
        self._output_stream.is_some()
    }

    pub fn refresh_devices(&mut self) {
        if let Ok(inv) = enumerate_devices() {
            self.devices = inv;
            self.last_status = format!(
                "Devices refreshed ({} in / {} out)",
                self.devices.inputs.len(),
                self.devices.outputs.len()
            );
        }
    }

    pub fn switch_devices(
        &mut self,
        input_name: Option<String>,
        output_name: Option<String>,
    ) -> Result<(), EngineError> {
        let inv = enumerate_devices().map_err(|err| EngineError::Device(err.to_string()))?;
        let active_source = self.active_source;
        let rebuilt = Self::build_with_devices(inv, input_name, output_name, active_source)?;
        let prev_file = self.file_source.take();
        let prev_playing = self.file_playing;
        let prev_looping = self.file_looping;
        *self = rebuilt;
        self.file_source = prev_file;
        self.file_playing = prev_playing;
        self.file_looping = prev_looping;
        self.send_command(RtCommand::SetSourceKind(active_source));
        self.send_command(RtCommand::SetFilePlaying(prev_playing));
        self.send_command(RtCommand::SetPassthroughEnabled(false));
        Ok(())
    }

    pub fn send_command(&mut self, cmd: RtCommand) {
        match cmd {
            RtCommand::SetSourceKind(kind) => self.active_source = kind,
            RtCommand::SetPassthroughEnabled(enabled) => self.passthrough_enabled = enabled,
            RtCommand::SetFilePlaying(playing) => self.file_playing = playing,
            RtCommand::SetGeneratorConfig(cfg) => self.software_gen.set_config(cfg),
            _ => {}
        }
        if let Some(dsp) = &mut self.software_fallback {
            apply_dsp_only(dsp, cmd);
        }
        let _ = self.cmd_prod.push(cmd);
    }

    pub fn apply_eq_profile(&mut self, profile: &PreparedEqProfile, enabled: bool) {
        self.send_command(RtCommand::SetEqPreampDb(profile.effective_preamp_db()));
        self.send_command(RtCommand::SetEqBandCount(profile.band_count as u8));
        for (idx, &coeffs) in profile.coeffs.iter().enumerate().take(profile.band_count) {
            self.send_command(RtCommand::SetEqBand {
                index: idx as u8,
                coeffs,
            });
        }
        self.send_command(RtCommand::SetEqEnabled(enabled));
    }

    pub fn open_audio_file(&mut self, path: &Path) -> Result<FilePlaybackInfo, EngineError> {
        let mut source =
            LocalAudioFileSource::open(path).map_err(|err| EngineError::Source(err.to_string()))?;
        source.set_looping(self.file_looping);
        let info = source.info().clone();
        self.file_source = Some(source);
        self.file_playing = true;
        self.send_command(RtCommand::SetSourceKind(ActiveSourceKind::LocalFile));
        self.send_command(RtCommand::SetFilePlaying(true));
        self.last_status = format!("Loaded {}", info.display_name);
        Ok(info)
    }

    pub fn file_info(&self) -> Option<&FilePlaybackInfo> {
        self.file_source.as_ref().map(LocalAudioFileSource::info)
    }

    pub fn file_position_secs(&self) -> f64 {
        let Some(src) = &self.file_source else {
            return 0.0;
        };
        let sr = f64::from(src.info().sample_rate.max(1));
        (src.position_frames() as f64) / sr
    }

    pub fn set_file_playing(&mut self, playing: bool) {
        self.file_playing = playing;
        self.send_command(RtCommand::SetFilePlaying(playing));
    }

    pub fn is_file_playing(&self) -> bool {
        self.file_playing
    }

    pub fn set_file_looping(&mut self, looping: bool) {
        self.file_looping = looping;
        if let Some(src) = &mut self.file_source {
            src.set_looping(looping);
        }
    }

    pub fn is_file_looping(&self) -> bool {
        self.file_looping
    }

    pub fn seek_file_seconds(&mut self, target_sec: f64) -> Result<(), EngineError> {
        let Some(src) = &mut self.file_source else {
            return Ok(());
        };
        let sr = f64::from(src.info().sample_rate.max(1));
        let frame = (target_sec.max(0.0) * sr).round() as u64;
        src.seek_frame(frame)
            .map_err(|err| EngineError::Source(err.to_string()))
    }

    pub fn set_spectrum_tilt(&mut self, tilt: f32) {
        self.metering.set_tilt_db_per_oct(tilt);
    }

    pub fn spectrum_tilt(&self) -> f32 {
        self.metering.tilt_db_per_oct()
    }

    pub fn set_spectrum_weighting(&mut self, weighting: WeightingKind) {
        self.metering.set_weighting(weighting);
    }

    pub fn spectrum_weighting(&self) -> WeightingKind {
        self.metering.weighting()
    }

    pub fn clear_clips(&mut self) {
        self.metering.clear_clips();
    }

    pub fn reset_loudness(&mut self) {
        let _ = self.metering.reset_loudness();
    }

    pub fn pump_and_snapshot(&mut self) -> TelemetrySnapshot {
        self.pump_file_ring();
        if let Some(dsp) = &mut self.software_fallback {
            let mut block = [0.0_f32; 800 * 2];
            for pair in block.as_chunks_mut::<2>().0 {
                let (l, r) = self.software_gen.next_frame();
                let (ol, or) = dsp.process_frame(l, r);
                pair[0] = ol;
                pair[1] = or;
            }
            self.metering
                .set_limiter_gr_db(dsp.last_gain_reduction_db());
            self.metering.ingest_interleaved(&block);
        } else {
            let gr = f32::from_bits(self.limiter_gr_bits.load(Ordering::Relaxed));
            self.metering.set_limiter_gr_db(gr);
            let _ = self.metering.drain_ring(&mut self.telemetry_cons, 8192);
        }
        self.metering.snapshot()
    }

    fn pump_file_ring(&mut self) {
        if self.active_source != ActiveSourceKind::LocalFile || !self.file_playing {
            return;
        }
        let Some(src) = &mut self.file_source else {
            return;
        };
        let src_rate = src.info().sample_rate;
        let dst_rate = self.sample_rate_hz;
        let mut iterations = 0_usize;
        while self.file_prod.available_frames() >= 2048 && iterations < 4 {
            iterations += 1;
            let Ok(frames) = src.read_stereo_interleaved(1024, &mut self.file_decode_scratch)
            else {
                break;
            };
            if frames == 0 {
                self.file_playing = false;
                let _ = self.cmd_prod.push(RtCommand::SetFilePlaying(false));
                break;
            }
            resample_stereo_linear(
                &self.file_decode_scratch,
                src_rate,
                dst_rate,
                &mut self.file_resample_scratch,
            );
            let _ = self.file_prod.push_interleaved(&self.file_resample_scratch);
        }
    }
}

fn apply_dsp_only(dsp: &mut MonitorDsp, cmd: RtCommand) {
    match cmd {
        RtCommand::SetMode(mode) => dsp.set_mode(mode),
        RtCommand::SetBandMasks {
            solo_mask,
            mute_mask,
        } => dsp.set_band_masks(solo_mask, mute_mask),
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
        RtCommand::ResetDsp => dsp.reset_states(),
        _ => {}
    }
}
