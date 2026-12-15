use crate::error::ExportError;
use crate::gain::validate_planar_slices;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportChannelMode {
    AsIs,
    MonoMix,
    MonoLeft,
    MonoRight,
    FakeStereo,
}

pub fn resolve_export_channel_mode(
    mode: ExportChannelMode,
    input_channels: usize,
) -> ExportChannelMode {
    if input_channels > 2 {
        ExportChannelMode::AsIs
    } else {
        mode
    }
}

pub fn output_channel_count(mode: ExportChannelMode, input_channels: usize) -> usize {
    match resolve_export_channel_mode(mode, input_channels) {
        ExportChannelMode::AsIs => input_channels,
        ExportChannelMode::MonoMix | ExportChannelMode::MonoLeft | ExportChannelMode::MonoRight => {
            1
        }
        ExportChannelMode::FakeStereo => 2,
    }
}

pub fn apply_channel_mode_chunk(
    input: &[&[f32]],
    mode: ExportChannelMode,
    out: &mut Vec<Vec<f32>>,
) -> Result<usize, ExportError> {
    let frames = validate_planar_slices(input)?;
    let effective = resolve_export_channel_mode(mode, input.len());
    let out_ch = output_channel_count(effective, input.len());
    if out.len() != out_ch {
        *out = vec![vec![0.0; frames]; out_ch];
    } else {
        for ch in out.iter_mut() {
            ch.resize(frames, 0.0);
        }
    }
    match effective {
        ExportChannelMode::AsIs => {
            for (dst, src) in out.iter_mut().zip(input.iter()) {
                dst.copy_from_slice(src);
            }
        }
        ExportChannelMode::MonoMix => {
            let dst = &mut out[0];
            if input.len() == 1 {
                dst.copy_from_slice(input[0]);
            } else {
                let left = input[0];
                let right = input[1];
                for i in 0..frames {
                    dst[i] = 0.5 * (left[i] + right[i]);
                }
            }
        }
        ExportChannelMode::MonoLeft => {
            out[0].copy_from_slice(input[0]);
        }
        ExportChannelMode::MonoRight => {
            let src = if input.len() > 1 { input[1] } else { input[0] };
            out[0].copy_from_slice(src);
        }
        ExportChannelMode::FakeStereo => {
            let (first, rest) = out.split_at_mut(1);
            let dst_l = &mut first[0];
            let dst_r = &mut rest[0];
            if input.len() == 1 {
                dst_l.copy_from_slice(input[0]);
                dst_r.copy_from_slice(input[0]);
            } else {
                let left = input[0];
                let right = input[1];
                for i in 0..frames {
                    let mono = 0.5 * (left[i] + right[i]);
                    dst_l[i] = mono;
                    dst_r[i] = mono;
                }
            }
        }
    }
    Ok(frames)
}

pub fn encode_mid_side_chunk(
    left: &[f32],
    right: &[f32],
    out_mid: &mut [f32],
    out_side: &mut [f32],
) -> Result<usize, ExportError> {
    let n = left.len();
    if right.len() != n || out_mid.len() != n || out_side.len() != n {
        return Err(ExportError::InvalidLayout(
            "mid/side encode buffers must have equal length".to_string(),
        ));
    }
    for i in 0..n {
        let l = left[i];
        let r = right[i];
        out_mid[i] = 0.5 * (l + r);
        out_side[i] = 0.5 * (l - r);
    }
    Ok(n)
}

pub fn decode_mid_side_chunk(
    mid: &[f32],
    side: &[f32],
    out_left: &mut [f32],
    out_right: &mut [f32],
) -> Result<usize, ExportError> {
    let n = mid.len();
    if side.len() != n || out_left.len() != n || out_right.len() != n {
        return Err(ExportError::InvalidLayout(
            "mid/side decode buffers must have equal length".to_string(),
        ));
    }
    for i in 0..n {
        let m = mid[i];
        let s = side[i];
        out_left[i] = m + s;
        out_right[i] = m - s;
    }
    Ok(n)
}

pub fn trim_region_bounds(
    total_frames: usize,
    sample_rate: u32,
    start_sec: f64,
    end_sec: f64,
) -> Result<(usize, usize), ExportError> {
    if sample_rate == 0
        || !start_sec.is_finite()
        || !end_sec.is_finite()
        || start_sec < 0.0
        || end_sec <= start_sec
    {
        return Err(ExportError::InvalidRegion(
            "region bounds must be finite with 0 <= start < end".to_string(),
        ));
    }
    let start_frame = ((start_sec * f64::from(sample_rate)).floor() as usize).min(total_frames);
    let end_frame = ((end_sec * f64::from(sample_rate)).ceil() as usize).min(total_frames);
    if end_frame <= start_frame {
        return Err(ExportError::InvalidRegion(
            "trimmed region is empty".to_string(),
        ));
    }
    Ok((start_frame, end_frame))
}

pub fn slice_region<'a>(
    channels: &[&'a [f32]],
    start_frame: usize,
    end_frame: usize,
) -> Result<Vec<&'a [f32]>, ExportError> {
    let total = validate_planar_slices(channels)?;
    if start_frame >= end_frame || end_frame > total {
        return Err(ExportError::InvalidRegion(
            "frame range out of bounds".to_string(),
        ));
    }
    let mut views = Vec::with_capacity(channels.len());
    for ch in channels {
        views.push(&ch[start_frame..end_frame]);
    }
    Ok(views)
}
