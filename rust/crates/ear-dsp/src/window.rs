use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use crate::error::DspError;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub enum WindowKind {
    Hann,
    Hamming,
    BlackmanHarris,
    Triangular,
    Kaiser { beta: f64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WindowSymmetry {
    Periodic,
    Symmetric,
}

#[derive(Debug, Clone)]
pub struct WindowLut {
    kind: WindowKind,
    symmetry: WindowSymmetry,
    coeffs: Vec<f32>,
    coeffs_f64: Vec<f64>,
    coherent_sum: f64,
    coherent_gain: f64,
    energy_sum: f64,
}

impl WindowLut {
    pub fn new(size: usize, kind: WindowKind, symmetry: WindowSymmetry) -> Result<Self, DspError> {
        if size == 0 {
            return Err(DspError::InvalidWindowSize(size));
        }
        if let WindowKind::Kaiser { beta } = kind {
            if !beta.is_finite() || beta < 0.0 {
                return Err(DspError::InvalidParameter(
                    "kaiser beta must be finite and >= 0",
                ));
            }
        }
        let denom = match symmetry {
            WindowSymmetry::Periodic => size as f64,
            WindowSymmetry::Symmetric => (size.saturating_sub(1)).max(1) as f64,
        };
        let mut coeffs_f64 = Vec::with_capacity(size);
        let mut coeffs = Vec::with_capacity(size);
        let mut coherent_sum = 0.0_f64;
        let mut energy_sum = 0.0_f64;

        let kaiser_inv_i0 = match kind {
            WindowKind::Kaiser { beta } => 1.0 / bessel_i0(beta),
            _ => 1.0,
        };

        for i in 0..size {
            let value = eval_window_sample(i, size, denom, kind, symmetry, kaiser_inv_i0);
            coherent_sum += value;
            energy_sum += value * value;
            coeffs_f64.push(value);
            coeffs.push(value as f32);
        }

        let coherent_gain = coherent_sum / (size as f64);
        Ok(Self {
            kind,
            symmetry,
            coeffs,
            coeffs_f64,
            coherent_sum,
            coherent_gain,
            energy_sum,
        })
    }

    pub fn coherent_normalized(
        size: usize,
        kind: WindowKind,
        symmetry: WindowSymmetry,
    ) -> Result<Self, DspError> {
        let mut lut = Self::new(size, kind, symmetry)?;
        if lut.coherent_gain <= 0.0 {
            return Err(DspError::InvalidParameter(
                "window coherent gain is non-positive",
            ));
        }
        let inv_gain = 1.0 / lut.coherent_gain;
        lut.coherent_sum = 0.0;
        lut.energy_sum = 0.0;
        for (c64, c32) in lut.coeffs_f64.iter_mut().zip(lut.coeffs.iter_mut()) {
            *c64 *= inv_gain;
            *c32 = *c64 as f32;
            lut.coherent_sum += *c64;
            lut.energy_sum += *c64 * *c64;
        }
        lut.coherent_gain = lut.coherent_sum / (size as f64);
        Ok(lut)
    }

    pub fn kind(&self) -> WindowKind {
        self.kind
    }

    pub fn symmetry(&self) -> WindowSymmetry {
        self.symmetry
    }

    pub fn len(&self) -> usize {
        self.coeffs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.coeffs.is_empty()
    }

    pub fn coeffs(&self) -> &[f32] {
        &self.coeffs
    }

    pub fn coeffs_f64(&self) -> &[f64] {
        &self.coeffs_f64
    }

    pub fn coherent_sum(&self) -> f64 {
        self.coherent_sum
    }

    pub fn coherent_gain(&self) -> f64 {
        self.coherent_gain
    }

    pub fn energy_sum(&self) -> f64 {
        self.energy_sum
    }

    pub fn rms_gain(&self) -> f64 {
        (self.energy_sum / (self.coeffs.len() as f64)).sqrt()
    }

    pub fn apply_into(&self, input: &[f32], output: &mut [f32]) -> Result<(), DspError> {
        if input.len() != self.coeffs.len() {
            return Err(DspError::InvalidLength {
                expected: self.coeffs.len(),
                actual: input.len(),
            });
        }
        if output.len() != self.coeffs.len() {
            return Err(DspError::InvalidLength {
                expected: self.coeffs.len(),
                actual: output.len(),
            });
        }
        for ((dst, &x), &w) in output.iter_mut().zip(input.iter()).zip(self.coeffs.iter()) {
            *dst = x * w;
        }
        Ok(())
    }
}

fn eval_window_sample(
    index: usize,
    size: usize,
    denom: f64,
    kind: WindowKind,
    symmetry: WindowSymmetry,
    kaiser_inv_i0: f64,
) -> f64 {
    if size == 1 {
        return 1.0;
    }
    let phase = 2.0 * PI * (index as f64) / denom;
    match kind {
        WindowKind::Hann => 0.5 - 0.5 * phase.cos(),
        WindowKind::Hamming => 0.54 - 0.46 * phase.cos(),
        WindowKind::BlackmanHarris => {
            0.35875 - 0.48829 * phase.cos() + 0.14128 * (2.0 * phase).cos()
                - 0.01168 * (3.0 * phase).cos()
        }
        WindowKind::Triangular => match symmetry {
            WindowSymmetry::Periodic => 1.0 - (2.0 * (index as f64) / (size as f64) - 1.0).abs(),
            WindowSymmetry::Symmetric => {
                let half_span = (size as f64) * 0.5;
                let center = ((size - 1) as f64) * 0.5;
                1.0 - (((index as f64) - center) / half_span).abs()
            }
        },
        WindowKind::Kaiser { beta } => {
            let ratio = 2.0 * (index as f64) / denom - 1.0;
            let radical = (1.0 - ratio * ratio).max(0.0).sqrt();
            bessel_i0(beta * radical) * kaiser_inv_i0
        }
    }
}

pub fn bessel_i0(x: f64) -> f64 {
    let half_x = 0.5 * x;
    let half_x_sq = half_x * half_x;
    let mut sum = 1.0_f64;
    let mut term = 1.0_f64;
    for k in 1..64_u32 {
        let kf = f64::from(k);
        term *= half_x_sq / (kf * kf);
        sum += term;
        if term <= sum * 1e-16 {
            break;
        }
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hann_coherent_gain_matches_analytical() -> Result<(), DspError> {
        let lut = WindowLut::new(4096, WindowKind::Hann, WindowSymmetry::Periodic)?;
        assert!((lut.coherent_gain() - 0.5).abs() < 1e-12);
        let norm =
            WindowLut::coherent_normalized(4096, WindowKind::Hann, WindowSymmetry::Periodic)?;
        assert!((norm.coherent_gain() - 1.0).abs() < 1e-12);
        Ok(())
    }

    #[test]
    fn blackman_harris_coherent_gain_matches_a0() -> Result<(), DspError> {
        let lut = WindowLut::new(4096, WindowKind::BlackmanHarris, WindowSymmetry::Periodic)?;
        assert!((lut.coherent_gain() - 0.35875).abs() < 1e-12);
        Ok(())
    }

    #[test]
    fn kaiser_beta_zero_is_rectangular_and_symmetric() -> Result<(), DspError> {
        let rect = WindowLut::new(
            64,
            WindowKind::Kaiser { beta: 0.0 },
            WindowSymmetry::Symmetric,
        )?;
        assert!((rect.coherent_gain() - 1.0).abs() < 1e-12);

        let kaiser = WindowLut::new(
            65,
            WindowKind::Kaiser { beta: 8.6 },
            WindowSymmetry::Symmetric,
        )?;
        assert!((kaiser.coeffs_f64()[32] - 1.0).abs() < 1e-12);
        assert!((kaiser.coeffs_f64()[0] - kaiser.coeffs_f64()[64]).abs() < 1e-12);
        Ok(())
    }
}
