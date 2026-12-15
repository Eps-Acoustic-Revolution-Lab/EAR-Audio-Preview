use crate::error::DspError;

const W0: f32 = 66.0 / 120.0;
const W1: f32 = 26.0 / 120.0;
const W2: f32 = 1.0 / 120.0;

pub fn quintic_bspline_smooth(data: &[f32]) -> Vec<f32> {
    let mut out = vec![0.0_f32; data.len()];
    let _ = quintic_bspline_smooth_into(data, &mut out);
    out
}

pub fn quintic_bspline_smooth_into(data: &[f32], out: &mut [f32]) -> Result<(), DspError> {
    let n = data.len();
    if out.len() != n {
        return Err(DspError::InvalidLength {
            expected: n,
            actual: out.len(),
        });
    }
    if n == 0 {
        return Ok(());
    }
    let edge = n.min(2);
    for (i, dst) in out.iter_mut().enumerate().take(edge) {
        let i0 = i.saturating_sub(2);
        let i1 = i.saturating_sub(1);
        let i3 = (i + 1).min(n - 1);
        let i4 = (i + 2).min(n - 1);
        *dst = W2 * data[i0] + W1 * data[i1] + W0 * data[i] + W1 * data[i3] + W2 * data[i4];
    }
    if n > 4 {
        for i in 2..(n - 2) {
            out[i] = W2 * data[i - 2]
                + W1 * data[i - 1]
                + W0 * data[i]
                + W1 * data[i + 1]
                + W2 * data[i + 2];
        }
    }
    let tail_start = edge.max(n.saturating_sub(2));
    for (offset, dst) in out[tail_start..].iter_mut().enumerate() {
        let i = tail_start + offset;
        let i0 = i.saturating_sub(2);
        let i1 = i.saturating_sub(1);
        let i3 = (i + 1).min(n - 1);
        let i4 = (i + 2).min(n - 1);
        *dst = W2 * data[i0] + W1 * data[i1] + W0 * data[i] + W1 * data[i3] + W2 * data[i4];
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub struct ModifiedAkima {
    xs: Vec<f64>,
    ys: Vec<f64>,
    slopes: Vec<f64>,
}

impl ModifiedAkima {
    pub fn new(xs: &[f64], ys: &[f64]) -> Result<Self, DspError> {
        let n = xs.len();
        if n < 2 {
            return Err(DspError::InvalidParameter(
                "modified akima requires at least 2 knots",
            ));
        }
        if ys.len() != n {
            return Err(DspError::InvalidLength {
                expected: n,
                actual: ys.len(),
            });
        }

        let mut diffs = Vec::with_capacity(n - 1);
        for i in 0..(n - 1) {
            let dx = xs[i + 1] - xs[i];
            if !dx.is_finite() || dx <= 0.0 {
                return Err(DspError::InvalidParameter(
                    "knots xs must be strictly increasing",
                ));
            }
            diffs.push((ys[i + 1] - ys[i]) / dx);
        }

        if n == 2 {
            let slope = diffs[0];
            return Ok(Self {
                xs: xs.to_vec(),
                ys: ys.to_vec(),
                slopes: vec![slope, slope],
            });
        }

        let mut m_ext = vec![0.0_f64; n + 3];
        m_ext[2..(n + 1)].copy_from_slice(&diffs[..(n - 1)]);
        m_ext[1] = 2.0 * m_ext[2] - m_ext[3];
        m_ext[0] = 2.0 * m_ext[1] - m_ext[2];
        m_ext[n + 1] = 2.0 * m_ext[n] - m_ext[n - 1];
        m_ext[n + 2] = 2.0 * m_ext[n + 1] - m_ext[n];

        let mut slopes = vec![0.0_f64; n];
        for (i, slope_dst) in slopes.iter_mut().enumerate() {
            let base = i + 2;
            let mm1 = m_ext[base - 2];
            let m0 = m_ext[base - 1];
            let m1 = m_ext[base];
            let m2 = m_ext[base + 1];

            let w1 = (m1 - m0).abs() + 0.5 * (m1 + m0).abs();
            let w2 = (m2 - m1).abs() + 0.5 * (m2 + m1).abs();
            let wa = (m0 - mm1).abs() + 0.5 * (m0 + mm1).abs();
            let wb = w1;

            let denom_fwd = w1 + w2;
            let denom_bwd = wa + wb;

            let t_fwd = if denom_fwd < 1e-15 {
                (m0 + m1) * 0.5
            } else {
                (w2 * m0 + w1 * m1) / denom_fwd
            };
            let t_bwd = if denom_bwd < 1e-15 {
                (mm1 + m0) * 0.5
            } else {
                (wb * mm1 + wa * m0) / denom_bwd
            };

            *slope_dst = if i == 0 {
                t_fwd
            } else if i == n - 1 || denom_fwd < 1e-15 {
                t_bwd
            } else {
                t_fwd
            };
        }

        Ok(Self {
            xs: xs.to_vec(),
            ys: ys.to_vec(),
            slopes,
        })
    }

    pub fn evaluate(&self, x: f64) -> f64 {
        let n = self.xs.len();
        if x <= self.xs[0] {
            return self.ys[0];
        }
        if x >= self.xs[n - 1] {
            return self.ys[n - 1];
        }
        let mut lo = 0_usize;
        let mut hi = n - 2;
        while lo < hi {
            let mid = (lo + hi + 1) >> 1;
            if self.xs[mid] <= x {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        let k = lo;
        let h = self.xs[k + 1] - self.xs[k];
        let t = (x - self.xs[k]) / h;
        let t2 = t * t;
        let t3 = t2 * t;

        let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        let h10 = t3 - 2.0 * t2 + t;
        let h01 = -2.0 * t3 + 3.0 * t2;
        let h11 = t3 - t2;

        h00 * self.ys[k]
            + h10 * self.slopes[k] * h
            + h01 * self.ys[k + 1]
            + h11 * self.slopes[k + 1] * h
    }

    pub fn resample_into(&self, dst_xs: &[f64], out: &mut [f32]) -> Result<(), DspError> {
        if out.len() != dst_xs.len() {
            return Err(DspError::InvalidLength {
                expected: dst_xs.len(),
                actual: out.len(),
            });
        }
        for (dst, &x) in out.iter_mut().zip(dst_xs.iter()) {
            *dst = self.evaluate(x) as f32;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quintic_bspline_preserves_constants_and_smooths_impulse() {
        let constant = vec![3.5_f32; 16];
        let smoothed_const = quintic_bspline_smooth(&constant);
        for &v in &smoothed_const {
            assert!((v - 3.5).abs() < 1e-6);
        }

        let mut impulse = vec![0.0_f32; 9];
        impulse[4] = 120.0;
        let smoothed = quintic_bspline_smooth(&impulse);
        assert!((smoothed[2] - 1.0).abs() < 1e-5);
        assert!((smoothed[3] - 26.0).abs() < 1e-5);
        assert!((smoothed[4] - 66.0).abs() < 1e-5);
        assert!((smoothed[5] - 26.0).abs() < 1e-5);
        assert!((smoothed[6] - 1.0).abs() < 1e-5);
    }

    #[test]
    fn modified_akima_passes_through_knots_and_reproduces_linear() -> Result<(), DspError> {
        let xs = [0.0, 1.0, 2.5, 4.0, 6.0];
        let ys = [1.0, 3.0, 6.0, 9.0, 13.0];
        let makima = ModifiedAkima::new(&xs, &ys)?;
        for (&x, &y) in xs.iter().zip(ys.iter()) {
            assert!((makima.evaluate(x) - y).abs() < 1e-12);
        }
        assert!((makima.evaluate(1.75) - (2.0 * 1.75 + 1.0)).abs() < 1e-12);
        assert!((makima.evaluate(-5.0) - ys[0]).abs() < 1e-12);
        assert!((makima.evaluate(99.0) - ys[4]).abs() < 1e-12);
        Ok(())
    }
}
