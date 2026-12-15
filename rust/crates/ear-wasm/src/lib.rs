#![forbid(unsafe_code)]

pub mod adapters;

use ear_analysis::StreamingLoudnessAnalyzer;
use ear_stft::ChunkedStftProcessor;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct WasmStftStream {
    processor: Option<ChunkedStftProcessor>,
    bin_count: usize,
    frame_count: usize,
}

#[wasm_bindgen]
impl WasmStftStream {
    #[wasm_bindgen(constructor)]
    pub fn new(
        sample_rate: u32,
        window_size: usize,
        hop_size: usize,
        min_freq_hz: f64,
        max_freq_hz: f64,
        mel_bins: usize,
    ) -> Result<Self, JsValue> {
        let processor = adapters::build_stft_processor(
            sample_rate,
            window_size,
            hop_size,
            min_freq_hz,
            max_freq_hz,
            mel_bins,
        )
        .map_err(|msg| JsValue::from_str(&msg))?;
        let bin_count = processor.out_bins();
        Ok(Self {
            processor: Some(processor),
            bin_count,
            frame_count: 0,
        })
    }

    pub fn reserve_samples(&mut self, total_samples: usize) {
        if let Some(processor) = self.processor.as_mut() {
            processor.reserve_samples(total_samples);
        }
    }

    pub fn push_chunk(&mut self, samples: &[f32]) -> Result<usize, JsValue> {
        let Some(processor) = self.processor.as_mut() else {
            return Err(JsValue::from_str("STFT stream already finished"));
        };
        let emitted = processor
            .push_chunk(samples)
            .map_err(|err| JsValue::from_str(&err.to_string()))?;
        self.frame_count = processor.frames_emitted();
        Ok(emitted)
    }

    pub fn finish_values(&mut self) -> Result<Vec<f32>, JsValue> {
        let Some(processor) = self.processor.take() else {
            return Err(JsValue::from_str("STFT stream already finished"));
        };
        let output = processor
            .finish()
            .map_err(|err| JsValue::from_str(&err.to_string()))?;
        self.frame_count = output.frame_count;
        self.bin_count = output.bin_count;
        Ok(output.values)
    }

    pub fn frame_count(&self) -> usize {
        self.frame_count
    }

    pub fn bin_count(&self) -> usize {
        self.bin_count
    }
}

#[wasm_bindgen]
pub struct WasmLoudnessStream {
    analyzer: Option<StreamingLoudnessAnalyzer>,
    sample_rate: u32,
    channels: u16,
}

#[wasm_bindgen]
impl WasmLoudnessStream {
    #[wasm_bindgen(constructor)]
    pub fn new(sample_rate: u32, channels: u16, hop_sec: f64) -> Result<Self, JsValue> {
        let analyzer =
            adapters::build_loudness_analyzer(sample_rate, usize::from(channels), hop_sec)
                .map_err(|msg| JsValue::from_str(&msg))?;
        Ok(Self {
            analyzer: Some(analyzer),
            sample_rate,
            channels,
        })
    }

    pub fn push_interleaved(&mut self, interleaved: &[f32]) -> Result<(), JsValue> {
        let Some(analyzer) = self.analyzer.as_mut() else {
            return Err(JsValue::from_str("loudness stream already finished"));
        };
        adapters::push_interleaved_loudness(analyzer, interleaved, self.sample_rate, self.channels)
            .map_err(|msg| JsValue::from_str(&msg))
    }

    pub fn finish_json(&mut self) -> Result<String, JsValue> {
        let Some(analyzer) = self.analyzer.take() else {
            return Err(JsValue::from_str("loudness stream already finished"));
        };
        adapters::finish_loudness_json(analyzer).map_err(|msg| JsValue::from_str(&msg))
    }
}

#[wasm_bindgen]
pub fn compute_sequence_json(
    samples: &[f32],
    sample_rate: u32,
    hop_sec: f32,
) -> Result<String, JsValue> {
    adapters::run_sequence_json(samples, sample_rate, hop_sec)
        .map_err(|msg| JsValue::from_str(&msg))
}

#[wasm_bindgen]
pub fn compute_harmonic_json(samples: &[f32], sample_rate: u32) -> Result<String, JsValue> {
    adapters::run_harmonic_json(samples, sample_rate).map_err(|msg| JsValue::from_str(&msg))
}

#[wasm_bindgen]
pub fn compute_alignment_json(
    a_mono: &[f32],
    b_mono: &[f32],
    sample_rate: u32,
    max_lag_sec: f64,
    gain_match: bool,
) -> Result<String, JsValue> {
    adapters::run_alignment_json(a_mono, b_mono, sample_rate, max_lag_sec, gain_match)
        .map_err(|msg| JsValue::from_str(&msg))
}

#[wasm_bindgen]
pub fn export_wav_interleaved(
    interleaved: &[f32],
    sample_rate: u32,
    channels: u16,
    bit_depth: u16,
    attenuate_overload: bool,
) -> Result<Vec<u8>, JsValue> {
    adapters::run_export_wav_interleaved(
        interleaved,
        sample_rate,
        channels,
        bit_depth,
        attenuate_overload,
    )
    .map_err(|msg| JsValue::from_str(&msg))
}
