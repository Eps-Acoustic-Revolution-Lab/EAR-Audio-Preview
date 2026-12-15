use std::f64::consts::PI;

use crate::error::SpatialError;

pub const FOA_YAW_LIMIT_DEG: f64 = 180.0;
pub const FOA_PITCH_LIMIT_DEG: f64 = 87.0;
pub const FOA_STEREO_FLOOR_GAIN: f32 = 0.5;
pub const FOA_STEREO_DIRECTION_GAIN: f32 = 0.25;
pub const FOA_MONITOR_FADE_SECONDS: f64 = 0.01;
pub const FOA_N3D_DIRECTION_SCALE: f64 = 0.577_350_269_189_625_7;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FoaChannelOrder {
    Wyzx,
    Wxyz,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FoaNormalization {
    Sn3d,
    N3d,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FoaCanonicalAxis {
    W,
    Y,
    Z,
    X,
}

pub const FOA_CANONICAL_AXES: [FoaCanonicalAxis; 4] = [
    FoaCanonicalAxis::W,
    FoaCanonicalAxis::Y,
    FoaCanonicalAxis::Z,
    FoaCanonicalAxis::X,
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FoaCanonicalTap {
    pub axis: FoaCanonicalAxis,
    pub input_index: usize,
    pub gain: f32,
}

pub fn normalize_yaw_deg(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    let wrapped = (((value + FOA_YAW_LIMIT_DEG) % 360.0) + 360.0) % 360.0 - FOA_YAW_LIMIT_DEG;
    if wrapped == -FOA_YAW_LIMIT_DEG {
        FOA_YAW_LIMIT_DEG
    } else {
        wrapped
    }
}

pub fn clamp_pitch_deg(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    value.clamp(-FOA_PITCH_LIMIT_DEG, FOA_PITCH_LIMIT_DEG)
}

pub fn normalize_roll_deg(value: f64) -> f64 {
    normalize_yaw_deg(value)
}

pub fn canonical_input_map(order: FoaChannelOrder) -> [usize; 4] {
    match order {
        FoaChannelOrder::Wyzx => [0, 1, 2, 3],
        FoaChannelOrder::Wxyz => [0, 2, 3, 1],
    }
}

pub fn normalization_gains(normalization: FoaNormalization) -> [f32; 4] {
    match normalization {
        FoaNormalization::Sn3d => [1.0, 1.0, 1.0, 1.0],
        FoaNormalization::N3d => {
            let dir = (1.0 / 3.0_f64.sqrt()) as f32;
            [1.0, dir, dir, dir]
        }
    }
}

pub fn foa_canonical_taps(
    order: FoaChannelOrder,
    normalization: FoaNormalization,
) -> [FoaCanonicalTap; 4] {
    let map = canonical_input_map(order);
    let gains = normalization_gains(normalization);
    [
        FoaCanonicalTap {
            axis: FOA_CANONICAL_AXES[0],
            input_index: map[0],
            gain: gains[0],
        },
        FoaCanonicalTap {
            axis: FOA_CANONICAL_AXES[1],
            input_index: map[1],
            gain: gains[1],
        },
        FoaCanonicalTap {
            axis: FOA_CANONICAL_AXES[2],
            input_index: map[2],
            gain: gains[2],
        },
        FoaCanonicalTap {
            axis: FOA_CANONICAL_AXES[3],
            input_index: map[3],
            gain: gains[3],
        },
    ]
}

pub fn foa_stereo_matrix() -> [[f32; 4]; 2] {
    [
        [
            FOA_STEREO_FLOOR_GAIN,
            FOA_STEREO_DIRECTION_GAIN,
            0.0,
            FOA_STEREO_DIRECTION_GAIN,
        ],
        [
            FOA_STEREO_FLOOR_GAIN,
            -FOA_STEREO_DIRECTION_GAIN,
            0.0,
            FOA_STEREO_DIRECTION_GAIN,
        ],
    ]
}

fn degrees_to_radians(deg: f64) -> f64 {
    deg * PI / 180.0
}

pub fn foa_orientation_elements(yaw_deg: f64, pitch_deg: f64) -> [f32; 16] {
    let yaw = degrees_to_radians(normalize_yaw_deg(yaw_deg));
    let pitch = degrees_to_radians(clamp_pitch_deg(pitch_deg));
    let cy = yaw.cos();
    let sy = yaw.sin();
    let cp = pitch.cos();
    let sp = pitch.sin();
    [
        cy as f32,
        0.0,
        (-sy) as f32,
        0.0,
        (sy * sp) as f32,
        cp as f32,
        (cy * sp) as f32,
        0.0,
        (sy * cp) as f32,
        (-sp) as f32,
        (cy * cp) as f32,
        0.0,
        0.0,
        0.0,
        0.0,
        1.0,
    ]
}

pub fn foa_orientation_elements_ypr(yaw_deg: f64, pitch_deg: f64, roll_deg: f64) -> [f32; 16] {
    let yaw = degrees_to_radians(normalize_yaw_deg(yaw_deg));
    let pitch = degrees_to_radians(clamp_pitch_deg(pitch_deg));
    let roll = degrees_to_radians(normalize_roll_deg(roll_deg));
    let cy = yaw.cos();
    let sy = yaw.sin();
    let cp = pitch.cos();
    let sp = pitch.sin();
    let cr = roll.cos();
    let sr = roll.sin();

    let m00 = cy * cr + sy * sp * sr;
    let m01 = -cy * sr + sy * sp * cr;
    let m02 = sy * cp;
    let m10 = cp * sr;
    let m11 = cp * cr;
    let m12 = -sp;
    let m20 = -sy * cr + cy * sp * sr;
    let m21 = sy * sr + cy * sp * cr;
    let m22 = cy * cp;

    [
        m00 as f32, m10 as f32, m20 as f32, 0.0, m01 as f32, m11 as f32, m21 as f32, 0.0,
        m02 as f32, m12 as f32, m22 as f32, 0.0, 0.0, 0.0, 0.0, 1.0,
    ]
}

pub fn apply_foa_orientation(elements: &[f32; 16], vector: [f32; 3]) -> [f32; 3] {
    let [x, y, z] = vector;
    [
        elements[0] * x + elements[4] * y + elements[8] * z,
        elements[1] * x + elements[5] * y + elements[9] * z,
        elements[2] * x + elements[6] * y + elements[10] * z,
    ]
}

pub fn foa_acn_rotation_matrix(yaw_deg: f64, pitch_deg: f64, roll_deg: f64) -> [[f32; 4]; 4] {
    let yaw = degrees_to_radians(normalize_yaw_deg(yaw_deg));
    let pitch = degrees_to_radians(clamp_pitch_deg(pitch_deg));
    let roll = degrees_to_radians(normalize_roll_deg(roll_deg));
    let cy = yaw.cos();
    let sy = yaw.sin();
    let cp = pitch.cos();
    let sp = pitch.sin();
    let cr = roll.cos();
    let sr = roll.sin();

    let r_xx = cy * cp;
    let r_xy = cy * sp * sr - sy * cr;
    let r_xz = cy * sp * cr + sy * sr;

    let r_yx = sy * cp;
    let r_yy = sy * sp * sr + cy * cr;
    let r_yz = sy * sp * cr - cy * sr;

    let r_zx = -sp;
    let r_zy = cp * sr;
    let r_zz = cp * cr;

    [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, r_yy as f32, r_yz as f32, r_yx as f32],
        [0.0, r_zy as f32, r_zz as f32, r_zx as f32],
        [0.0, r_xy as f32, r_xz as f32, r_xx as f32],
    ]
}

#[derive(Debug, Clone, Copy)]
pub struct FoaStereoProcessor {
    left_weights: [f32; 4],
    right_weights: [f32; 4],
}

impl FoaStereoProcessor {
    pub fn new(order: FoaChannelOrder, normalization: FoaNormalization) -> Self {
        Self::with_rotation(order, normalization, 0.0, 0.0, 0.0)
    }

    pub fn with_rotation(
        order: FoaChannelOrder,
        normalization: FoaNormalization,
        yaw_deg: f64,
        pitch_deg: f64,
        roll_deg: f64,
    ) -> Self {
        let decode = foa_stereo_matrix();
        let rot = foa_acn_rotation_matrix(yaw_deg, pitch_deg, roll_deg);
        let taps = foa_canonical_taps(order, normalization);

        let mut canonical_left = [0.0f32; 4];
        let mut canonical_right = [0.0f32; 4];
        for col in 0..4 {
            let mut sum_l = 0.0f32;
            let mut sum_r = 0.0f32;
            for k in 0..4 {
                sum_l += decode[0][k] * rot[k][col];
                sum_r += decode[1][k] * rot[k][col];
            }
            canonical_left[col] = sum_l;
            canonical_right[col] = sum_r;
        }

        let mut left_weights = [0.0f32; 4];
        let mut right_weights = [0.0f32; 4];
        for (canonical_idx, tap) in taps.iter().enumerate() {
            left_weights[tap.input_index] += canonical_left[canonical_idx] * tap.gain;
            right_weights[tap.input_index] += canonical_right[canonical_idx] * tap.gain;
        }

        Self {
            left_weights,
            right_weights,
        }
    }

    pub fn left_weights(&self) -> [f32; 4] {
        self.left_weights
    }

    pub fn right_weights(&self) -> [f32; 4] {
        self.right_weights
    }

    pub fn process_chunk(
        &self,
        input: &[&[f32]; 4],
        left_out: &mut [f32],
        right_out: &mut [f32],
    ) -> Result<usize, SpatialError> {
        let frames = input[0].len();
        if input[1].len() != frames
            || input[2].len() != frames
            || input[3].len() != frames
            || left_out.len() < frames
            || right_out.len() < frames
        {
            return Err(SpatialError::MismatchedLengths);
        }
        let [lw0, lw1, lw2, lw3] = self.left_weights;
        let [rw0, rw1, rw2, rw3] = self.right_weights;
        let c0 = input[0];
        let c1 = input[1];
        let c2 = input[2];
        let c3 = input[3];
        for i in 0..frames {
            let s0 = c0[i];
            let s1 = c1[i];
            let s2 = c2[i];
            let s3 = c3[i];
            left_out[i] = lw0 * s0 + lw1 * s1 + lw2 * s2 + lw3 * s3;
            right_out[i] = rw0 * s0 + rw1 * s1 + rw2 * s2 + rw3 * s3;
        }
        Ok(frames)
    }

    pub fn process_streaming<F>(
        &self,
        input: &[&[f32]; 4],
        chunk_frames: usize,
        mut on_chunk: F,
    ) -> Result<usize, SpatialError>
    where
        F: FnMut(&[f32], &[f32]) -> Result<(), SpatialError>,
    {
        if chunk_frames == 0 {
            return Err(SpatialError::InvalidChunkSize);
        }
        let total = input[0].len();
        if input[1].len() != total || input[2].len() != total || input[3].len() != total {
            return Err(SpatialError::MismatchedLengths);
        }
        let mut left_buf = vec![0.0f32; chunk_frames];
        let mut right_buf = vec![0.0f32; chunk_frames];
        let mut offset = 0usize;
        while offset < total {
            let end = (offset + chunk_frames).min(total);
            let len = end - offset;
            let slice = [
                &input[0][offset..end],
                &input[1][offset..end],
                &input[2][offset..end],
                &input[3][offset..end],
            ];
            self.process_chunk(&slice, &mut left_buf[..len], &mut right_buf[..len])?;
            on_chunk(&left_buf[..len], &right_buf[..len])?;
            offset = end;
        }
        Ok(total)
    }
}
