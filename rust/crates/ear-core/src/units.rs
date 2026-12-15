use serde::{Deserialize, Serialize};

use crate::error::{EarError, EarResult};

pub const MIN_SAMPLE_RATE_HZ: u32 = 1;
pub const MAX_SAMPLE_RATE_HZ: u32 = 768_000;
pub const MAX_CHANNEL_COUNT: u16 = 64;
pub const DBFS_SILENCE_FLOOR: f32 = -120.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SampleRateHz(u32);

impl SampleRateHz {
    pub fn new(hz: u32) -> EarResult<Self> {
        if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&hz) {
            return Err(EarError::InvalidSampleRate { value: hz });
        }
        Ok(Self(hz))
    }

    pub const fn as_u32(self) -> u32 {
        self.0
    }

    pub const fn as_f32(self) -> f32 {
        self.0 as f32
    }

    pub const fn as_f64(self) -> f64 {
        self.0 as f64
    }

    pub const fn nyquist_hz(self) -> f64 {
        (self.0 as f64) * 0.5
    }

    pub fn seconds_to_frames(self, seconds: Seconds) -> FrameIndex {
        let raw = (seconds.as_f64() * self.as_f64()).round();
        FrameIndex::new(raw.max(0.0) as u64)
    }

    pub fn frames_to_seconds(self, frames: FrameIndex) -> EarResult<Seconds> {
        Seconds::new((frames.as_u64() as f64) / self.as_f64())
    }
}

#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
#[serde(transparent)]
pub struct FrameIndex(u64);

impl FrameIndex {
    pub const ZERO: Self = Self(0);

    pub const fn new(index: u64) -> Self {
        Self(index)
    }

    pub const fn as_u64(self) -> u64 {
        self.0
    }

    pub fn as_usize(self) -> EarResult<usize> {
        usize::try_from(self.0).map_err(|_| EarError::InvalidRange {
            field: "frame_index",
            detail: format!("{} exceeds usize::MAX", self.0),
        })
    }

    pub const fn saturating_add(self, frames: u64) -> Self {
        Self(self.0.saturating_add(frames))
    }

    pub const fn saturating_sub(self, frames: u64) -> Self {
        Self(self.0.saturating_sub(frames))
    }

    pub fn checked_add(self, frames: u64) -> Option<Self> {
        self.0.checked_add(frames).map(Self)
    }

    pub fn to_seconds(self, sample_rate: SampleRateHz) -> EarResult<Seconds> {
        sample_rate.frames_to_seconds(self)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(transparent)]
pub struct DbFs(f32);

impl DbFs {
    pub const ZERO: Self = Self(0.0);
    pub const SILENCE: Self = Self(DBFS_SILENCE_FLOOR);

    pub fn new(db: f32) -> EarResult<Self> {
        if !db.is_finite() {
            return Err(EarError::NonFiniteValue { field: "dbfs" });
        }
        Ok(Self(db))
    }

    pub fn from_linear(linear: GainLinear) -> Self {
        let value = linear.as_f32();
        if value <= 0.0 {
            return Self::SILENCE;
        }
        let db = 20.0 * value.log10();
        Self(db.max(DBFS_SILENCE_FLOOR))
    }

    pub fn to_linear(self) -> EarResult<GainLinear> {
        let linear = 10.0_f32.powf(self.0 / 20.0);
        GainLinear::new(linear)
    }

    pub const fn as_f32(self) -> f32 {
        self.0
    }

    pub fn clamped(self, min_db: Self, max_db: Self) -> Self {
        Self(self.0.clamp(min_db.0, max_db.0))
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Seconds(f64);

impl Seconds {
    pub const ZERO: Self = Self(0.0);

    pub fn new(value: f64) -> EarResult<Self> {
        if !value.is_finite() {
            return Err(EarError::NonFiniteValue { field: "seconds" });
        }
        if value < 0.0 {
            return Err(EarError::InvalidRange {
                field: "seconds",
                detail: format!("{value} must be non-negative"),
            });
        }
        Ok(Self(value))
    }

    pub const fn as_f64(self) -> f64 {
        self.0
    }

    pub const fn as_f32(self) -> f32 {
        self.0 as f32
    }

    pub fn to_frames(self, sample_rate: SampleRateHz) -> FrameIndex {
        sample_rate.seconds_to_frames(self)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(transparent)]
pub struct GainLinear(f32);

impl GainLinear {
    pub const ZERO: Self = Self(0.0);
    pub const UNITY: Self = Self(1.0);

    pub fn new(value: f32) -> EarResult<Self> {
        if !value.is_finite() {
            return Err(EarError::NonFiniteValue {
                field: "gain_linear",
            });
        }
        if value < 0.0 {
            return Err(EarError::InvalidRange {
                field: "gain_linear",
                detail: format!("{value} must be non-negative"),
            });
        }
        Ok(Self(value))
    }

    pub fn from_db(db: DbFs) -> EarResult<Self> {
        db.to_linear()
    }

    pub fn to_db(self) -> DbFs {
        DbFs::from_linear(self)
    }

    pub const fn as_f32(self) -> f32 {
        self.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ChannelCount(u16);

impl ChannelCount {
    pub const MONO: Self = Self(1);
    pub const STEREO: Self = Self(2);
    pub const FOA: Self = Self(4);

    pub fn new(channels: u16) -> EarResult<Self> {
        if channels == 0 || channels > MAX_CHANNEL_COUNT {
            return Err(EarError::InvalidChannelCount { value: channels });
        }
        Ok(Self(channels))
    }

    pub const fn as_u16(self) -> u16 {
        self.0
    }

    pub const fn as_usize(self) -> usize {
        self.0 as usize
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_rate_validation_and_conversion() -> EarResult<()> {
        assert!(SampleRateHz::new(0).is_err());
        assert!(SampleRateHz::new(MAX_SAMPLE_RATE_HZ + 1).is_err());
        let sr = SampleRateHz::new(48_000)?;
        assert_eq!(sr.as_u32(), 48_000);
        assert_eq!(sr.nyquist_hz(), 24_000.0);
        let frames = sr.seconds_to_frames(Seconds::new(1.5)?);
        assert_eq!(frames, FrameIndex::new(72_000));
        let back = sr.frames_to_seconds(frames)?;
        assert!((back.as_f64() - 1.5).abs() < 1e-12);
        Ok(())
    }

    #[test]
    fn dbfs_and_gain_linear_round_trip() -> EarResult<()> {
        assert!(DbFs::new(f32::NAN).is_err());
        assert!(GainLinear::new(-0.1).is_err());
        let db = DbFs::new(-6.0206)?;
        let gain = db.to_linear()?;
        assert!((gain.as_f32() - 0.5).abs() < 1e-4);
        let back = gain.to_db();
        assert!((back.as_f32() - (-6.0206)).abs() < 1e-3);
        assert_eq!(GainLinear::ZERO.to_db(), DbFs::SILENCE);
        Ok(())
    }

    #[test]
    fn channel_count_and_seconds_bounds() -> EarResult<()> {
        assert!(ChannelCount::new(0).is_err());
        assert!(ChannelCount::new(MAX_CHANNEL_COUNT + 1).is_err());
        assert_eq!(ChannelCount::new(2)?, ChannelCount::STEREO);
        assert!(Seconds::new(-1.0).is_err());
        assert!(Seconds::new(f64::INFINITY).is_err());
        Ok(())
    }
}
