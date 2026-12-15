use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use realfft::{ComplexToReal, RealFftPlanner, RealToComplex};

use crate::error::DspError;

pub type Complex32 = realfft::num_complex::Complex<f32>;
pub type Complex64 = realfft::num_complex::Complex<f64>;

pub struct RealFftScratch {
    pub input: Vec<f32>,
    pub spectrum: Vec<Complex32>,
    pub forward_scratch: Vec<Complex32>,
    pub inverse_scratch: Vec<Complex32>,
    pub output: Vec<f32>,
}

impl RealFftScratch {
    pub fn heap_bytes(&self) -> usize {
        self.input.capacity() * std::mem::size_of::<f32>()
            + self.spectrum.capacity() * std::mem::size_of::<Complex32>()
            + self.forward_scratch.capacity() * std::mem::size_of::<Complex32>()
            + self.inverse_scratch.capacity() * std::mem::size_of::<Complex32>()
            + self.output.capacity() * std::mem::size_of::<f32>()
    }
}

pub struct RealFftEngine {
    size: usize,
    spectrum_len: usize,
    forward: Arc<dyn RealToComplex<f32>>,
    inverse: Arc<dyn ComplexToReal<f32>>,
}

impl RealFftEngine {
    pub fn new(size: usize) -> Result<Self, DspError> {
        if size < 2 {
            return Err(DspError::InvalidWindowSize(size));
        }
        let mut planner = RealFftPlanner::<f32>::new();
        let forward = planner.plan_fft_forward(size);
        let inverse = planner.plan_fft_inverse(size);
        let spectrum_len = size / 2 + 1;
        Ok(Self {
            size,
            spectrum_len,
            forward,
            inverse,
        })
    }

    pub fn size(&self) -> usize {
        self.size
    }

    pub fn spectrum_len(&self) -> usize {
        self.spectrum_len
    }

    pub fn make_scratch(&self) -> RealFftScratch {
        RealFftScratch {
            input: self.forward.make_input_vec(),
            spectrum: self.forward.make_output_vec(),
            forward_scratch: self.forward.make_scratch_vec(),
            inverse_scratch: self.inverse.make_scratch_vec(),
            output: self.inverse.make_output_vec(),
        }
    }

    pub fn forward_into(
        &self,
        time_domain: &mut [f32],
        spectrum_out: &mut [Complex32],
        scratch: &mut [Complex32],
    ) -> Result<(), DspError> {
        if time_domain.len() != self.size {
            return Err(DspError::InvalidLength {
                expected: self.size,
                actual: time_domain.len(),
            });
        }
        if spectrum_out.len() != self.spectrum_len {
            return Err(DspError::InvalidLength {
                expected: self.spectrum_len,
                actual: spectrum_out.len(),
            });
        }
        self.forward
            .process_with_scratch(time_domain, spectrum_out, scratch)
            .map_err(|err| DspError::FftFailed(err.to_string()))
    }

    pub fn forward_windowed_spectrum<'a>(
        &self,
        frame: &[f32],
        window: &[f32],
        scratch: &'a mut RealFftScratch,
    ) -> Result<&'a [Complex32], DspError> {
        if frame.len() != self.size {
            return Err(DspError::InvalidLength {
                expected: self.size,
                actual: frame.len(),
            });
        }
        if window.len() != self.size {
            return Err(DspError::InvalidLength {
                expected: self.size,
                actual: window.len(),
            });
        }
        for ((dst, &sample), &weight) in scratch
            .input
            .iter_mut()
            .zip(frame.iter())
            .zip(window.iter())
        {
            *dst = sample * weight;
        }
        self.forward
            .process_with_scratch(
                &mut scratch.input,
                &mut scratch.spectrum,
                &mut scratch.forward_scratch,
            )
            .map_err(|err| DspError::FftFailed(err.to_string()))?;
        Ok(&scratch.spectrum)
    }

    pub fn forward_windowed_power(
        &self,
        frame: &[f32],
        window: &[f32],
        scratch: &mut RealFftScratch,
        min_bin: usize,
        max_bin: usize,
        power_out: &mut [f32],
    ) -> Result<f32, DspError> {
        if min_bin > max_bin || max_bin > self.spectrum_len {
            return Err(DspError::InvalidParameter(
                "bin range out of spectrum bounds",
            ));
        }
        let expected_bins = max_bin - min_bin;
        if power_out.len() != expected_bins {
            return Err(DspError::InvalidLength {
                expected: expected_bins,
                actual: power_out.len(),
            });
        }
        let spectrum = self.forward_windowed_spectrum(frame, window, scratch)?;
        let mut max_power = 0.0_f32;
        for (dst, bin) in power_out.iter_mut().zip(&spectrum[min_bin..max_bin]) {
            let p = bin.re * bin.re + bin.im * bin.im;
            *dst = p;
            if p > max_power {
                max_power = p;
            }
        }
        Ok(max_power)
    }

    pub fn inverse_into(
        &self,
        spectrum: &mut [Complex32],
        time_out: &mut [f32],
        scratch: &mut [Complex32],
    ) -> Result<(), DspError> {
        if spectrum.len() != self.spectrum_len {
            return Err(DspError::InvalidLength {
                expected: self.spectrum_len,
                actual: spectrum.len(),
            });
        }
        if time_out.len() != self.size {
            return Err(DspError::InvalidLength {
                expected: self.size,
                actual: time_out.len(),
            });
        }
        if let Some(dc) = spectrum.first_mut() {
            dc.im = 0.0;
        }
        if self.size.is_multiple_of(2) {
            if let Some(nyquist) = spectrum.last_mut() {
                nyquist.im = 0.0;
            }
        }
        self.inverse
            .process_with_scratch(spectrum, time_out, scratch)
            .map_err(|err| DspError::FftFailed(err.to_string()))?;
        let inv_size = 1.0_f32 / (self.size as f32);
        for sample in time_out.iter_mut() {
            *sample *= inv_size;
        }
        Ok(())
    }
}

pub struct RealFftScratch64 {
    pub input: Vec<f64>,
    pub spectrum: Vec<Complex64>,
    pub forward_scratch: Vec<Complex64>,
    pub inverse_scratch: Vec<Complex64>,
}

pub struct RealFftEngine64 {
    size: usize,
    spectrum_len: usize,
    forward: Arc<dyn RealToComplex<f64>>,
    inverse: Arc<dyn ComplexToReal<f64>>,
}

impl RealFftEngine64 {
    pub fn new(size: usize) -> Result<Self, DspError> {
        if size < 2 {
            return Err(DspError::InvalidWindowSize(size));
        }
        let mut planner = RealFftPlanner::<f64>::new();
        let forward = planner.plan_fft_forward(size);
        let inverse = planner.plan_fft_inverse(size);
        Ok(Self {
            size,
            spectrum_len: size / 2 + 1,
            forward,
            inverse,
        })
    }

    pub fn size(&self) -> usize {
        self.size
    }

    pub fn spectrum_len(&self) -> usize {
        self.spectrum_len
    }

    pub fn make_scratch(&self) -> RealFftScratch64 {
        RealFftScratch64 {
            input: self.forward.make_input_vec(),
            spectrum: self.forward.make_output_vec(),
            forward_scratch: self.forward.make_scratch_vec(),
            inverse_scratch: self.inverse.make_scratch_vec(),
        }
    }

    pub fn forward_into(
        &self,
        time_domain: &mut [f64],
        spectrum_out: &mut [Complex64],
        scratch: &mut [Complex64],
    ) -> Result<(), DspError> {
        if time_domain.len() != self.size {
            return Err(DspError::InvalidLength {
                expected: self.size,
                actual: time_domain.len(),
            });
        }
        if spectrum_out.len() != self.spectrum_len {
            return Err(DspError::InvalidLength {
                expected: self.spectrum_len,
                actual: spectrum_out.len(),
            });
        }
        self.forward
            .process_with_scratch(time_domain, spectrum_out, scratch)
            .map_err(|err| DspError::FftFailed(err.to_string()))
    }

    pub fn inverse_into(
        &self,
        spectrum: &mut [Complex64],
        time_out: &mut [f64],
        scratch: &mut [Complex64],
    ) -> Result<(), DspError> {
        if spectrum.len() != self.spectrum_len {
            return Err(DspError::InvalidLength {
                expected: self.spectrum_len,
                actual: spectrum.len(),
            });
        }
        if time_out.len() != self.size {
            return Err(DspError::InvalidLength {
                expected: self.size,
                actual: time_out.len(),
            });
        }
        if let Some(dc) = spectrum.first_mut() {
            dc.im = 0.0;
        }
        if self.size.is_multiple_of(2) {
            if let Some(nyquist) = spectrum.last_mut() {
                nyquist.im = 0.0;
            }
        }
        self.inverse
            .process_with_scratch(spectrum, time_out, scratch)
            .map_err(|err| DspError::FftFailed(err.to_string()))?;
        let inv_size = 1.0_f64 / (self.size as f64);
        for sample in time_out.iter_mut() {
            *sample *= inv_size;
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct RealFftCache {
    engines: Mutex<HashMap<usize, Arc<RealFftEngine>>>,
}

impl RealFftCache {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get_or_create(&self, size: usize) -> Result<Arc<RealFftEngine>, DspError> {
        let mut guard = self
            .engines
            .lock()
            .map_err(|_| DspError::FftFailed("fft cache lock poisoned".to_string()))?;
        if let Some(existing) = guard.get(&size) {
            return Ok(Arc::clone(existing));
        }
        let created = Arc::new(RealFftEngine::new(size)?);
        guard.insert(size, Arc::clone(&created));
        Ok(created)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_f32_and_cache_reuse() -> Result<(), DspError> {
        let cache = RealFftCache::new();
        let engine_a = cache.get_or_create(1024)?;
        let engine_b = cache.get_or_create(1024)?;
        assert!(Arc::ptr_eq(&engine_a, &engine_b));

        let mut scratch = engine_a.make_scratch();
        let original: Vec<f32> = (0..1024)
            .map(|i| (2.0 * std::f32::consts::PI * 13.0 * (i as f32) / 1024.0).sin())
            .collect();
        scratch.input.copy_from_slice(&original);
        engine_a.forward_into(
            &mut scratch.input,
            &mut scratch.spectrum,
            &mut scratch.forward_scratch,
        )?;
        assert!((scratch.spectrum[13].norm() - 512.0).abs() < 1e-3);

        engine_a.inverse_into(
            &mut scratch.spectrum,
            &mut scratch.output,
            &mut scratch.inverse_scratch,
        )?;
        let max_err = original
            .iter()
            .zip(scratch.output.iter())
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f32, f32::max);
        assert!(max_err < 1e-5);
        Ok(())
    }

    #[test]
    fn roundtrip_f64_parseval() -> Result<(), DspError> {
        let engine = RealFftEngine64::new(512)?;
        let mut scratch = engine.make_scratch();
        let mut input: Vec<f64> = (0..512)
            .map(|i| (2.0 * std::f64::consts::PI * 7.0 * (i as f64) / 512.0).cos())
            .collect();
        let time_energy: f64 = input.iter().map(|x| x * x).sum();
        engine.forward_into(
            &mut input,
            &mut scratch.spectrum,
            &mut scratch.forward_scratch,
        )?;
        let mut freq_energy = 0.0_f64;
        for (k, bin) in scratch.spectrum.iter().enumerate() {
            let mult = if k == 0 || k == 256 { 1.0 } else { 2.0 };
            freq_energy += mult * bin.norm_sqr();
        }
        freq_energy /= 512.0;
        assert!((time_energy - freq_energy).abs() < 1e-10);
        Ok(())
    }
}
