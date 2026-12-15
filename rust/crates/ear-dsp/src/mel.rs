use crate::error::DspError;

pub fn hz_to_mel(hz: f64) -> f64 {
    2595.0 * (1.0 + hz.max(0.0) / 700.0).log10()
}

pub fn mel_to_hz(mel: f64) -> f64 {
    700.0 * (10.0_f64.powf(mel / 2595.0) - 1.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SparseMelBand {
    pub start_bin: usize,
    pub offset: usize,
    pub len: usize,
}

#[derive(Debug, Clone)]
pub struct SparseMelFilterbank {
    num_filters: usize,
    spectrum_len: usize,
    bands: Vec<SparseMelBand>,
    weights: Vec<f32>,
}

impl SparseMelFilterbank {
    pub fn new(
        num_filters: usize,
        fft_size: usize,
        sample_rate_hz: f64,
        min_freq_hz: f64,
        max_freq_hz: f64,
    ) -> Result<Self, DspError> {
        if num_filters == 0 {
            return Err(DspError::InvalidParameter("num_filters must be > 0"));
        }
        if fft_size < 2 {
            return Err(DspError::InvalidWindowSize(fft_size));
        }
        if !sample_rate_hz.is_finite() || sample_rate_hz <= 0.0 {
            return Err(DspError::InvalidSampleRate(sample_rate_hz));
        }
        let nyquist = sample_rate_hz * 0.5;
        let lo_hz = min_freq_hz.clamp(0.0, nyquist);
        let hi_hz = max_freq_hz.clamp(lo_hz, nyquist);
        if hi_hz <= lo_hz {
            return Err(DspError::InvalidParameter(
                "max_freq_hz must exceed min_freq_hz",
            ));
        }

        let spectrum_len = fft_size / 2 + 1;
        let min_mel = hz_to_mel(lo_hz);
        let max_mel = hz_to_mel(hi_hz);
        let mel_step = (max_mel - min_mel) / ((num_filters + 1) as f64);
        let bin_scale = (fft_size as f64) / sample_rate_hz;

        let mut bands = Vec::with_capacity(num_filters);
        let mut weights = Vec::with_capacity(spectrum_len * 2);

        for band_idx in 0..num_filters {
            let start_mel = min_mel + (band_idx as f64) * mel_step;
            let center_mel = min_mel + ((band_idx + 1) as f64) * mel_step;
            let end_mel = min_mel + ((band_idx + 2) as f64) * mel_step;

            let left_bin = (mel_to_hz(start_mel) * bin_scale).round().max(0.0) as usize;
            let center_bin = (mel_to_hz(center_mel) * bin_scale).round().max(0.0) as usize;
            let right_bin = (mel_to_hz(end_mel) * bin_scale).round().max(0.0) as usize;

            let clamped_left = left_bin.min(spectrum_len - 1);
            let clamped_center = center_bin.clamp(clamped_left, spectrum_len - 1);
            let clamped_right = right_bin.clamp(clamped_center, spectrum_len - 1);

            let band =
                append_sparse_triangle(clamped_left, clamped_center, clamped_right, &mut weights);
            bands.push(band);
        }

        Ok(Self {
            num_filters,
            spectrum_len,
            bands,
            weights,
        })
    }

    pub fn num_filters(&self) -> usize {
        self.num_filters
    }

    pub fn spectrum_len(&self) -> usize {
        self.spectrum_len
    }

    pub fn bands(&self) -> &[SparseMelBand] {
        &self.bands
    }

    pub fn non_zero_weight_count(&self) -> usize {
        self.weights.len()
    }

    pub fn density(&self) -> f64 {
        let dense = (self.num_filters * self.spectrum_len).max(1);
        (self.weights.len() as f64) / (dense as f64)
    }

    pub fn project_into(
        &self,
        power_spectrum: &[f32],
        mel_out: &mut [f32],
    ) -> Result<f32, DspError> {
        if power_spectrum.len() < self.spectrum_len {
            return Err(DspError::InvalidLength {
                expected: self.spectrum_len,
                actual: power_spectrum.len(),
            });
        }
        if mel_out.len() != self.num_filters {
            return Err(DspError::InvalidLength {
                expected: self.num_filters,
                actual: mel_out.len(),
            });
        }
        let mut max_val = 0.0_f32;
        for (dst, band) in mel_out.iter_mut().zip(self.bands.iter()) {
            let spec_slice = &power_spectrum[band.start_bin..band.start_bin + band.len];
            let weight_slice = &self.weights[band.offset..band.offset + band.len];
            let mut sum = 0.0_f32;
            for (&power, &weight) in spec_slice.iter().zip(weight_slice.iter()) {
                sum += power * weight;
            }
            *dst = sum;
            if sum > max_val {
                max_val = sum;
            }
        }
        Ok(max_val)
    }
}

fn append_sparse_triangle(
    left: usize,
    center: usize,
    right: usize,
    weights: &mut Vec<f32>,
) -> SparseMelBand {
    let offset = weights.len();
    let mut start_bin = left;
    let mut started = false;

    for bin in left..=right {
        let weight = triangular_weight(bin, left, center, right);
        if weight > 0.0 {
            if !started {
                start_bin = bin;
                started = true;
            }
            weights.push(weight);
        }
    }

    SparseMelBand {
        start_bin,
        offset,
        len: weights.len() - offset,
    }
}

fn triangular_weight(bin: usize, left: usize, center: usize, right: usize) -> f32 {
    if left == right {
        return 1.0;
    }
    if bin == center {
        return 1.0;
    }
    if bin < center {
        if center == left {
            return 0.0;
        }
        return ((bin - left) as f64 / (center - left) as f64) as f32;
    }
    if right == center {
        return 0.0;
    }
    ((right - bin) as f64 / (right - center) as f64) as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mel_roundtrip_and_sparsity() -> Result<(), DspError> {
        for &hz in &[0.0, 100.0, 1000.0, 8000.0, 20000.0] {
            let roundtrip = mel_to_hz(hz_to_mel(hz));
            assert!((roundtrip - hz).abs() < 1e-9);
        }

        let bank = SparseMelFilterbank::new(40, 4096, 48000.0, 20.0, 20000.0)?;
        assert!(bank.density() < 0.06);

        let mut spectrum = vec![0.0_f32; 2049];
        for (i, v) in spectrum.iter_mut().enumerate() {
            *v = ((i + 1) as f32) * 0.01;
        }
        let mut mel = vec![0.0_f32; 40];
        let max_v = bank.project_into(&spectrum, &mut mel)?;
        assert!(max_v > 0.0);
        assert!(mel.iter().all(|&v| v.is_finite() && v >= 0.0));
        Ok(())
    }
}
