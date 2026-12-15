use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use crate::biquad::BiquadCoeffs;
use crate::error::DspError;

const IEC_F1_SQ: f64 = 20.598997 * 20.598997;
const IEC_F2_SQ: f64 = 107.65265 * 107.65265;
const IEC_F3_SQ: f64 = 737.86223 * 737.86223;
const IEC_F4_SQ: f64 = 12194.217 * 12194.217;
const IEC_B_MID_SQ: f64 = 158.5 * 158.5;

const APPROX_F1_SQ: f64 = 20.6 * 20.6;
const APPROX_F2_SQ: f64 = 107.7 * 107.7;
const APPROX_F3_SQ: f64 = 737.9 * 737.9;
const APPROX_F4_SQ: f64 = 12194.0 * 12194.0;

const K_SHELF_DB: f64 = 3.999843853973347;
const K_SHELF_F0: f64 = 1681.974450955533;
const K_SHELF_Q: f64 = 0.7071752369554196;
const K_SHELF_VB_EXP: f64 = 0.4996667741545416;

const K_HP_F0: f64 = 38.13547087602444;
const K_HP_Q: f64 = 0.5003270373238773;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WeightingKind {
    Z,
    A,
    B,
    C,
    K,
}

fn raw_iec_gain(hz: f64, kind: WeightingKind) -> f64 {
    let f2 = hz * hz;
    let common = (IEC_F4_SQ * f2) / ((f2 + IEC_F1_SQ) * (f2 + IEC_F4_SQ));
    match kind {
        WeightingKind::A => (common * f2) / ((f2 + IEC_F2_SQ) * (f2 + IEC_F3_SQ)).sqrt(),
        WeightingKind::B => (common * hz) / (f2 + IEC_B_MID_SQ).sqrt(),
        WeightingKind::C => common,
        WeightingKind::Z => 1.0,
        WeightingKind::K => 10.0_f64.powf(k_weighting_analog_db(hz) / 20.0),
    }
}

pub fn weighting_gain_linear(hz: f64, kind: WeightingKind) -> f64 {
    if matches!(kind, WeightingKind::Z) {
        return 1.0;
    }
    if !hz.is_finite() || hz <= 0.0 {
        return 0.0;
    }
    if matches!(kind, WeightingKind::K) {
        return 10.0_f64.powf(k_weighting_analog_db(hz) / 20.0);
    }
    raw_iec_gain(hz, kind) / raw_iec_gain(1000.0, kind)
}

pub fn a_weighting_db(hz: f64) -> f64 {
    if !hz.is_finite() || hz <= 0.0 {
        return -120.0;
    }
    let gain = weighting_gain_linear(hz, WeightingKind::A);
    20.0 * gain.max(1e-12).log10()
}

pub fn a_weighting_approx_db(hz: f64) -> f64 {
    if !hz.is_finite() || hz <= 0.0 {
        return -120.0;
    }
    let f2 = hz * hz;
    let ratio = (APPROX_F4_SQ * f2 * f2)
        / ((f2 + APPROX_F1_SQ)
            * ((f2 + APPROX_F2_SQ) * (f2 + APPROX_F3_SQ)).sqrt()
            * (f2 + APPROX_F4_SQ));
    20.0 * ratio.max(1e-12).log10() + 2.0
}

pub fn k_weighting_biquads(sample_rate_hz: f64) -> Result<[BiquadCoeffs; 2], DspError> {
    if !sample_rate_hz.is_finite() || sample_rate_hz <= 0.0 {
        return Err(DspError::InvalidSampleRate(sample_rate_hz));
    }

    let k1 = (PI * K_SHELF_F0 / sample_rate_hz).tan();
    let vh = 10.0_f64.powf(K_SHELF_DB / 20.0);
    let vb = vh.powf(K_SHELF_VB_EXP);
    let a0_1 = 1.0 + k1 / K_SHELF_Q + k1 * k1;
    let stage1 = BiquadCoeffs {
        b0: (vh + vb * k1 / K_SHELF_Q + k1 * k1) / a0_1,
        b1: 2.0 * (k1 * k1 - vh) / a0_1,
        b2: (vh - vb * k1 / K_SHELF_Q + k1 * k1) / a0_1,
        a1: 2.0 * (k1 * k1 - 1.0) / a0_1,
        a2: (1.0 - k1 / K_SHELF_Q + k1 * k1) / a0_1,
    };

    let k2 = (PI * K_HP_F0 / sample_rate_hz).tan();
    let a0_2 = 1.0 + k2 / K_HP_Q + k2 * k2;
    let stage2 = BiquadCoeffs {
        b0: 1.0,
        b1: -2.0,
        b2: 1.0,
        a1: 2.0 * (k2 * k2 - 1.0) / a0_2,
        a2: (1.0 - k2 / K_HP_Q + k2 * k2) / a0_2,
    };

    Ok([stage1, stage2])
}

pub fn k_weighting_magnitude_db(hz: f64, sample_rate_hz: f64) -> Result<f64, DspError> {
    if !hz.is_finite() || hz <= 0.0 {
        return Ok(-120.0);
    }
    let [stage1, stage2] = k_weighting_biquads(sample_rate_hz)?;
    let mag_sq =
        stage1.magnitude_squared(hz, sample_rate_hz) * stage2.magnitude_squared(hz, sample_rate_hz);
    Ok(10.0 * mag_sq.max(1e-30).log10())
}

pub fn k_weighting_analog_db(hz: f64) -> f64 {
    if !hz.is_finite() || hz <= 0.0 {
        return -120.0;
    }
    let vh = 10.0_f64.powf(K_SHELF_DB / 20.0);
    let vb = vh.powf(K_SHELF_VB_EXP);
    let w1 = hz / K_SHELF_F0;
    let w1_sq = w1 * w1;
    let num1 = (1.0 - vh * w1_sq) * (1.0 - vh * w1_sq) + (vb * w1 / K_SHELF_Q).powi(2);
    let den1 = (1.0 - w1_sq) * (1.0 - w1_sq) + (w1 / K_SHELF_Q).powi(2);

    let w2 = hz / K_HP_F0;
    let w2_sq = w2 * w2;
    let num2 = w2_sq * w2_sq;
    let den2 = (1.0 - w2_sq) * (1.0 - w2_sq) + (w2 / K_HP_Q).powi(2);

    10.0 * ((num1 / den1) * (num2 / den2)).max(1e-30).log10()
}

pub fn weighting_db(hz: f64, kind: WeightingKind, sample_rate_hz: f64) -> Result<f64, DspError> {
    match kind {
        WeightingKind::Z => Ok(0.0),
        WeightingKind::A => Ok(a_weighting_db(hz)),
        WeightingKind::B | WeightingKind::C => {
            if !hz.is_finite() || hz <= 0.0 {
                return Ok(-120.0);
            }
            let gain = weighting_gain_linear(hz, kind);
            Ok(20.0 * gain.max(1e-12).log10())
        }
        WeightingKind::K => k_weighting_magnitude_db(hz, sample_rate_hz),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iec_a_weighting_reference_points() {
        let exact_refs = [
            (20.0, -50.390_429_476_811),
            (100.0, -19.142_776_944_083),
            (1000.0, 0.0),
            (2000.0, 1.201_402_206_174),
            (10000.0, -2.491_786_731_457),
            (20000.0, -9.346_912_145_602),
        ];
        for (hz, expected_db) in exact_refs {
            assert!((a_weighting_db(hz) - expected_db).abs() <= 1e-6);
        }

        let approx_refs = [
            (20.0, -50.394_656_885_439),
            (100.0, -19.144_954_291_318),
            (1000.0, 0.000_141_527_695),
            (2000.0, 1.201_674_176_078),
            (10000.0, -2.491_569_424_607),
            (20000.0, -9.346_793_759_482),
        ];
        for (hz, expected_db) in approx_refs {
            assert!((a_weighting_approx_db(hz) - expected_db).abs() <= 1e-6);
        }
    }

    #[test]
    fn bs1770_48khz_coefficients_match_standard_exact() -> Result<(), DspError> {
        let [s1, s2] = k_weighting_biquads(48000.0)?;
        assert!((s1.b0 - 1.53512485958697).abs() < 1e-12);
        assert!((s1.b1 - (-2.69169618940638)).abs() < 1e-12);
        assert!((s1.b2 - 1.19839281085285).abs() < 1e-12);
        assert!((s1.a1 - (-1.69065929318241)).abs() < 1e-12);
        assert!((s1.a2 - 0.73248077421585).abs() < 1e-12);

        assert!((s2.b0 - 1.0).abs() < 1e-12);
        assert!((s2.b1 - (-2.0)).abs() < 1e-12);
        assert!((s2.b2 - 1.0).abs() < 1e-12);
        assert!((s2.a1 - (-1.99004745483398)).abs() < 1e-12);
        assert!((s2.a2 - 0.99007225036621).abs() < 1e-12);

        let k_refs = [
            (20.0, -13.275_367_792_207),
            (100.0, -1.133_498_092_690),
            (1000.0, 0.697_704_396_090),
            (2000.0, 3.071_256_955_416),
            (10000.0, 4.041_882_222_570),
            (20000.0, 4.043_114_183_615),
        ];
        for (hz, expected_db) in k_refs {
            let actual = k_weighting_magnitude_db(hz, 48000.0)?;
            assert!((actual - expected_db).abs() <= 1e-6);
        }
        Ok(())
    }
}
