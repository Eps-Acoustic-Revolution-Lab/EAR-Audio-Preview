use std::f64::consts::{PI, SQRT_2};

use serde::{Deserialize, Serialize};

use crate::error::DspError;

pub const LISTEN_MATCH_CLAMP_DB: f64 = 12.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EqFilterType {
    Peaking,
    LowShelf,
    HighShelf,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct EqFilterBand {
    pub enabled: bool,
    pub filter_type: EqFilterType,
    pub frequency_hz: f64,
    pub gain_db: f64,
    pub q: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BiquadCoeffs {
    pub b0: f64,
    pub b1: f64,
    pub b2: f64,
    pub a1: f64,
    pub a2: f64,
}

impl BiquadCoeffs {
    pub fn identity() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
        }
    }

    pub fn from_peq_band(band: &EqFilterBand, sample_rate_hz: f64) -> Result<Self, DspError> {
        if !sample_rate_hz.is_finite() || sample_rate_hz <= 0.0 {
            return Err(DspError::InvalidSampleRate(sample_rate_hz));
        }
        if !band.enabled || band.gain_db.abs() < 1e-12 {
            return Ok(Self::identity());
        }
        let nyquist = sample_rate_hz * 0.5;
        let fc = band.frequency_hz.clamp(1e-3, nyquist * 0.999);
        let q = band.q.max(0.05);
        let a_lin = 10.0_f64.powf(band.gain_db / 40.0);
        let omega = 2.0 * PI * fc / sample_rate_hz;
        let cos_w = omega.cos();
        let sin_w = omega.sin();
        let alpha = sin_w / (2.0 * q);

        let (b0, b1, b2, a0, a1, a2) = match band.filter_type {
            EqFilterType::Peaking => (
                1.0 + alpha * a_lin,
                -2.0 * cos_w,
                1.0 - alpha * a_lin,
                1.0 + alpha / a_lin,
                -2.0 * cos_w,
                1.0 - alpha / a_lin,
            ),
            EqFilterType::LowShelf => {
                let two_sqrt_a_alpha = 2.0 * a_lin.sqrt() * alpha;
                (
                    a_lin * ((a_lin + 1.0) - (a_lin - 1.0) * cos_w + two_sqrt_a_alpha),
                    2.0 * a_lin * ((a_lin - 1.0) - (a_lin + 1.0) * cos_w),
                    a_lin * ((a_lin + 1.0) - (a_lin - 1.0) * cos_w - two_sqrt_a_alpha),
                    (a_lin + 1.0) + (a_lin - 1.0) * cos_w + two_sqrt_a_alpha,
                    -2.0 * ((a_lin - 1.0) + (a_lin + 1.0) * cos_w),
                    (a_lin + 1.0) + (a_lin - 1.0) * cos_w - two_sqrt_a_alpha,
                )
            }
            EqFilterType::HighShelf => {
                let two_sqrt_a_alpha = 2.0 * a_lin.sqrt() * alpha;
                (
                    a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * cos_w + two_sqrt_a_alpha),
                    -2.0 * a_lin * ((a_lin - 1.0) + (a_lin + 1.0) * cos_w),
                    a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * cos_w - two_sqrt_a_alpha),
                    (a_lin + 1.0) - (a_lin - 1.0) * cos_w + two_sqrt_a_alpha,
                    2.0 * ((a_lin - 1.0) - (a_lin + 1.0) * cos_w),
                    (a_lin + 1.0) - (a_lin - 1.0) * cos_w - two_sqrt_a_alpha,
                )
            }
        };

        let inv_a0 = 1.0 / a0;
        Ok(Self {
            b0: b0 * inv_a0,
            b1: b1 * inv_a0,
            b2: b2 * inv_a0,
            a1: a1 * inv_a0,
            a2: a2 * inv_a0,
        })
    }

    pub fn magnitude_squared(&self, freq_hz: f64, sample_rate_hz: f64) -> f64 {
        let omega = 2.0 * PI * freq_hz / sample_rate_hz;
        let half_sin = (0.5 * omega).sin();
        let phi = half_sin * half_sin;
        let b_sum = self.b0 + self.b1 + self.b2;
        let a_sum = 1.0 + self.a1 + self.a2;

        let num = b_sum * b_sum
            - 4.0 * (self.b0 * self.b1 + 4.0 * self.b0 * self.b2 + self.b1 * self.b2) * phi
            + 16.0 * self.b0 * self.b2 * phi * phi;
        let den = a_sum * a_sum - 4.0 * (self.a1 + 4.0 * self.a2 + self.a1 * self.a2) * phi
            + 16.0 * self.a2 * phi * phi;

        (num / den.max(1e-30)).max(0.0)
    }

    pub fn magnitude_db(&self, freq_hz: f64, sample_rate_hz: f64) -> f64 {
        10.0 * self
            .magnitude_squared(freq_hz, sample_rate_hz)
            .max(1e-30)
            .log10()
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct BiquadState {
    z1: f64,
    z2: f64,
}

impl BiquadState {
    pub fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    pub fn process_sample(&mut self, coeffs: &BiquadCoeffs, x: f64) -> f64 {
        let y = coeffs.b0 * x + self.z1;
        self.z1 = coeffs.b1 * x - coeffs.a1 * y + self.z2;
        self.z2 = coeffs.b2 * x - coeffs.a2 * y;
        y
    }

    pub fn process_slice_in_place(&mut self, coeffs: &BiquadCoeffs, samples: &mut [f32]) {
        for sample in samples.iter_mut() {
            let y = self.process_sample(coeffs, f64::from(*sample));
            *sample = y as f32;
        }
    }
}

pub fn band_frequency_response_db(freq_hz: f64, band: &EqFilterBand) -> f64 {
    if !band.enabled {
        return 0.0;
    }
    let w = freq_hz / band.frequency_hz.max(1e-6);
    let w2 = w * w;
    let q = band.q.max(0.05);
    let a_lin = 10.0_f64.powf(band.gain_db / 40.0);

    match band.filter_type {
        EqFilterType::Peaking => {
            let d = (1.0 - w2) * (1.0 - w2);
            let num_term = (w * a_lin) / q;
            let den_term = w / (a_lin * q);
            let num = d + num_term * num_term;
            let den = d + den_term * den_term;
            10.0 * (num / den).max(1e-10).log10()
        }
        EqFilterType::LowShelf => {
            let qs = q / SQRT_2;
            let cross = (a_lin / (qs * qs)) * w2;
            let num = (a_lin - w2) * (a_lin - w2) + cross;
            let den = (1.0 - a_lin * w2) * (1.0 - a_lin * w2) + cross;
            10.0 * (a_lin * a_lin * (num / den)).max(1e-10).log10()
        }
        EqFilterType::HighShelf => {
            let qs = q / SQRT_2;
            let w_inv2 = 1.0 / w2.max(1e-10);
            let cross = (a_lin / (qs * qs)) * w_inv2;
            let num = (a_lin - w_inv2) * (a_lin - w_inv2) + cross;
            let den = (1.0 - a_lin * w_inv2) * (1.0 - a_lin * w_inv2) + cross;
            10.0 * (a_lin * a_lin * (num / den)).max(1e-10).log10()
        }
    }
}

pub fn total_eq_response_db(freq_hz: f64, preamp_db: f64, bands: &[EqFilterBand]) -> f64 {
    let mut total = preamp_db;
    for band in bands {
        total += band_frequency_response_db(freq_hz, band);
    }
    total
}

pub fn compute_listen_match_db(
    preamp_db: f64,
    bands: &[EqFilterBand],
    min_hz: f64,
    max_hz: f64,
    points: usize,
) -> f64 {
    if points < 2 || min_hz <= 0.0 || max_hz <= min_hz {
        return 0.0;
    }
    let ratio = max_hz / min_hz;
    let denom = (points - 1) as f64;
    let mut sum_power = 0.0_f64;
    for i in 0..points {
        let t = (i as f64) / denom;
        let freq = min_hz * ratio.powf(t);
        let db = total_eq_response_db(freq, preamp_db, bands);
        sum_power += 10.0_f64.powf(db / 10.0);
    }
    let mean_power = sum_power / (points as f64);
    let excess_db = 10.0 * mean_power.max(1e-20).log10();
    (-excess_db).clamp(-LISTEN_MATCH_CLAMP_DB, LISTEN_MATCH_CLAMP_DB)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peaking_response_hits_exact_gain_at_center_frequency() -> Result<(), DspError> {
        let band = EqFilterBand {
            enabled: true,
            filter_type: EqFilterType::Peaking,
            frequency_hz: 1000.0,
            gain_db: 6.0,
            q: 1.41,
        };
        let analytic = band_frequency_response_db(1000.0, &band);
        assert!((analytic - 6.0).abs() < 1e-12);

        let digital = BiquadCoeffs::from_peq_band(&band, 48000.0)?;
        let digital_db = digital.magnitude_db(1000.0, 48000.0);
        assert!((digital_db - 6.0).abs() < 1e-10);
        Ok(())
    }

    #[test]
    fn shelf_asymptotes_and_listen_match() {
        let low_shelf = EqFilterBand {
            enabled: true,
            filter_type: EqFilterType::LowShelf,
            frequency_hz: 100.0,
            gain_db: 4.5,
            q: std::f64::consts::FRAC_1_SQRT_2,
        };
        assert!((band_frequency_response_db(1.0, &low_shelf) - 4.5).abs() < 1e-3);
        assert!(band_frequency_response_db(20000.0, &low_shelf).abs() < 1e-3);

        let high_shelf = EqFilterBand {
            enabled: true,
            filter_type: EqFilterType::HighShelf,
            frequency_hz: 10000.0,
            gain_db: -3.0,
            q: std::f64::consts::FRAC_1_SQRT_2,
        };
        assert!(band_frequency_response_db(10.0, &high_shelf).abs() < 1e-3);
        assert!((band_frequency_response_db(200000.0, &high_shelf) + 3.0).abs() < 1e-2);

        let match_db = compute_listen_match_db(-4.0, &[], 20.0, 20000.0, 96);
        assert!((match_db - 4.0).abs() < 1e-10);
    }
}
