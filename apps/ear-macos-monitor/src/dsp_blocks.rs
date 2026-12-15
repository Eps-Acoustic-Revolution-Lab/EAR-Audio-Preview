use std::f64::consts::{FRAC_1_SQRT_2, SQRT_2};

use ear_dsp::biquad::BiquadCoeffs;

use crate::monitor_dsp::{
    allpass2_coeffs, butterworth_hpf_coeffs, butterworth_lpf_coeffs, DEFAULT_BAND_EDGES_HZ,
};

pub const DENORMAL_FLOOR: f64 = 1e-20;

#[inline]
pub fn flush_denormal(x: f64) -> f64 {
    if !x.is_finite() || x.abs() < DENORMAL_FLOOR {
        0.0
    } else {
        x
    }
}

#[inline]
pub fn is_stable_biquad(c: &BiquadCoeffs) -> bool {
    c.b0.is_finite()
        && c.b1.is_finite()
        && c.b2.is_finite()
        && c.a1.is_finite()
        && c.a2.is_finite()
        && c.a2.abs() < 1.0 - 1e-7
        && c.a1.abs() < (1.0 + c.a2) - 1e-7
}

#[inline]
pub fn lerp_coeffs(cur: &mut BiquadCoeffs, target: &BiquadCoeffs, alpha: f64) {
    cur.b0 += alpha * (target.b0 - cur.b0);
    cur.b1 += alpha * (target.b1 - cur.b1);
    cur.b2 += alpha * (target.b2 - cur.b2);
    cur.a1 += alpha * (target.a1 - cur.a1);
    cur.a2 += alpha * (target.a2 - cur.a2);
}

#[inline]
pub fn soft_clip_to_ceiling(x: f64, ceiling: f64) -> f64 {
    if ceiling <= 0.0 {
        return 0.0;
    }
    let abs_x = x.abs();
    let knee = ceiling * 0.96;
    if abs_x <= knee {
        return x;
    }
    let headroom = (ceiling - knee).max(1e-9);
    let excess = (abs_x - knee) / headroom;
    let shaped = knee + headroom * (excess / (1.0 + excess));
    shaped.min(ceiling) * x.signum()
}

#[derive(Debug, Clone, Copy, Default)]
pub struct RtBiquadState {
    z1: f64,
    z2: f64,
}

impl RtBiquadState {
    #[inline]
    pub fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    #[inline]
    pub fn process_sample(&mut self, c: &BiquadCoeffs, x: f64) -> f64 {
        let y = c.b0 * x + self.z1;
        self.z1 = flush_denormal(c.b1 * x - c.a1 * y + self.z2);
        self.z2 = flush_denormal(c.b2 * x - c.a2 * y);
        flush_denormal(y)
    }
}

#[derive(Debug, Clone, Copy)]
struct StereoBiquad {
    coeffs: BiquadCoeffs,
    st_l: RtBiquadState,
    st_r: RtBiquadState,
}

impl StereoBiquad {
    fn new(coeffs: BiquadCoeffs) -> Self {
        Self {
            coeffs,
            st_l: RtBiquadState::default(),
            st_r: RtBiquadState::default(),
        }
    }

    fn reset(&mut self) {
        self.st_l.reset();
        self.st_r.reset();
    }

    #[inline]
    fn process(&mut self, l: f64, r: f64) -> (f64, f64) {
        (
            self.st_l.process_sample(&self.coeffs, l),
            self.st_r.process_sample(&self.coeffs, r),
        )
    }
}

#[derive(Debug, Clone, Copy)]
struct StereoLr4Split {
    lp_a: StereoBiquad,
    lp_b: StereoBiquad,
    hp_a: StereoBiquad,
    hp_b: StereoBiquad,
}

impl StereoLr4Split {
    fn new(freq_hz: f64, sample_rate_hz: f64) -> Self {
        let lp = butterworth_lpf_coeffs(freq_hz, sample_rate_hz);
        let hp = butterworth_hpf_coeffs(freq_hz, sample_rate_hz);
        Self {
            lp_a: StereoBiquad::new(lp),
            lp_b: StereoBiquad::new(lp),
            hp_a: StereoBiquad::new(hp),
            hp_b: StereoBiquad::new(hp),
        }
    }

    fn reset(&mut self) {
        self.lp_a.reset();
        self.lp_b.reset();
        self.hp_a.reset();
        self.hp_b.reset();
    }

    #[inline]
    fn split(&mut self, l: f64, r: f64) -> ((f64, f64), (f64, f64)) {
        let (ll, lr) = self.lp_a.process(l, r);
        let low = self.lp_b.process(ll, lr);
        let (hl, hr) = self.hp_a.process(l, r);
        let high = self.hp_b.process(hl, hr);
        (low, high)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct CrossoverTree5 {
    split_240: StereoLr4Split,
    split_60: StereoLr4Split,
    split_900: StereoLr4Split,
    split_5000: StereoLr4Split,
    ap_low_900: StereoBiquad,
    ap_low_5000: StereoBiquad,
    ap_hi_60: StereoBiquad,
    ap_b2_5000: StereoBiquad,
}

impl CrossoverTree5 {
    pub fn new(sr: f64) -> Self {
        Self::with_edges(sr, DEFAULT_BAND_EDGES_HZ)
    }

    pub fn with_edges(sr: f64, edges: [f64; 6]) -> Self {
        Self {
            split_240: StereoLr4Split::new(edges[2], sr),
            split_60: StereoLr4Split::new(edges[1], sr),
            split_900: StereoLr4Split::new(edges[3], sr),
            split_5000: StereoLr4Split::new(edges[4], sr),
            ap_low_900: StereoBiquad::new(allpass2_coeffs(edges[3], sr)),
            ap_low_5000: StereoBiquad::new(allpass2_coeffs(edges[4], sr)),
            ap_hi_60: StereoBiquad::new(allpass2_coeffs(edges[1], sr)),
            ap_b2_5000: StereoBiquad::new(allpass2_coeffs(edges[4], sr)),
        }
    }

    pub fn set_edges(&mut self, sr: f64, edges: [f64; 6]) {
        *self = Self::with_edges(sr, edges);
    }

    pub fn reset(&mut self) {
        self.split_240.reset();
        self.split_60.reset();
        self.split_900.reset();
        self.split_5000.reset();
        self.ap_low_900.reset();
        self.ap_low_5000.reset();
        self.ap_hi_60.reset();
        self.ap_b2_5000.reset();
    }

    #[inline]
    pub fn process_masked(&mut self, l: f64, r: f64, mask: u8) -> (f64, f64) {
        let (low_raw, hi_raw) = self.split_240.split(l, r);
        let (low_a_l, low_a_r) = self.ap_low_900.process(low_raw.0, low_raw.1);
        let (low_b_l, low_b_r) = self.ap_low_5000.process(low_a_l, low_a_r);
        let (b0, b1) = self.split_60.split(low_b_l, low_b_r);

        let (hi_a_l, hi_a_r) = self.ap_hi_60.process(hi_raw.0, hi_raw.1);
        let (b2_raw, top) = self.split_900.split(hi_a_l, hi_a_r);
        let b2 = self.ap_b2_5000.process(b2_raw.0, b2_raw.1);
        let (b3, b4) = self.split_5000.split(top.0, top.1);

        let bands = [b0, b1, b2, b3, b4];
        let mut sum_l = 0.0_f64;
        let mut sum_r = 0.0_f64;
        for (idx, &(bl, br)) in bands.iter().enumerate() {
            if (mask & (1 << idx)) != 0 {
                sum_l += bl;
                sum_r += br;
            }
        }
        (sum_l, sum_r)
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct TruePeakDetector {
    l1: f64,
    l2: f64,
    l3: f64,
    r1: f64,
    r2: f64,
    r3: f64,
    p0: f64,
    p1: f64,
    p2: f64,
    p3: f64,
}

impl TruePeakDetector {
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    #[inline]
    pub fn push_and_peak(&mut self, l: f64, r: f64, ceiling: f64) -> f64 {
        let raw_peak = l.abs().max(r.abs());
        let prev_peak = self.l1.abs().max(self.r1.abs());
        let mut peak = raw_peak;
        if raw_peak > ceiling * 0.55 || prev_peak > ceiling * 0.55 {
            let mid_l = (FRAC_1_SQRT_2 * (l + self.l1)).abs();
            let mid_r = (FRAC_1_SQRT_2 * (r + self.r1)).abs();
            let sinc_l = (0.625 * (self.l1 + self.l2) - 0.125 * (l + self.l3)).abs();
            let sinc_r = (0.625 * (self.r1 + self.r2) - 0.125 * (r + self.r3)).abs();
            let step_guard = if raw_peak > ceiling && prev_peak < ceiling * 0.25 {
                raw_peak * SQRT_2
            } else {
                0.0
            };
            peak = peak
                .max(mid_l)
                .max(mid_r)
                .max(sinc_l)
                .max(sinc_r)
                .max(step_guard);
        }
        self.l3 = self.l2;
        self.l2 = self.l1;
        self.l1 = l;
        self.r3 = self.r2;
        self.r2 = self.r1;
        self.r1 = r;

        self.p3 = self.p2;
        self.p2 = self.p1;
        self.p1 = self.p0;
        self.p0 = peak;
        self.p0.max(self.p1).max(self.p2).max(self.p3)
    }
}
