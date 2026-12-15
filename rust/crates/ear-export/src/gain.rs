use crate::error::ExportError;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PeakScanResult {
    pub peak: f32,
    pub has_overload: bool,
    pub total_frames: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OverloadPolicy {
    PromoteFloat32,
    AttenuateToUnity,
    HardClip,
    Cancel,
    Reject,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OverloadResolution {
    pub gain: f32,
    pub promote_float32: bool,
    pub cancelled: bool,
}

pub fn validate_planar_slices(channels: &[&[f32]]) -> Result<usize, ExportError> {
    if channels.is_empty() {
        return Err(ExportError::InvalidLayout(
            "expected at least one channel".to_string(),
        ));
    }
    let frames = channels[0].len();
    for ch in channels.iter().skip(1) {
        if ch.len() != frames {
            return Err(ExportError::InvalidLayout(
                "all channels must have equal frame length".to_string(),
            ));
        }
    }
    Ok(frames)
}

pub fn scan_peak_chunk(channels: &[&[f32]], running_peak: &mut f32) -> Result<usize, ExportError> {
    let frames = validate_planar_slices(channels)?;
    let mut peak = *running_peak;
    for ch in channels {
        for &sample in *ch {
            if !sample.is_finite() {
                return Err(ExportError::NonFiniteSample);
            }
            let mag = sample.abs();
            if mag > peak {
                peak = mag;
            }
        }
    }
    *running_peak = peak;
    Ok(frames)
}

pub fn scan_peak(channels: &[&[f32]]) -> Result<PeakScanResult, ExportError> {
    let mut peak = 0.0f32;
    let total_frames = scan_peak_chunk(channels, &mut peak)?;
    Ok(PeakScanResult {
        peak,
        has_overload: peak > 1.0,
        total_frames,
    })
}

pub fn scan_peak_chunked(
    channels: &[&[f32]],
    chunk_frames: usize,
) -> Result<PeakScanResult, ExportError> {
    let total_frames = validate_planar_slices(channels)?;
    let step = chunk_frames.max(256);
    let mut peak = 0.0f32;
    let mut offset = 0usize;
    let mut view: Vec<&[f32]> = Vec::with_capacity(channels.len());
    while offset < total_frames {
        let end = (offset + step).min(total_frames);
        view.clear();
        for ch in channels {
            view.push(&ch[offset..end]);
        }
        scan_peak_chunk(&view, &mut peak)?;
        offset = end;
    }
    Ok(PeakScanResult {
        peak,
        has_overload: peak > 1.0,
        total_frames,
    })
}

pub fn apply_gain_in_place(channels: &mut [&mut [f32]], gain: f32) -> Result<(), ExportError> {
    if !gain.is_finite() {
        return Err(ExportError::NonFiniteSample);
    }
    if (gain - 1.0).abs() <= f32::EPSILON {
        return Ok(());
    }
    for ch in channels.iter_mut() {
        for sample in ch.iter_mut() {
            *sample *= gain;
        }
    }
    Ok(())
}

fn scale_channel_chunked(channel: &mut [f32], gain: f32, step: usize) {
    for block in channel.chunks_mut(step) {
        for sample in block.iter_mut() {
            *sample *= gain;
        }
    }
}

pub fn apply_gain_chunked_in_place(
    channels: &mut [Vec<f32>],
    gain: f32,
    chunk_frames: usize,
) -> Result<(), ExportError> {
    if !gain.is_finite() {
        return Err(ExportError::NonFiniteSample);
    }
    if channels.is_empty() || (gain - 1.0).abs() <= f32::EPSILON {
        return Ok(());
    }
    let total = channels[0].len();
    for ch in channels.iter().skip(1) {
        if ch.len() != total {
            return Err(ExportError::InvalidLayout(
                "mismatched channel lengths".to_string(),
            ));
        }
    }
    let step = chunk_frames.max(256);
    for ch in channels.iter_mut() {
        scale_channel_chunked(ch, gain, step);
    }
    Ok(())
}

pub fn resolve_overload(
    peak: f32,
    is_float32: bool,
    policy: OverloadPolicy,
) -> Result<OverloadResolution, ExportError> {
    if is_float32 || peak <= 1.0 {
        return Ok(OverloadResolution {
            gain: 1.0,
            promote_float32: false,
            cancelled: false,
        });
    }
    match policy {
        OverloadPolicy::PromoteFloat32 => Ok(OverloadResolution {
            gain: 1.0,
            promote_float32: true,
            cancelled: false,
        }),
        OverloadPolicy::AttenuateToUnity => Ok(OverloadResolution {
            gain: 1.0 / peak,
            promote_float32: false,
            cancelled: false,
        }),
        OverloadPolicy::HardClip => Ok(OverloadResolution {
            gain: 1.0,
            promote_float32: false,
            cancelled: false,
        }),
        OverloadPolicy::Cancel => Ok(OverloadResolution {
            gain: 1.0,
            promote_float32: false,
            cancelled: true,
        }),
        OverloadPolicy::Reject => Err(ExportError::OverloadRequiresAction { peak }),
    }
}
