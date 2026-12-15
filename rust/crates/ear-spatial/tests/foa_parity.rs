#![forbid(unsafe_code)]

use std::error::Error;
use std::f64::consts::PI;

use ear_spatial::{
    apply_foa_orientation, canonical_input_map, clamp_pitch_deg, foa_acn_rotation_matrix,
    foa_canonical_taps, foa_orientation_elements, foa_orientation_elements_ypr, foa_stereo_matrix,
    normalization_gains, normalize_yaw_deg, FoaCanonicalAxis, FoaChannelOrder, FoaNormalization,
    FoaStereoProcessor, FOA_CANONICAL_AXES, FOA_N3D_DIRECTION_SCALE,
};

fn assert_near(actual: f32, expected: f32, tol: f32) {
    assert!(
        (actual - expected).abs() <= tol,
        "actual={actual} expected={expected} diff={}",
        (actual - expected).abs()
    );
}

#[test]
fn canonical_mapping_and_normalization_parity() {
    assert_eq!(canonical_input_map(FoaChannelOrder::Wyzx), [0, 1, 2, 3]);
    assert_eq!(canonical_input_map(FoaChannelOrder::Wxyz), [0, 2, 3, 1]);
    assert_eq!(
        FOA_CANONICAL_AXES,
        [
            FoaCanonicalAxis::W,
            FoaCanonicalAxis::Y,
            FoaCanonicalAxis::Z,
            FoaCanonicalAxis::X,
        ]
    );
    let taps = foa_canonical_taps(FoaChannelOrder::Wxyz, FoaNormalization::N3d);
    assert_eq!(taps[0].input_index, 0);
    assert_eq!(taps[1].input_index, 2);
    assert_eq!(taps[2].input_index, 3);
    assert_eq!(taps[3].input_index, 1);
    assert_near(taps[0].gain, 1.0, 1e-6);
    let inv_sqrt3 = (1.0 / 3.0_f64.sqrt()) as f32;
    assert!((FOA_N3D_DIRECTION_SCALE - 1.0 / 3.0_f64.sqrt()).abs() <= 1e-12);
    for tap in &taps[1..] {
        assert_near(tap.gain, inv_sqrt3, 1e-6);
    }
    assert_eq!(
        normalization_gains(FoaNormalization::Sn3d),
        [1.0, 1.0, 1.0, 1.0]
    );
}

#[test]
fn fixed_stereo_decode_parity_with_ts_reference() -> Result<(), Box<dyn Error>> {
    let mat = foa_stereo_matrix();
    assert_eq!(mat[0], [0.5, 0.25, 0.0, 0.25]);
    assert_eq!(mat[1], [0.5, -0.25, 0.0, 0.25]);

    let wxyz_proc = FoaStereoProcessor::new(FoaChannelOrder::Wxyz, FoaNormalization::Sn3d);
    let wyzx_proc = FoaStereoProcessor::new(FoaChannelOrder::Wyzx, FoaNormalization::Sn3d);

    let w = [1.0f32];
    let x = [2.0f32];
    let y = [3.0f32];
    let z = [4.0f32];

    let mut l_wxyz = [0.0f32; 1];
    let mut r_wxyz = [0.0f32; 1];
    wxyz_proc.process_chunk(&[&w, &x, &y, &z], &mut l_wxyz, &mut r_wxyz)?;

    let mut l_wyzx = [0.0f32; 1];
    let mut r_wyzx = [0.0f32; 1];
    wyzx_proc.process_chunk(&[&w, &y, &z, &x], &mut l_wyzx, &mut r_wyzx)?;

    assert_near(l_wxyz[0], 1.75, 1e-6);
    assert_near(r_wxyz[0], 0.25, 1e-6);
    assert_near(l_wyzx[0], l_wxyz[0], 1e-6);
    assert_near(r_wyzx[0], r_wxyz[0], 1e-6);
    Ok(())
}

#[test]
fn orientation_and_ypr_rotation_matrices_parity() {
    assert_eq!(normalize_yaw_deg(-180.0), 180.0);
    assert_eq!(normalize_yaw_deg(181.0), -179.0);
    assert_eq!(normalize_yaw_deg(f64::NAN), 0.0);
    assert_eq!(clamp_pitch_deg(90.0), 87.0);
    assert_eq!(clamp_pitch_deg(-95.0), -87.0);
    assert_eq!(clamp_pitch_deg(f64::INFINITY), 0.0);

    let ident = foa_orientation_elements(0.0, 0.0);
    assert_eq!(
        ident,
        [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]
    );

    let yaw90 = foa_orientation_elements(90.0, 0.0);
    let v = apply_foa_orientation(&yaw90, [1.0, 0.0, 0.0]);
    assert_near(v[0], 0.0, 1e-6);
    assert_near(v[1], 0.0, 1e-6);
    assert_near(v[2], -1.0, 1e-6);

    let p90 = apply_foa_orientation(&foa_orientation_elements(0.0, 90.0), [0.0, 0.0, 1.0]);
    let p87 = apply_foa_orientation(&foa_orientation_elements(0.0, 87.0), [0.0, 0.0, 1.0]);
    assert_eq!(p90, p87);
    assert_near(p90[1], -(87.0 * PI / 180.0).sin() as f32, 1e-6);
    assert_near(p90[2], (87.0 * PI / 180.0).cos() as f32, 1e-6);

    let combined = foa_orientation_elements(35.0, -20.0);
    let ypr_zero_roll = foa_orientation_elements_ypr(35.0, -20.0, 0.0);
    for i in 0..16 {
        assert_near(combined[i], ypr_zero_roll[i], 1e-6);
    }

    let step1 = apply_foa_orientation(&foa_orientation_elements(0.0, -20.0), [0.0, 1.0, 0.0]);
    let expected = apply_foa_orientation(&foa_orientation_elements(35.0, 0.0), step1);
    let actual = apply_foa_orientation(&combined, [0.0, 1.0, 0.0]);
    for i in 0..3 {
        assert_near(actual[i], expected[i], 1e-6);
    }

    let acn = foa_acn_rotation_matrix(37.5, -22.0, 18.25);
    assert_near(acn[0][0], 1.0, 1e-6);
    for r in 0..4 {
        for c in 0..4 {
            let dot = acn[r][0] * acn[c][0]
                + acn[r][1] * acn[c][1]
                + acn[r][2] * acn[c][2]
                + acn[r][3] * acn[c][3];
            let target = if r == c { 1.0 } else { 0.0 };
            assert_near(dot, target, 1e-6);
        }
    }
}

#[test]
fn chunked_streaming_matches_whole_buffer_bit_for_bit() -> Result<(), Box<dyn Error>> {
    let n = 10_000usize;
    let mut ch = vec![vec![0.0f32; n]; 4];
    for i in 0..n {
        let t = i as f32 / 48_000.0;
        ch[0][i] = (2.0 * std::f32::consts::PI * 220.0 * t).sin();
        ch[1][i] = (2.0 * std::f32::consts::PI * 330.0 * t).cos();
        ch[2][i] = (2.0 * std::f32::consts::PI * 440.0 * t).sin() * 0.5;
        ch[3][i] = (2.0 * std::f32::consts::PI * 550.0 * t).cos() * 0.7;
    }
    let refs = [
        ch[0].as_slice(),
        ch[1].as_slice(),
        ch[2].as_slice(),
        ch[3].as_slice(),
    ];
    let proc = FoaStereoProcessor::with_rotation(
        FoaChannelOrder::Wxyz,
        FoaNormalization::N3d,
        42.0,
        -15.0,
        9.0,
    );
    let mut whole_l = vec![0.0f32; n];
    let mut whole_r = vec![0.0f32; n];
    proc.process_chunk(&refs, &mut whole_l, &mut whole_r)?;

    let mut stream_l = Vec::with_capacity(n);
    let mut stream_r = Vec::with_capacity(n);
    proc.process_streaming(&refs, 1_024, |l, r| {
        stream_l.extend_from_slice(l);
        stream_r.extend_from_slice(r);
        Ok(())
    })?;
    assert_eq!(whole_l, stream_l);
    assert_eq!(whole_r, stream_r);
    Ok(())
}
