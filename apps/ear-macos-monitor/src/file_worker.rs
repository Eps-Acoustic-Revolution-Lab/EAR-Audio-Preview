use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use crate::signal_source::{
    FilePlaybackInfo, LocalAudioFileSource, StereoRingProducer, StreamingResampler,
};

pub enum FileWorkerMsg {
    Load {
        source: Box<LocalAudioFileSource>,
        dst_rate: u32,
    },
    SetPlaying(bool),
    SetLooping(bool),
    SeekFrame(u64),
    SetDstRate(u32),
    Stop,
}

pub struct FileWorkerShared {
    pub eof_reached: AtomicBool,
    pub decode_error: Mutex<Option<String>>,
    pub decoder_pos_frames: AtomicU64,
    pub buffered_src_frames: AtomicU64,
}

impl Default for FileWorkerShared {
    fn default() -> Self {
        Self {
            eof_reached: AtomicBool::new(false),
            decode_error: Mutex::new(None),
            decoder_pos_frames: AtomicU64::new(0),
            buffered_src_frames: AtomicU64::new(0),
        }
    }
}

pub struct FileDecodeWorker {
    tx: Sender<FileWorkerMsg>,
    shared: Arc<FileWorkerShared>,
    handle: Option<JoinHandle<()>>,
}

impl FileDecodeWorker {
    pub fn spawn(file_prod: StereoRingProducer, dst_rate: u32) -> Self {
        let (tx, rx) = mpsc::channel();
        let shared = Arc::new(FileWorkerShared::default());
        let shared_bg = Arc::clone(&shared);
        let handle = thread::Builder::new()
            .name("ear-file-decode".to_string())
            .spawn(move || run_worker_loop(rx, file_prod, dst_rate, shared_bg))
            .ok();
        Self { tx, shared, handle }
    }

    pub fn load_source(&self, source: LocalAudioFileSource, dst_rate: u32) {
        self.shared.eof_reached.store(false, Ordering::Release);
        self.shared.decoder_pos_frames.store(0, Ordering::Release);
        if let Ok(mut guard) = self.shared.decode_error.lock() {
            *guard = None;
        }
        let _ = self.tx.send(FileWorkerMsg::Load {
            source: Box::new(source),
            dst_rate,
        });
    }

    pub fn set_playing(&self, playing: bool) {
        let _ = self.tx.send(FileWorkerMsg::SetPlaying(playing));
    }

    pub fn set_looping(&self, looping: bool) {
        let _ = self.tx.send(FileWorkerMsg::SetLooping(looping));
    }

    pub fn seek_frame(&self, frame: u64) {
        self.shared.eof_reached.store(false, Ordering::Release);
        self.shared
            .decoder_pos_frames
            .store(frame, Ordering::Release);
        let _ = self.tx.send(FileWorkerMsg::SeekFrame(frame));
    }

    pub fn set_dst_rate(&self, dst_rate: u32) {
        let _ = self.tx.send(FileWorkerMsg::SetDstRate(dst_rate));
    }

    pub fn take_error(&self) -> Option<String> {
        self.shared
            .decode_error
            .lock()
            .ok()
            .and_then(|mut guard| guard.take())
    }

    pub fn is_eof_reached(&self) -> bool {
        self.shared.eof_reached.load(Ordering::Acquire)
    }

    pub fn decoder_position_frames(&self) -> u64 {
        self.shared.decoder_pos_frames.load(Ordering::Acquire)
    }

    pub fn clear_eof(&self) {
        self.shared.eof_reached.store(false, Ordering::Release);
    }
}

impl Drop for FileDecodeWorker {
    fn drop(&mut self) {
        let _ = self.tx.send(FileWorkerMsg::Stop);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

struct WorkerState {
    source: Option<LocalAudioFileSource>,
    playing: bool,
    looping: bool,
    dst_rate: u32,
    resampler: StreamingResampler,
    decode_scratch: Vec<f32>,
    resample_scratch: Vec<f32>,
    overflow_buf: Vec<f32>,
    overflow_offset: usize,
    eof_sent: bool,
}

impl WorkerState {
    fn new(dst_rate: u32) -> Self {
        Self {
            source: None,
            playing: false,
            looping: true,
            dst_rate: dst_rate.max(1),
            resampler: StreamingResampler::new(dst_rate, dst_rate),
            decode_scratch: Vec::with_capacity(4096),
            resample_scratch: Vec::with_capacity(8192),
            overflow_buf: Vec::with_capacity(8192),
            overflow_offset: 0,
            eof_sent: false,
        }
    }

    fn clear_buffers(&mut self) {
        self.resampler.reset();
        self.overflow_buf.clear();
        self.overflow_offset = 0;
        self.eof_sent = false;
    }

    fn drain_overflow(&mut self, prod: &mut StereoRingProducer) -> bool {
        if self.overflow_offset >= self.overflow_buf.len() {
            self.overflow_buf.clear();
            self.overflow_offset = 0;
            return true;
        }
        let rem = &self.overflow_buf[self.overflow_offset..];
        let pushed = prod.push_interleaved(rem);
        self.overflow_offset += pushed * 2;
        if self.overflow_offset >= self.overflow_buf.len() {
            self.overflow_buf.clear();
            self.overflow_offset = 0;
            true
        } else {
            false
        }
    }

    fn pump_once(&mut self, prod: &mut StereoRingProducer, shared: &FileWorkerShared) -> bool {
        if !self.playing || self.eof_sent {
            return false;
        }
        if !self.drain_overflow(prod) {
            return false;
        }
        let avail_dst = prod.available_frames();
        if avail_dst < 256 {
            return false;
        }
        let Some(src) = self.source.as_mut() else {
            return false;
        };
        let src_rate = src.info().sample_rate.max(1);
        self.resampler.configure(src_rate, self.dst_rate);
        let max_src = (((avail_dst as f64) * (f64::from(src_rate) / f64::from(self.dst_rate)))
            .floor() as usize)
            .clamp(128, 1024);

        match src.read_stereo_interleaved(max_src, &mut self.decode_scratch) {
            Ok(0) => {
                self.resample_scratch.clear();
                self.resampler.flush(&mut self.resample_scratch);
                let pushed = prod.push_interleaved(&self.resample_scratch);
                let consumed = pushed * 2;
                if consumed < self.resample_scratch.len() {
                    self.overflow_buf.clear();
                    self.overflow_buf
                        .extend_from_slice(&self.resample_scratch[consumed..]);
                    self.overflow_offset = 0;
                    return true;
                }
                self.eof_sent = true;
                shared.eof_reached.store(true, Ordering::Release);
                false
            }
            Ok(_) => {
                shared
                    .decoder_pos_frames
                    .store(src.position_frames(), Ordering::Release);
                self.resampler
                    .process_interleaved(&self.decode_scratch, &mut self.resample_scratch);
                let pushed = prod.push_interleaved(&self.resample_scratch);
                let consumed = pushed * 2;
                if consumed < self.resample_scratch.len() {
                    self.overflow_buf.clear();
                    self.overflow_buf
                        .extend_from_slice(&self.resample_scratch[consumed..]);
                    self.overflow_offset = 0;
                    return false;
                }
                true
            }
            Err(err) => {
                self.playing = false;
                if let Ok(mut guard) = shared.decode_error.lock() {
                    *guard = Some(format!("File decode error: {err}"));
                }
                false
            }
        }
    }
}

fn run_worker_loop(
    rx: Receiver<FileWorkerMsg>,
    mut file_prod: StereoRingProducer,
    dst_rate: u32,
    shared: Arc<FileWorkerShared>,
) {
    let mut state = WorkerState::new(dst_rate);
    loop {
        let timeout = if state.playing && !state.eof_sent {
            Duration::from_millis(2)
        } else {
            Duration::from_millis(25)
        };
        match rx.recv_timeout(timeout) {
            Ok(msg) => {
                if !handle_msg(msg, &mut state, &shared) {
                    return;
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        while let Ok(msg) = rx.try_recv() {
            if !handle_msg(msg, &mut state, &shared) {
                return;
            }
        }
        for _ in 0..8 {
            if !state.pump_once(&mut file_prod, &shared) {
                break;
            }
        }
    }
}

fn handle_msg(msg: FileWorkerMsg, state: &mut WorkerState, shared: &FileWorkerShared) -> bool {
    match msg {
        FileWorkerMsg::Load {
            mut source,
            dst_rate,
        } => {
            source.set_looping(state.looping);
            state.dst_rate = dst_rate.max(1);
            state
                .resampler
                .configure(source.info().sample_rate.max(1), state.dst_rate);
            state.clear_buffers();
            state.source = Some(*source);
            state.playing = true;
            shared.eof_reached.store(false, Ordering::Release);
            true
        }
        FileWorkerMsg::SetPlaying(playing) => {
            state.playing = playing;
            if playing && state.eof_sent {
                if let Some(src) = state.source.as_mut() {
                    let _ = src.seek_frame(0);
                    shared.decoder_pos_frames.store(0, Ordering::Release);
                }
                state.clear_buffers();
                shared.eof_reached.store(false, Ordering::Release);
            }
            true
        }
        FileWorkerMsg::SetLooping(looping) => {
            state.looping = looping;
            if let Some(src) = state.source.as_mut() {
                src.set_looping(looping);
            }
            true
        }
        FileWorkerMsg::SeekFrame(frame) => {
            state.clear_buffers();
            if let Some(src) = state.source.as_mut() {
                if let Err(err) = src.seek_frame(frame) {
                    if let Ok(mut guard) = shared.decode_error.lock() {
                        *guard = Some(format!("Seek failed: {err}"));
                    }
                } else {
                    shared
                        .decoder_pos_frames
                        .store(src.position_frames(), Ordering::Release);
                }
            }
            shared.eof_reached.store(false, Ordering::Release);
            true
        }
        FileWorkerMsg::SetDstRate(dst_rate) => {
            state.dst_rate = dst_rate.max(1);
            if let Some(src) = state.source.as_ref() {
                state
                    .resampler
                    .configure(src.info().sample_rate.max(1), state.dst_rate);
            }
            true
        }
        FileWorkerMsg::Stop => false,
    }
}

pub fn reload_file_for_switch(
    info: &FilePlaybackInfo,
    position_frames: u64,
    looping: bool,
) -> Option<LocalAudioFileSource> {
    let path: &PathBuf = &info.path;
    let mut source = LocalAudioFileSource::open(path).ok()?;
    source.set_looping(looping);
    let _ = source.seek_frame(position_frames);
    Some(source)
}
