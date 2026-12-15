use crate::error::{AnalysisError, AnalysisResult};

#[derive(Debug, Clone)]
pub struct OnsetFlux {
    prev_magnitude: Vec<f32>,
    has_prev: bool,
}

impl OnsetFlux {
    pub fn new(bin_count: usize) -> AnalysisResult<Self> {
        if bin_count == 0 {
            return Err(AnalysisError::InvalidParameter { name: "bin_count" });
        }
        Ok(Self {
            prev_magnitude: vec![0.0; bin_count],
            has_prev: false,
        })
    }

    pub fn reset(&mut self) {
        self.prev_magnitude.fill(0.0);
        self.has_prev = false;
    }

    pub fn process_spectrum(&mut self, magnitudes: &[f32]) -> AnalysisResult<f32> {
        if magnitudes.len() != self.prev_magnitude.len() {
            return Err(AnalysisError::InvalidParameter { name: "magnitudes" });
        }
        if !self.has_prev {
            self.prev_magnitude.copy_from_slice(magnitudes);
            self.has_prev = true;
            return Ok(0.0);
        }
        let mut sum_sq = 0.0_f64;
        for (&curr, prev) in magnitudes.iter().zip(self.prev_magnitude.iter_mut()) {
            let increase = curr - *prev;
            if increase > 0.0 {
                let inc = f64::from(increase);
                sum_sq += inc * inc;
            }
            *prev = curr;
        }
        let flux = sum_sq.sqrt() as f32;
        if flux.is_finite() {
            Ok(flux)
        } else {
            Ok(0.0)
        }
    }
}
