use std::f64::consts::{FRAC_1_SQRT_2, PI};

use crate::error::{AnalysisError, AnalysisResult};

#[derive(Debug, Clone, Copy)]
struct BiquadSection {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl BiquadSection {
    fn highpass_butterworth(sample_rate: f64, cutoff_hz: f64) -> Self {
        let f0 = cutoff_hz.clamp(1.0, sample_rate * 0.45);
        let w0 = 2.0 * PI * f0 / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * FRAC_1_SQRT_2);
        let b0 = (1.0 + cos_w0) * 0.5;
        let b1 = -(1.0 + cos_w0);
        let b2 = (1.0 + cos_w0) * 0.5;
        let a0 = 1.0 + alpha;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha;
        Self::normalized(b0, b1, b2, a0, a1, a2)
    }

    fn low_shelf(sample_rate: f64, freq_hz: f64, gain_db: f64, slope: f64) -> Self {
        let f0 = freq_hz.clamp(1.0, sample_rate * 0.45);
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 * 0.5 * ((a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0).max(1e-6).sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let b0 = a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha);
        let b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0);
        let b2 = a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha);
        let a0 = (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        let a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0);
        let a2 = (a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha;
        Self::normalized(b0, b1, b2, a0, a1, a2)
    }

    fn high_shelf(sample_rate: f64, freq_hz: f64, gain_db: f64, slope: f64) -> Self {
        let f0 = freq_hz.clamp(1.0, sample_rate * 0.45);
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 * 0.5 * ((a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0).max(1e-6).sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let b0 = a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha);
        let b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0);
        let b2 = a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha);
        let a0 = (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        let a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos_w0);
        let a2 = (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha;
        Self::normalized(b0, b1, b2, a0, a1, a2)
    }

    fn peaking_eq(sample_rate: f64, freq_hz: f64, gain_db: f64, q: f64) -> Self {
        let f0 = freq_hz.clamp(1.0, sample_rate * 0.45);
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * q.max(0.1));
        let b0 = 1.0 + alpha * a;
        let b1 = -2.0 * cos_w0;
        let b2 = 1.0 - alpha * a;
        let a0 = 1.0 + alpha / a;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha / a;
        Self::normalized(b0, b1, b2, a0, a1, a2)
    }

    fn identity() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn normalized(b0: f64, b1: f64, b2: f64, a0: f64, a1: f64, a2: f64) -> Self {
        let inv_a0 = 1.0 / a0;
        Self {
            b0: b0 * inv_a0,
            b1: b1 * inv_a0,
            b2: b2 * inv_a0,
            a1: a1 * inv_a0,
            a2: a2 * inv_a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn magnitude_at(&self, sample_rate: f64, freq_hz: f64) -> f64 {
        let w = 2.0 * PI * freq_hz / sample_rate;
        let c1 = w.cos();
        let s1 = w.sin();
        let c2 = (2.0 * w).cos();
        let s2 = (2.0 * w).sin();
        let num_re = self.b0 + self.b1 * c1 + self.b2 * c2;
        let num_im = -(self.b1 * s1 + self.b2 * s2);
        let den_re = 1.0 + self.a1 * c1 + self.a2 * c2;
        let den_im = -(self.a1 * s1 + self.a2 * s2);
        let num_sq = num_re * num_re + num_im * num_im;
        let den_sq = (den_re * den_re + den_im * den_im).max(1e-30);
        (num_sq / den_sq).sqrt()
    }

    #[inline]
    fn process_sample(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }

    fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }
}

#[derive(Debug, Clone)]
pub struct EqualLoudnessFilter {
    sections: [BiquadSection; 4],
    output_gain: f64,
    sample_rate: u32,
}

impl EqualLoudnessFilter {
    pub fn new(sample_rate: u32) -> AnalysisResult<Self> {
        if !(8000..=192_000).contains(&sample_rate) {
            return Err(AnalysisError::InvalidSampleRate { rate: sample_rate });
        }
        let sr = f64::from(sample_rate);
        let hpf = BiquadSection::highpass_butterworth(sr, 38.0);
        let low_shelf = BiquadSection::low_shelf(sr, 160.0, -7.5, 0.7);
        let presence = BiquadSection::peaking_eq(sr, 3500.0_f64.min(sr * 0.42), 6.5, 1.2);
        let high_shelf = if sample_rate >= 32_000 {
            BiquadSection::high_shelf(sr, 11_000.0_f64.min(sr * 0.42), -5.5, 0.7)
        } else {
            BiquadSection::identity()
        };

        let sections = [hpf, low_shelf, presence, high_shelf];
        let ref_hz = 1000.0_f64.min(sr * 0.25);
        let mut gain_1k = 1.0_f64;
        for sec in &sections {
            gain_1k *= sec.magnitude_at(sr, ref_hz);
        }
        let output_gain = if gain_1k > 1e-9 { 1.0 / gain_1k } else { 1.0 };

        Ok(Self {
            sections,
            output_gain,
            sample_rate,
        })
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    pub fn reset(&mut self) {
        for sec in &mut self.sections {
            sec.reset();
        }
    }

    pub fn magnitude_db_at(&self, freq_hz: f64) -> f64 {
        let sr = f64::from(self.sample_rate);
        let mut mag = self.output_gain;
        for sec in &self.sections {
            mag *= sec.magnitude_at(sr, freq_hz);
        }
        20.0 * mag.max(1e-12).log10()
    }

    pub fn process_in_place(&mut self, samples: &mut [f32]) {
        let gain = self.output_gain;
        for sample in samples.iter_mut() {
            let mut v = f64::from(*sample);
            v = self.sections[0].process_sample(v);
            v = self.sections[1].process_sample(v);
            v = self.sections[2].process_sample(v);
            v = self.sections[3].process_sample(v);
            *sample = (v * gain) as f32;
        }
    }

    pub fn process_chunk(&mut self, input: &[f32], output: &mut [f32]) -> AnalysisResult<()> {
        if input.len() != output.len() {
            return Err(AnalysisError::InvalidParameter { name: "output" });
        }
        let gain = self.output_gain;
        for (&x, dst) in input.iter().zip(output.iter_mut()) {
            let mut v = f64::from(x);
            v = self.sections[0].process_sample(v);
            v = self.sections[1].process_sample(v);
            v = self.sections[2].process_sample(v);
            v = self.sections[3].process_sample(v);
            *dst = (v * gain) as f32;
        }
        Ok(())
    }
}
