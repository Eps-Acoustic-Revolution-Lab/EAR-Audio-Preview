use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Instant;

use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig};
use ear_dsp::weighting::WeightingKind;
use rtrb::{Consumer, Producer, RingBuffer};

use crate::audio_devices::{
    enumerate_devices, find_input_device, find_output_device, select_input_config,
    select_output_config, AudioDeviceInventory,
};
use crate::audio_engine_rt::{
    apply_dsp_only, downmix_input_frame, f64_to_f32, i16_to_f32, i32_to_f32, latch_min_gr_db,
    push_converted_input, run_software_fallback_block, u16_to_f32, write_output_frame_f64,
    write_output_frame_i32, write_output_frame_u16, CachedDspState, InputResamplerState,
    RtTelemetryCounters,
};
pub use crate::audio_engine_rt::{EngineError, RtCommand, XrunStats};
use crate::file_worker::{reload_file_for_switch, FileDecodeWorker};
use crate::metering::{MeteringEngine, TelemetrySnapshot};
use crate::monitor_dsp::{MonitorDsp, PreparedEqProfile, MAX_EQ_BANDS};
use crate::signal_source::{
    create_stereo_ring, ActiveSourceKind, FilePlaybackInfo, GeneratorConfig, LocalAudioFileSource,
    SignalGenerator, StereoRingConsumer, StereoRingProducer,
};

const BASE_FILE_RING_FRAMES: usize = 32_768;
const BASE_INPUT_RING_FRAMES: usize = 16_384;
const BASE_TELEMETRY_RING_FRAMES: usize = 16_384;
const COMMAND_RING_CAPACITY: usize = 128;
const MAX_PENDING_COMMANDS: usize = 256;

struct RtProcessorState {
    dsp: MonitorDsp,
    generator: SignalGenerator,
    source_kind: ActiveSourceKind,
    passthrough_enabled: bool,
    file_playing: bool,
    file_eof_pending: bool,
    declick_gain: f32,
    declick_step: f32,
    audible_gain: f32,
    last_input_sample: (f32, f32),
    cmd_cons: Consumer<RtCommand>,
    file_cons: StereoRingConsumer,
    input_cons: StereoRingConsumer,
    telemetry_prod: StereoRingProducer,
    counters: RtTelemetryCounters,
}

impl RtProcessorState {
    fn drain_commands(&mut self) {
        while let Ok(cmd) = self.cmd_cons.pop() {
            self.apply_command(cmd);
        }
    }

    fn apply_command(&mut self, cmd: RtCommand) {
        match cmd {
            RtCommand::SetSourceKind(kind) => {
                if kind == ActiveSourceKind::LiveInput {
                    self.input_cons.clear();
                    self.last_input_sample = (0.0, 0.0);
                }
                self.source_kind = kind;
                self.declick_gain = 0.0;
            }
            RtCommand::SetGeneratorConfig(cfg) => self.generator.set_config(cfg),
            RtCommand::SetPassthroughEnabled(enabled) => self.passthrough_enabled = enabled,
            RtCommand::SetFilePlaying(playing) => {
                self.file_playing = playing;
                if playing {
                    self.file_eof_pending = false;
                    self.counters
                        .file_eof_drained
                        .store(false, Ordering::Release);
                }
            }
            RtCommand::SetFileEof(eof) => self.file_eof_pending = eof,
            RtCommand::FlushFileRing => {
                self.file_cons.clear();
                self.file_eof_pending = false;
                self.counters
                    .file_eof_drained
                    .store(false, Ordering::Release);
                self.declick_gain = 0.0;
            }
            RtCommand::ResetDsp => {
                self.dsp.reset_states();
                self.declick_gain = 0.0;
            }
            other => apply_dsp_only(&mut self.dsp, other),
        }
    }

    #[inline]
    fn next_processed_frame(&mut self) -> (f32, f32, f32) {
        let (in_l, in_r) = match self.source_kind {
            ActiveSourceKind::Generator => self.generator.next_frame(),
            ActiveSourceKind::LocalFile => {
                if self.file_playing {
                    if let Some((l, r)) = self.file_cons.pop_frame() {
                        self.counters
                            .file_played_frames
                            .fetch_add(1, Ordering::Relaxed);
                        (l, r)
                    } else if self.file_eof_pending {
                        self.file_playing = false;
                        self.file_eof_pending = false;
                        self.counters
                            .file_eof_drained
                            .store(true, Ordering::Release);
                        (0.0, 0.0)
                    } else {
                        self.counters
                            .file_underflows
                            .fetch_add(1, Ordering::Relaxed);
                        (0.0, 0.0)
                    }
                } else {
                    (0.0, 0.0)
                }
            }
            ActiveSourceKind::LiveInput => {
                if let Some((l, r)) = self.input_cons.pop_frame() {
                    self.last_input_sample = (l, r);
                    (l, r)
                } else {
                    self.counters
                        .input_underflows
                        .fetch_add(1, Ordering::Relaxed);
                    self.last_input_sample.0 *= 0.985;
                    self.last_input_sample.1 *= 0.985;
                    self.last_input_sample
                }
            }
        };

        self.declick_gain = (self.declick_gain + self.declick_step).min(1.0);
        let (out_l, out_r) = self
            .dsp
            .process_frame(in_l * self.declick_gain, in_r * self.declick_gain);
        if !self.telemetry_prod.push_frame(out_l, out_r) {
            self.counters
                .telemetry_drops
                .fetch_add(1, Ordering::Relaxed);
        }

        let target_audible = match self.source_kind {
            ActiveSourceKind::LiveInput => {
                if self.passthrough_enabled {
                    1.0_f32
                } else {
                    0.0_f32
                }
            }
            ActiveSourceKind::LocalFile => {
                if self.file_playing {
                    1.0_f32
                } else {
                    0.0_f32
                }
            }
            ActiveSourceKind::Generator => 1.0_f32,
        };
        if self.audible_gain < target_audible {
            self.audible_gain = (self.audible_gain + self.declick_step).min(target_audible);
        } else if self.audible_gain > target_audible {
            self.audible_gain = (self.audible_gain - self.declick_step).max(target_audible);
        }
        (out_l, out_r, self.audible_gain)
    }

    fn process_output_f32(&mut self, output: &mut [f32], channels: usize) {
        self.drain_commands();
        let ch = channels.max(1);
        let mut worst_gr = 0.0_f32;
        let mut frames = 0_u64;
        for frame in output.chunks_exact_mut(ch) {
            let (l, r, audible_gain) = self.next_processed_frame();
            worst_gr = worst_gr.min(self.dsp.last_gain_reduction_db());
            write_output_frame_f32(frame, l, r, audible_gain);
            frames += 1;
        }
        latch_min_gr_db(&self.counters.limiter_gr_bits, worst_gr);
        self.counters
            .callback_frames
            .fetch_add(frames, Ordering::Relaxed);
    }

    fn process_output_i16(&mut self, output: &mut [i16], channels: usize) {
        self.drain_commands();
        let ch = channels.max(1);
        let mut worst_gr = 0.0_f32;
        let mut frames = 0_u64;
        for frame in output.chunks_exact_mut(ch) {
            let (l, r, audible_gain) = self.next_processed_frame();
            worst_gr = worst_gr.min(self.dsp.last_gain_reduction_db());
            let ol = if l.is_finite() { l * audible_gain } else { 0.0 };
            let or = if r.is_finite() { r * audible_gain } else { 0.0 };
            if frame.len() == 1 {
                let mono = 0.5 * (ol + or);
                frame[0] = (mono.clamp(-1.0, 1.0) * 32_767.0).round() as i16;
            } else {
                frame[0] = (ol.clamp(-1.0, 1.0) * 32_767.0).round() as i16;
                frame[1] = (or.clamp(-1.0, 1.0) * 32_767.0).round() as i16;
                for extra in frame.iter_mut().skip(2) {
                    *extra = 0;
                }
            }
            frames += 1;
        }
        latch_min_gr_db(&self.counters.limiter_gr_bits, worst_gr);
        self.counters
            .callback_frames
            .fetch_add(frames, Ordering::Relaxed);
    }

    fn process_output_generic<T>(
        &mut self,
        output: &mut [T],
        channels: usize,
        write_fn: fn(&mut [T], f32, f32, f32),
    ) {
        self.drain_commands();
        let ch = channels.max(1);
        let mut worst_gr = 0.0_f32;
        let mut frames = 0_u64;
        for frame in output.chunks_exact_mut(ch) {
            let (l, r, audible_gain) = self.next_processed_frame();
            worst_gr = worst_gr.min(self.dsp.last_gain_reduction_db());
            write_fn(frame, l, r, audible_gain);
            frames += 1;
        }
        latch_min_gr_db(&self.counters.limiter_gr_bits, worst_gr);
        self.counters
            .callback_frames
            .fetch_add(frames, Ordering::Relaxed);
    }
}

#[inline]
fn write_output_frame_f32(frame: &mut [f32], l: f32, r: f32, audible_gain: f32) {
    let ol = if l.is_finite() { l * audible_gain } else { 0.0 };
    let or = if r.is_finite() { r * audible_gain } else { 0.0 };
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
    let out_errors = Arc::clone(&state.counters.output_stream_errors);
    let err_fn = move |_err: cpal::StreamError| {
        out_errors.fetch_add(1, Ordering::Relaxed);
    };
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
        SampleFormat::I32 => device.build_output_stream(
            &config,
            move |data: &mut [i32], _| {
                state.process_output_generic(data, channels, write_output_frame_i32);
            },
            err_fn,
            None,
        ),
        SampleFormat::U16 => device.build_output_stream(
            &config,
            move |data: &mut [u16], _| {
                state.process_output_generic(data, channels, write_output_frame_u16);
            },
            err_fn,
            None,
        ),
        SampleFormat::F64 => device.build_output_stream(
            &config,
            move |data: &mut [f64], _| {
                state.process_output_generic(data, channels, write_output_frame_f64);
            },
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
    target_rate: u32,
    mut producer: StereoRingProducer,
    overflows: Arc<AtomicU64>,
    input_errors: Arc<AtomicU64>,
) -> Result<Stream, EngineError> {
    let channels = usize::from(supported.channels()).max(1);
    let sample_format = supported.sample_format();
    let input_rate = supported.sample_rate().0;
    let config: StreamConfig = supported.into();
    let mut resampler = InputResamplerState::new(input_rate, target_rate);
    let err_fn = move |_err: cpal::StreamError| {
        input_errors.fetch_add(1, Ordering::Relaxed);
    };
    let stream = match sample_format {
        SampleFormat::F32 => device.build_input_stream(
            &config,
            move |data: &[f32], _| {
                for frame in data.chunks_exact(channels) {
                    let (l, r) = downmix_input_frame(frame, 0);
                    let sl = if l.is_finite() { l } else { 0.0 };
                    let sr = if r.is_finite() { r } else { 0.0 };
                    resampler.push_frame(sl, sr, &mut producer, &overflows);
                }
            },
            err_fn,
            None,
        ),
        SampleFormat::I16 => device.build_input_stream(
            &config,
            move |data: &[i16], _| {
                push_converted_input(
                    data,
                    channels,
                    i16_to_f32,
                    &mut resampler,
                    &mut producer,
                    &overflows,
                );
            },
            err_fn,
            None,
        ),
        SampleFormat::I32 => device.build_input_stream(
            &config,
            move |data: &[i32], _| {
                push_converted_input(
                    data,
                    channels,
                    i32_to_f32,
                    &mut resampler,
                    &mut producer,
                    &overflows,
                );
            },
            err_fn,
            None,
        ),
        SampleFormat::U16 => device.build_input_stream(
            &config,
            move |data: &[u16], _| {
                push_converted_input(
                    data,
                    channels,
                    u16_to_f32,
                    &mut resampler,
                    &mut producer,
                    &overflows,
                );
            },
            err_fn,
            None,
        ),
        SampleFormat::F64 => device.build_input_stream(
            &config,
            move |data: &[f64], _| {
                push_converted_input(
                    data,
                    channels,
                    f64_to_f32,
                    &mut resampler,
                    &mut producer,
                    &overflows,
                );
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
    pending_cmds: VecDeque<RtCommand>,
    cmd_drops: u64,
    telemetry_cons: StereoRingConsumer,
    counters: RtTelemetryCounters,
    pub(crate) metering: MeteringEngine,
    file_worker: FileDecodeWorker,
    _aux_join_slot: Option<JoinHandle<()>>,
    file_info: Option<FilePlaybackInfo>,
    file_playing: bool,
    file_looping: bool,
    file_seek_base_frames: u64,
    last_status: String,
    software_fallback: Option<MonitorDsp>,
    fallback_file_cons: Option<StereoRingConsumer>,
    fallback_scratch: Vec<f32>,
    last_fallback_at: Instant,
    software_gen: SignalGenerator,
    active_source: ActiveSourceKind,
    passthrough_enabled: bool,
    dsp_cache: CachedDspState,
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
        let mut sample_rate_hz = 48_000_u32;
        let out_probe = match find_output_device(selected_output_name.as_deref()) {
            Ok(out_dev) => match select_output_config(&out_dev, 48_000) {
                Ok(out_cfg) => {
                    sample_rate_hz = out_cfg.sample_rate().0;
                    Ok((out_dev, out_cfg))
                }
                Err(err) => Err(format!("output config unavailable: {err}")),
            },
            Err(err) => Err(format!("no output device: {err}")),
        };

        let rate_scale = (sample_rate_hz as usize).div_ceil(48_000).max(1);
        let file_cap = BASE_FILE_RING_FRAMES * rate_scale;
        let input_cap = BASE_INPUT_RING_FRAMES * rate_scale;
        let telemetry_cap = BASE_TELEMETRY_RING_FRAMES * rate_scale;

        let (cmd_prod, cmd_cons) = RingBuffer::<RtCommand>::new(COMMAND_RING_CAPACITY);
        let (file_prod, file_cons) = create_stereo_ring(file_cap);
        let (input_prod, input_cons) = create_stereo_ring(input_cap);
        let (telemetry_prod, telemetry_cons) = create_stereo_ring(telemetry_cap);
        let counters = RtTelemetryCounters::default();

        let mut output_stream = None;
        let mut status = "CoreAudio active".to_string();
        let mut software_fallback = None;
        let mut fallback_file_cons = None;
        let mut file_worker_prod = file_prod;

        match out_probe {
            Ok((out_dev, out_cfg)) => {
                let declick_step = 1.0_f32 / (0.004 * (sample_rate_hz as f32)).max(1.0);
                let rt_state = RtProcessorState {
                    dsp: MonitorDsp::new(f64::from(sample_rate_hz)),
                    generator: SignalGenerator::new(
                        f64::from(sample_rate_hz),
                        GeneratorConfig::default(),
                    ),
                    source_kind: active_source,
                    passthrough_enabled: false,
                    file_playing: false,
                    file_eof_pending: false,
                    declick_gain: 1.0,
                    declick_step,
                    audible_gain: 1.0,
                    last_input_sample: (0.0, 0.0),
                    cmd_cons,
                    file_cons,
                    input_cons,
                    telemetry_prod,
                    counters: counters.clone_shared(),
                };
                match build_output_stream(&out_dev, out_cfg, rt_state) {
                    Ok(stream) => output_stream = Some(stream),
                    Err(err) => {
                        status = format!("Software clock ({err})");
                        let (fb_prod, fb_cons) = create_stereo_ring(file_cap);
                        file_worker_prod = fb_prod;
                        fallback_file_cons = Some(fb_cons);
                    }
                }
            }
            Err(reason) => {
                status = format!("Software clock ({reason})");
                fallback_file_cons = Some(file_cons);
            }
        }

        if output_stream.is_none() {
            software_fallback = Some(MonitorDsp::new(f64::from(sample_rate_hz)));
        }

        let input_stream = if output_stream.is_some() {
            match find_input_device(selected_input_name.as_deref()) {
                Ok(dev) => match select_input_config(&dev, sample_rate_hz) {
                    Ok(cfg) => {
                        let input_rate = cfg.sample_rate().0;
                        match build_input_stream(
                            &dev,
                            cfg,
                            sample_rate_hz,
                            input_prod,
                            Arc::clone(&counters.input_overflows),
                            Arc::clone(&counters.input_stream_errors),
                        ) {
                            Ok(stream) => {
                                if input_rate != sample_rate_hz {
                                    status = format!(
                                        "CoreAudio active (in {input_rate} Hz -> {sample_rate_hz} Hz resampled)"
                                    );
                                }
                                Some(stream)
                            }
                            Err(err) => {
                                status = format!("{status} · Input unavailable ({err})");
                                None
                            }
                        }
                    }
                    Err(err) => {
                        status = format!("{status} · Input config error ({err})");
                        None
                    }
                },
                Err(err) => {
                    status = format!("{status} · No input device ({err})");
                    None
                }
            }
        } else {
            None
        };

        let metering = MeteringEngine::new(sample_rate_hz)
            .map_err(|err| EngineError::Metering(err.to_string()))?;
        let file_worker = FileDecodeWorker::spawn(file_worker_prod, sample_rate_hz);

        Ok(Self {
            sample_rate_hz,
            devices,
            selected_input_name,
            selected_output_name,
            _output_stream: output_stream,
            _input_stream: input_stream,
            cmd_prod,
            pending_cmds: VecDeque::with_capacity(32),
            cmd_drops: 0,
            telemetry_cons,
            counters,
            metering,
            file_worker,
            _aux_join_slot: None,
            file_info: None,
            file_playing: false,
            file_looping: true,
            file_seek_base_frames: 0,
            last_status: status,
            software_fallback,
            fallback_file_cons,
            fallback_scratch: Vec::with_capacity(8192),
            last_fallback_at: Instant::now(),
            software_gen: SignalGenerator::new(
                f64::from(sample_rate_hz),
                GeneratorConfig::default(),
            ),
            active_source,
            passthrough_enabled: false,
            dsp_cache: CachedDspState::default(),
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
        self.counters.callback_frames.load(Ordering::Relaxed)
    }

    pub fn xrun_stats(&self) -> XrunStats {
        self.counters.xrun_stats(self.cmd_drops)
    }

    pub fn is_live_coreaudio(&self) -> bool {
        self._output_stream.is_some()
    }

    pub fn active_source(&self) -> ActiveSourceKind {
        self.active_source
    }

    pub fn refresh_devices(&mut self) {
        match enumerate_devices() {
            Ok(inv) => {
                let in_missing = self
                    .selected_input_name
                    .as_deref()
                    .is_some_and(|n| !inv.inputs.iter().any(|d| d.name == n));
                let out_missing = self
                    .selected_output_name
                    .as_deref()
                    .is_some_and(|n| !inv.outputs.iter().any(|d| d.name == n));
                self.devices = inv;
                if in_missing || out_missing {
                    self.last_status = format!(
                        "Device unplugged (in_missing={in_missing}, out_missing={out_missing})"
                    );
                } else {
                    self.last_status = format!(
                        "Devices refreshed ({} in / {} out)",
                        self.devices.inputs.len(),
                        self.devices.outputs.len()
                    );
                }
            }
            Err(err) => {
                self.last_status = format!("Device refresh failed: {err}");
            }
        }
    }

    pub fn switch_devices(
        &mut self,
        input_name: Option<String>,
        output_name: Option<String>,
    ) -> Result<(), EngineError> {
        let inv = enumerate_devices().map_err(|err| EngineError::Device(err.to_string()))?;
        let active_source = self.active_source;
        let prev_file_info = self.file_info.clone();
        let prev_pos = self.audible_file_frames();
        let prev_playing = self.file_playing;
        let prev_looping = self.file_looping;
        let prev_dsp = self.dsp_cache.clone();

        self._input_stream = None;
        self._output_stream = None;

        let rebuilt = Self::build_with_devices(inv, input_name, output_name, active_source)?;
        *self = rebuilt;
        self.file_looping = prev_looping;
        self.file_worker.set_looping(prev_looping);
        self.reapply_dsp_state(&prev_dsp);

        if let Some(info) = prev_file_info {
            if let Some(source) = reload_file_for_switch(&info, prev_pos, prev_looping) {
                self.file_seek_base_frames = prev_pos;
                self.file_worker.load_source(source, self.sample_rate_hz);
                self.file_worker.set_playing(prev_playing);
                self.file_info = Some(info);
                self.file_playing = prev_playing;
            }
        }
        self.send_command(RtCommand::SetSourceKind(active_source));
        self.send_command(RtCommand::SetFilePlaying(self.file_playing));
        self.send_command(RtCommand::SetPassthroughEnabled(false));
        Ok(())
    }

    fn reapply_dsp_state(&mut self, state: &CachedDspState) {
        for cmd in state.replay_commands() {
            self.send_command(cmd);
        }
    }

    fn flush_pending_commands(&mut self) {
        while let Some(front) = self.pending_cmds.front().copied() {
            if self.cmd_prod.push(front).is_ok() {
                self.pending_cmds.pop_front();
            } else {
                break;
            }
        }
    }

    pub fn send_command(&mut self, cmd: RtCommand) {
        self.dsp_cache.apply_command(cmd);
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
        self.flush_pending_commands();
        if self.pending_cmds.is_empty() && self.cmd_prod.push(cmd).is_ok() {
            return;
        }
        if self.pending_cmds.len() >= MAX_PENDING_COMMANDS {
            self.pending_cmds.pop_front();
            self.cmd_drops = self.cmd_drops.saturating_add(1);
        }
        self.pending_cmds.push_back(cmd);
    }

    pub fn apply_eq_profile(&mut self, profile: &PreparedEqProfile, enabled: bool) {
        self.send_command(RtCommand::ApplyEqProfile {
            preamp_db: profile.effective_preamp_db(),
            band_count: profile.band_count.min(MAX_EQ_BANDS) as u8,
            coeffs: profile.coeffs,
            enabled,
        });
    }

    pub fn open_audio_file(&mut self, path: &Path) -> Result<FilePlaybackInfo, EngineError> {
        let mut source =
            LocalAudioFileSource::open(path).map_err(|err| EngineError::Source(err.to_string()))?;
        source.set_looping(self.file_looping);
        let info = source.info().clone();
        self.send_command(RtCommand::FlushFileRing);
        self.send_command(RtCommand::ResetDsp);
        if let Some(cons) = self.fallback_file_cons.as_mut() {
            cons.clear();
        }
        let _ = self.metering.reset_loudness();
        self.counters.file_played_frames.store(0, Ordering::Release);
        self.counters
            .file_eof_drained
            .store(false, Ordering::Release);
        self.file_seek_base_frames = 0;
        self.file_worker.load_source(source, self.sample_rate_hz);
        self.file_worker.set_dst_rate(self.sample_rate_hz);
        self.file_info = Some(info.clone());
        self.file_playing = true;
        self.send_command(RtCommand::SetSourceKind(ActiveSourceKind::LocalFile));
        self.send_command(RtCommand::SetFilePlaying(true));
        self.last_status = format!("Loaded {}", info.display_name);
        Ok(info)
    }

    pub fn file_info(&self) -> Option<&FilePlaybackInfo> {
        self.file_info.as_ref()
    }

    fn audible_file_frames(&self) -> u64 {
        let Some(info) = &self.file_info else {
            return 0;
        };
        let played_out = self.counters.file_played_frames.load(Ordering::Relaxed);
        let src_rate = f64::from(info.sample_rate.max(1));
        let dst_rate = f64::from(self.sample_rate_hz.max(1));
        let played_src = ((played_out as f64) * (src_rate / dst_rate)).round() as u64;
        let raw_pos = self.file_seek_base_frames.saturating_add(played_src);
        let decoder_pos = self.file_worker.decoder_position_frames();
        if let Some(total) = info.total_frames {
            if total > 0 && self.file_looping {
                raw_pos % total
            } else {
                raw_pos.min(total)
            }
        } else {
            raw_pos.min(decoder_pos)
        }
    }

    pub fn file_position_secs(&self) -> f64 {
        let Some(info) = &self.file_info else {
            return 0.0;
        };
        let sr = f64::from(info.sample_rate.max(1));
        let audible_frames = self.audible_file_frames();
        (audible_frames as f64) / sr
    }

    pub fn set_file_playing(&mut self, playing: bool) {
        if self.file_info.is_none() {
            self.file_playing = false;
            return;
        }
        self.file_playing = playing;
        if playing && self.counters.file_eof_drained.swap(false, Ordering::AcqRel) {
            self.file_seek_base_frames = 0;
            self.counters.file_played_frames.store(0, Ordering::Release);
            self.file_worker.clear_eof();
        }
        self.file_worker.set_playing(playing);
        self.send_command(RtCommand::SetFilePlaying(playing));
    }

    pub fn is_file_playing(&self) -> bool {
        self.file_playing
    }

    pub fn set_file_looping(&mut self, looping: bool) {
        self.file_looping = looping;
        self.file_worker.set_looping(looping);
    }

    pub fn is_file_looping(&self) -> bool {
        self.file_looping
    }

    pub fn seek_file_seconds(&mut self, target_sec: f64) -> Result<(), EngineError> {
        let Some(info) = &self.file_info else {
            return Ok(());
        };
        let sr = f64::from(info.sample_rate.max(1));
        let raw_frame = if target_sec.is_finite() {
            (target_sec.max(0.0) * sr).round() as u64
        } else {
            0
        };
        let clamped_frame = match info.total_frames {
            Some(total) => raw_frame.min(total),
            None => raw_frame,
        };
        self.send_command(RtCommand::FlushFileRing);
        self.send_command(RtCommand::ResetDsp);
        if let Some(cons) = self.fallback_file_cons.as_mut() {
            cons.clear();
        }
        let _ = self.metering.reset_loudness();
        self.file_seek_base_frames = clamped_frame;
        self.counters.file_played_frames.store(0, Ordering::Release);
        self.counters
            .file_eof_drained
            .store(false, Ordering::Release);
        self.file_worker.seek_frame(clamped_frame);
        Ok(())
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

    fn sync_worker_signals(&mut self) {
        if let Some(err) = self.file_worker.take_error() {
            self.last_status = err;
            self.file_playing = false;
            self.send_command(RtCommand::SetFilePlaying(false));
        }
        if self.file_worker.is_eof_reached() && self.file_playing {
            self.send_command(RtCommand::SetFileEof(true));
        }
        if self.counters.file_eof_drained.load(Ordering::Acquire) {
            self.file_playing = false;
        }
    }

    pub fn pump_and_snapshot(&mut self) -> TelemetrySnapshot {
        let mut snap = self.metering.snapshot();
        self.pump_and_snapshot_into(&mut snap);
        snap
    }

    pub fn pump_and_snapshot_into(&mut self, dst: &mut TelemetrySnapshot) {
        self.flush_pending_commands();
        self.sync_worker_signals();

        if let Some(dsp) = &mut self.software_fallback {
            let now = Instant::now();
            let dt = now
                .saturating_duration_since(self.last_fallback_at)
                .as_secs_f64()
                .clamp(0.002, 0.1);
            self.last_fallback_at = now;
            let frames = ((dt * f64::from(self.sample_rate_hz)).round() as usize).clamp(64, 8192);
            self.fallback_scratch.resize(frames * 2, 0.0);
            let worst_gr = run_software_fallback_block(
                dsp,
                self.active_source,
                &mut self.software_gen,
                &mut self.file_playing,
                self.file_worker.is_eof_reached(),
                &mut self.fallback_file_cons,
                &self.counters,
                &mut self.fallback_scratch,
            );
            self.metering.set_limiter_gr_db(worst_gr);
            self.metering.ingest_interleaved(&self.fallback_scratch);
        } else {
            let gr_bits = self
                .counters
                .limiter_gr_bits
                .swap(0.0_f32.to_bits(), Ordering::AcqRel);
            self.metering.set_limiter_gr_db(f32::from_bits(gr_bits));
            let drain_cap = ((self.sample_rate_hz as usize) / 4).max(8_192);
            let _ = self
                .metering
                .drain_ring(&mut self.telemetry_cons, drain_cap);
        }
        self.metering.snapshot_into(dst);
    }
}
