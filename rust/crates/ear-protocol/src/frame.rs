use ear_core::{EarError, EarResult, JobId};
use serde::{Deserialize, Serialize};

pub const EARB_MAGIC: [u8; 4] = *b"EARB";
pub const EARB_PROTOCOL_VERSION: u16 = 1;
pub const EARB_HEADER_SIZE: usize = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u16)]
pub enum FrameKind {
    Command = 1,
    StftTile = 2,
    LoudnessProfile = 3,
    SequenceProfile = 4,
    HarmonicProfile = 5,
    AlignmentResult = 6,
    AudioChunk = 7,
    Error = 8,
    Progress = 9,
    Config = 10,
    ComparisonResult = 11,
}

impl FrameKind {
    pub const fn to_u16(self) -> u16 {
        self as u16
    }

    pub fn from_u16(raw: u16) -> EarResult<Self> {
        match raw {
            1 => Ok(Self::Command),
            2 => Ok(Self::StftTile),
            3 => Ok(Self::LoudnessProfile),
            4 => Ok(Self::SequenceProfile),
            5 => Ok(Self::HarmonicProfile),
            6 => Ok(Self::AlignmentResult),
            7 => Ok(Self::AudioChunk),
            8 => Ok(Self::Error),
            9 => Ok(Self::Progress),
            10 => Ok(Self::Config),
            11 => Ok(Self::ComparisonResult),
            _ => Err(EarError::ProtocolError(format!(
                "unknown EARB frame kind: {raw}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct FrameFlags(u32);

impl FrameFlags {
    pub const NONE: Self = Self(0);
    pub const COMPRESSED: Self = Self(1 << 0);
    pub const FINAL_CHUNK: Self = Self(1 << 1);
    pub const LITTLE_ENDIAN_F32: Self = Self(1 << 2);
    pub const CANCELLED: Self = Self(1 << 3);
    pub const BINARY_ENVELOPE: Self = Self(1 << 4);

    pub const fn from_bits(bits: u32) -> Self {
        Self(bits)
    }

    pub const fn bits(self) -> u32 {
        self.0
    }

    pub const fn with(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    pub const fn contains(self, flag: Self) -> bool {
        (self.0 & flag.0) == flag.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EarbHeader {
    pub version: u16,
    pub kind: FrameKind,
    pub flags: FrameFlags,
    pub job_id: JobId,
    pub payload_len: u32,
}

impl EarbHeader {
    pub const fn new(kind: FrameKind, flags: FrameFlags, job_id: JobId, payload_len: u32) -> Self {
        Self {
            version: EARB_PROTOCOL_VERSION,
            kind,
            flags,
            job_id,
            payload_len,
        }
    }

    pub fn encode(&self) -> [u8; EARB_HEADER_SIZE] {
        let mut out = [0_u8; EARB_HEADER_SIZE];
        out[0..4].copy_from_slice(&EARB_MAGIC);
        out[4..6].copy_from_slice(&self.version.to_le_bytes());
        out[6..8].copy_from_slice(&self.kind.to_u16().to_le_bytes());
        out[8..12].copy_from_slice(&self.flags.bits().to_le_bytes());
        out[12..20].copy_from_slice(&self.job_id.as_u64().to_le_bytes());
        out[20..24].copy_from_slice(&self.payload_len.to_le_bytes());
        out
    }

    pub fn decode(bytes: &[u8]) -> EarResult<Self> {
        if bytes.len() < EARB_HEADER_SIZE {
            return Err(EarError::ProtocolError(format!(
                "EARB header truncated: expected {EARB_HEADER_SIZE} bytes, got {}",
                bytes.len()
            )));
        }
        if bytes[0..4] != EARB_MAGIC {
            return Err(EarError::ProtocolError(
                "invalid EARB magic header".to_string(),
            ));
        }
        let version = u16::from_le_bytes([bytes[4], bytes[5]]);
        if version != EARB_PROTOCOL_VERSION {
            return Err(EarError::ProtocolError(format!(
                "unsupported EARB version: {version}"
            )));
        }
        let kind = FrameKind::from_u16(u16::from_le_bytes([bytes[6], bytes[7]]))?;
        let flags = FrameFlags::from_bits(u32::from_le_bytes([
            bytes[8], bytes[9], bytes[10], bytes[11],
        ]));
        let job_id = JobId::new(u64::from_le_bytes([
            bytes[12], bytes[13], bytes[14], bytes[15], bytes[16], bytes[17], bytes[18], bytes[19],
        ]));
        let payload_len = u32::from_le_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        Ok(Self {
            version,
            kind,
            flags,
            job_id,
            payload_len,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EarbFrame {
    pub header: EarbHeader,
    pub payload: Vec<u8>,
}

impl EarbFrame {
    pub fn new(
        kind: FrameKind,
        flags: FrameFlags,
        job_id: JobId,
        payload: Vec<u8>,
    ) -> EarResult<Self> {
        let payload_len = u32::try_from(payload.len()).map_err(|_| {
            EarError::ProtocolError("EARB payload exceeds u32::MAX bytes".to_string())
        })?;
        Ok(Self {
            header: EarbHeader::new(kind, flags, job_id, payload_len),
            payload,
        })
    }

    pub fn encode_into(&self, out: &mut Vec<u8>) -> EarResult<()> {
        let declared = self.header.payload_len as usize;
        if declared != self.payload.len() {
            return Err(EarError::BufferLengthMismatch {
                expected: declared,
                actual: self.payload.len(),
            });
        }
        out.reserve(EARB_HEADER_SIZE + self.payload.len());
        out.extend_from_slice(&self.header.encode());
        out.extend_from_slice(&self.payload);
        Ok(())
    }

    pub fn encode_to_vec(&self) -> EarResult<Vec<u8>> {
        let mut out = Vec::with_capacity(EARB_HEADER_SIZE + self.payload.len());
        self.encode_into(&mut out)?;
        Ok(out)
    }

    pub fn decode(bytes: &[u8]) -> EarResult<Self> {
        let (frame, rest) = Self::decode_prefix(bytes)?;
        if !rest.is_empty() {
            return Err(EarError::ProtocolError(format!(
                "trailing bytes after EARB frame: {} bytes",
                rest.len()
            )));
        }
        Ok(frame)
    }

    pub fn decode_prefix(bytes: &[u8]) -> EarResult<(Self, &[u8])> {
        let header = EarbHeader::decode(bytes)?;
        let payload_len = header.payload_len as usize;
        let total = EARB_HEADER_SIZE
            .checked_add(payload_len)
            .ok_or_else(|| EarError::ProtocolError("EARB frame length overflow".to_string()))?;
        if bytes.len() < total {
            return Err(EarError::ProtocolError(format!(
                "EARB payload truncated: expected {total} total bytes, got {}",
                bytes.len()
            )));
        }
        let payload = bytes[EARB_HEADER_SIZE..total].to_vec();
        Ok((Self { header, payload }, &bytes[total..]))
    }
}

pub fn encode_f32_payload(values: &[f32]) -> Vec<u8> {
    if cfg!(target_endian = "little") {
        bytemuck::cast_slice(values).to_vec()
    } else {
        let mut out = Vec::with_capacity(values.len() * 4);
        for &value in values {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out
    }
}

pub fn decode_f32_payload(bytes: &[u8]) -> EarResult<Vec<f32>> {
    if !bytes.len().is_multiple_of(4) {
        return Err(EarError::ProtocolError(format!(
            "f32 payload byte length {} is not a multiple of 4",
            bytes.len()
        )));
    }
    let mut out = Vec::with_capacity(bytes.len() / 4);
    let (chunks, _) = bytes.as_chunks::<4>();
    for &chunk in chunks {
        out.push(f32::from_le_bytes(chunk));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn earb_header_is_exactly_24_bytes_and_round_trips() -> EarResult<()> {
        let header = EarbHeader::new(
            FrameKind::StftTile,
            FrameFlags::FINAL_CHUNK.with(FrameFlags::LITTLE_ENDIAN_F32),
            JobId::new(0x0102_0304_0506_0708),
            512,
        );
        let raw = header.encode();
        assert_eq!(raw.len(), 24);
        assert_eq!(&raw[0..4], b"EARB");
        let decoded = EarbHeader::decode(&raw)?;
        assert_eq!(decoded, header);
        Ok(())
    }

    #[test]
    fn earb_frame_streaming_prefix_decode_and_f32_payload() -> EarResult<()> {
        let samples = [0.25_f32, -0.5, 1.0, -1.0];
        let payload = encode_f32_payload(&samples);
        let frame_a = EarbFrame::new(
            FrameKind::AudioChunk,
            FrameFlags::LITTLE_ENDIAN_F32,
            JobId::new(7),
            payload,
        )?;
        let frame_b = EarbFrame::new(
            FrameKind::Progress,
            FrameFlags::FINAL_CHUNK,
            JobId::new(7),
            vec![100],
        )?;
        let mut stream = Vec::new();
        frame_a.encode_into(&mut stream)?;
        frame_b.encode_into(&mut stream)?;

        let (decoded_a, rest) = EarbFrame::decode_prefix(&stream)?;
        assert_eq!(decoded_a, frame_a);
        assert_eq!(decode_f32_payload(&decoded_a.payload)?, samples);
        let decoded_b = EarbFrame::decode(rest)?;
        assert_eq!(decoded_b, frame_b);
        Ok(())
    }

    #[test]
    fn rejects_invalid_magic_version_and_truncated_payload() {
        let mut bad =
            EarbHeader::new(FrameKind::Command, FrameFlags::NONE, JobId::new(1), 4).encode();
        bad[0] = b'X';
        assert!(EarbHeader::decode(&bad).is_err());

        let mut bad_ver =
            EarbHeader::new(FrameKind::Command, FrameFlags::NONE, JobId::new(1), 4).encode();
        bad_ver[4] = 99;
        assert!(EarbHeader::decode(&bad_ver).is_err());

        let trunc =
            EarbHeader::new(FrameKind::Command, FrameFlags::NONE, JobId::new(1), 8).encode();
        assert!(EarbFrame::decode(&trunc).is_err());
    }
}
