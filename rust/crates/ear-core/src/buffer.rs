use crate::error::{EarError, EarResult};
use crate::units::{ChannelCount, FrameIndex, SampleRateHz, Seconds};

#[derive(Debug, Clone, PartialEq)]
pub struct PlanarAudioChunk {
    sample_rate: SampleRateHz,
    channels: ChannelCount,
    frame_count: usize,
    start_frame: FrameIndex,
    storage: Vec<f32>,
}

impl PlanarAudioChunk {
    pub fn new_silent(
        sample_rate: SampleRateHz,
        channels: ChannelCount,
        frame_count: usize,
        start_frame: FrameIndex,
    ) -> EarResult<Self> {
        let total = channels
            .as_usize()
            .checked_mul(frame_count)
            .ok_or_else(|| EarError::InvalidRange {
                field: "frame_count",
                detail: "channel_count * frame_count overflow".to_string(),
            })?;
        Ok(Self {
            sample_rate,
            channels,
            frame_count,
            start_frame,
            storage: vec![0.0_f32; total],
        })
    }

    pub fn from_planar_slices(
        sample_rate: SampleRateHz,
        slices: &[&[f32]],
        start_frame: FrameIndex,
    ) -> EarResult<Self> {
        if slices.is_empty() {
            return Err(EarError::EmptyInput);
        }
        let ch_u16 = u16::try_from(slices.len())
            .map_err(|_| EarError::InvalidChannelCount { value: u16::MAX })?;
        let channels = ChannelCount::new(ch_u16)?;
        let frame_count = slices[0].len();
        for (idx, ch) in slices.iter().enumerate() {
            if ch.len() != frame_count {
                return Err(EarError::ChannelLengthMismatch {
                    channel: idx,
                    expected: frame_count,
                    actual: ch.len(),
                });
            }
        }
        let total = channels
            .as_usize()
            .checked_mul(frame_count)
            .ok_or_else(|| EarError::InvalidRange {
                field: "frame_count",
                detail: "channel_count * frame_count overflow".to_string(),
            })?;
        let mut storage = Vec::with_capacity(total);
        for ch in slices {
            storage.extend_from_slice(ch);
        }
        Ok(Self {
            sample_rate,
            channels,
            frame_count,
            start_frame,
            storage,
        })
    }

    pub fn from_interleaved(
        sample_rate: SampleRateHz,
        channels: ChannelCount,
        interleaved: &[f32],
        start_frame: FrameIndex,
    ) -> EarResult<Self> {
        let ch_count = channels.as_usize();
        if !interleaved.len().is_multiple_of(ch_count) {
            return Err(EarError::BufferLengthMismatch {
                expected: (interleaved.len() / ch_count) * ch_count,
                actual: interleaved.len(),
            });
        }
        let frame_count = interleaved.len() / ch_count;
        let mut chunk = Self::new_silent(sample_rate, channels, frame_count, start_frame)?;
        chunk.write_from_interleaved(interleaved, start_frame)?;
        Ok(chunk)
    }

    pub fn write_from_interleaved(
        &mut self,
        interleaved: &[f32],
        start_frame: FrameIndex,
    ) -> EarResult<()> {
        let ch_count = self.channels.as_usize();
        if !interleaved.len().is_multiple_of(ch_count) {
            return Err(EarError::BufferLengthMismatch {
                expected: (interleaved.len() / ch_count) * ch_count,
                actual: interleaved.len(),
            });
        }
        let frame_count = interleaved.len() / ch_count;
        let total = ch_count * frame_count;
        if self.storage.len() != total {
            self.storage.resize(total, 0.0);
        }
        self.frame_count = frame_count;
        self.start_frame = start_frame;
        for (frame_idx, frame) in interleaved.chunks_exact(ch_count).enumerate() {
            for (ch_idx, &sample) in frame.iter().enumerate() {
                self.storage[ch_idx * frame_count + frame_idx] = sample;
            }
        }
        Ok(())
    }

    pub const fn sample_rate(&self) -> SampleRateHz {
        self.sample_rate
    }

    pub const fn channel_count(&self) -> ChannelCount {
        self.channels
    }

    pub const fn frame_count(&self) -> usize {
        self.frame_count
    }

    pub const fn start_frame(&self) -> FrameIndex {
        self.start_frame
    }

    pub fn duration(&self) -> EarResult<Seconds> {
        self.sample_rate
            .frames_to_seconds(FrameIndex::new(self.frame_count as u64))
    }

    pub fn channel(&self, index: usize) -> EarResult<&[f32]> {
        let count = self.channels.as_usize();
        if index >= count {
            return Err(EarError::ChannelOutOfBounds {
                index,
                channel_count: count,
            });
        }
        let start = index * self.frame_count;
        Ok(&self.storage[start..start + self.frame_count])
    }

    pub fn channel_mut(&mut self, index: usize) -> EarResult<&mut [f32]> {
        let count = self.channels.as_usize();
        if index >= count {
            return Err(EarError::ChannelOutOfBounds {
                index,
                channel_count: count,
            });
        }
        let start = index * self.frame_count;
        Ok(&mut self.storage[start..start + self.frame_count])
    }

    pub fn validate_finite(&self) -> EarResult<()> {
        if self.storage.iter().all(|sample| sample.is_finite()) {
            return Ok(());
        }
        Err(EarError::NonFiniteValue { field: "pcm" })
    }

    pub fn as_view(&self) -> AudioChunkView<'_> {
        AudioChunkView {
            sample_rate: self.sample_rate,
            channels: self.channels,
            start_frame: self.start_frame,
            frame_offset: 0,
            frame_count: self.frame_count,
            backing: PlanarBacking::Contiguous {
                storage: &self.storage,
                channel_stride: self.frame_count,
            },
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum PlanarBacking<'a> {
    Contiguous {
        storage: &'a [f32],
        channel_stride: usize,
    },
    Slices(&'a [&'a [f32]]),
}

#[derive(Debug, Clone, Copy)]
pub struct AudioChunkView<'a> {
    sample_rate: SampleRateHz,
    channels: ChannelCount,
    start_frame: FrameIndex,
    frame_offset: usize,
    frame_count: usize,
    backing: PlanarBacking<'a>,
}

impl<'a> AudioChunkView<'a> {
    pub fn from_channel_slices(
        sample_rate: SampleRateHz,
        slices: &'a [&'a [f32]],
        start_frame: FrameIndex,
    ) -> EarResult<Self> {
        if slices.is_empty() {
            return Err(EarError::EmptyInput);
        }
        let ch_u16 = u16::try_from(slices.len())
            .map_err(|_| EarError::InvalidChannelCount { value: u16::MAX })?;
        let channels = ChannelCount::new(ch_u16)?;
        let frame_count = slices[0].len();
        for (idx, ch) in slices.iter().enumerate() {
            if ch.len() != frame_count {
                return Err(EarError::ChannelLengthMismatch {
                    channel: idx,
                    expected: frame_count,
                    actual: ch.len(),
                });
            }
        }
        Ok(Self {
            sample_rate,
            channels,
            start_frame,
            frame_offset: 0,
            frame_count,
            backing: PlanarBacking::Slices(slices),
        })
    }

    pub const fn sample_rate(&self) -> SampleRateHz {
        self.sample_rate
    }

    pub const fn channel_count(&self) -> ChannelCount {
        self.channels
    }

    pub const fn frame_count(&self) -> usize {
        self.frame_count
    }

    pub const fn start_frame(&self) -> FrameIndex {
        self.start_frame
    }

    pub fn duration(&self) -> EarResult<Seconds> {
        self.sample_rate
            .frames_to_seconds(FrameIndex::new(self.frame_count as u64))
    }

    pub fn channel(&self, index: usize) -> EarResult<&'a [f32]> {
        let count = self.channels.as_usize();
        if index >= count {
            return Err(EarError::ChannelOutOfBounds {
                index,
                channel_count: count,
            });
        }
        match self.backing {
            PlanarBacking::Contiguous {
                storage,
                channel_stride,
            } => {
                let start = index * channel_stride + self.frame_offset;
                Ok(&storage[start..start + self.frame_count])
            }
            PlanarBacking::Slices(slices) => {
                let start = self.frame_offset;
                Ok(&slices[index][start..start + self.frame_count])
            }
        }
    }

    pub fn sub_slice(&self, offset: usize, len: usize) -> EarResult<Self> {
        let end = offset
            .checked_add(len)
            .ok_or_else(|| EarError::InvalidRange {
                field: "sub_slice",
                detail: "offset + len overflow".to_string(),
            })?;
        if end > self.frame_count {
            return Err(EarError::InvalidRange {
                field: "sub_slice",
                detail: format!("range {offset}..{end} exceeds {}", self.frame_count),
            });
        }
        Ok(Self {
            sample_rate: self.sample_rate,
            channels: self.channels,
            start_frame: self.start_frame.saturating_add(offset as u64),
            frame_offset: self.frame_offset + offset,
            frame_count: len,
            backing: self.backing,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interleaved_deinterleaves_and_sub_slices() -> EarResult<()> {
        let sr = SampleRateHz::new(48_000)?;
        let interleaved = [1.0, -1.0, 2.0, -2.0, 3.0, -3.0, 4.0, -4.0];
        let chunk = PlanarAudioChunk::from_interleaved(
            sr,
            ChannelCount::STEREO,
            &interleaved,
            FrameIndex::new(100),
        )?;
        assert_eq!(chunk.frame_count(), 4);
        assert_eq!(chunk.channel(0)?, &[1.0, 2.0, 3.0, 4.0]);
        assert_eq!(chunk.channel(1)?, &[-1.0, -2.0, -3.0, -4.0]);
        chunk.validate_finite()?;

        let view = chunk.as_view().sub_slice(1, 2)?;
        assert_eq!(view.start_frame(), FrameIndex::new(101));
        assert_eq!(view.channel(0)?, &[2.0, 3.0]);
        assert_eq!(view.channel(1)?, &[-2.0, -3.0]);
        Ok(())
    }

    #[test]
    fn rejects_mismatched_channel_lengths_and_non_finite() -> EarResult<()> {
        let sr = SampleRateHz::new(44_100)?;
        let a = [0.0_f32; 4];
        let b = [0.0_f32; 3];
        assert!(PlanarAudioChunk::from_planar_slices(sr, &[&a, &b], FrameIndex::ZERO).is_err());

        let bad = [0.0_f32, f32::NAN];
        let chunk = PlanarAudioChunk::from_planar_slices(sr, &[&bad], FrameIndex::ZERO)?;
        assert!(chunk.validate_finite().is_err());
        Ok(())
    }
}
