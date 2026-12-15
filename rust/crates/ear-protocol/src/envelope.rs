use ear_core::{EarError, EarResult, JobId};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::frame::{decode_f32_payload, EarbFrame, FrameFlags, FrameKind};

pub const META_LEN_PREFIX_BYTES: usize = 4;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct BinarySlice {
    pub byte_offset: usize,
    pub byte_len: usize,
}

impl BinarySlice {
    pub const EMPTY: Self = Self {
        byte_offset: 0,
        byte_len: 0,
    };

    pub const fn new(byte_offset: usize, byte_len: usize) -> Self {
        Self {
            byte_offset,
            byte_len,
        }
    }

    pub const fn is_empty(self) -> bool {
        self.byte_len == 0
    }
}

#[derive(Debug, Default)]
pub struct BinaryPayloadBuilder {
    bytes: Vec<u8>,
}

impl BinaryPayloadBuilder {
    pub fn new() -> Self {
        Self { bytes: Vec::new() }
    }

    pub fn with_capacity(capacity_bytes: usize) -> Self {
        Self {
            bytes: Vec::with_capacity(capacity_bytes),
        }
    }

    pub fn push_f32_slice(&mut self, values: &[f32]) -> BinarySlice {
        if values.is_empty() {
            return BinarySlice::new(self.bytes.len(), 0);
        }
        let rem = self.bytes.len() % 4;
        if rem != 0 {
            self.bytes.resize(self.bytes.len() + (4 - rem), 0);
        }
        let byte_offset = self.bytes.len();
        if cfg!(target_endian = "little") {
            self.bytes.extend_from_slice(bytemuck::cast_slice(values));
        } else {
            self.bytes.reserve(values.len() * 4);
            for &value in values {
                self.bytes.extend_from_slice(&value.to_le_bytes());
            }
        }
        BinarySlice::new(byte_offset, values.len() * 4)
    }

    pub fn push_bytes(&mut self, data: &[u8]) -> BinarySlice {
        let byte_offset = self.bytes.len();
        self.bytes.extend_from_slice(data);
        BinarySlice::new(byte_offset, data.len())
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }
}

#[derive(Debug, Clone, Copy)]
pub struct BinaryPayloadReader<'a> {
    bytes: &'a [u8],
}

impl<'a> BinaryPayloadReader<'a> {
    pub const fn new(bytes: &'a [u8]) -> Self {
        Self { bytes }
    }

    pub fn read_bytes(&self, slice: BinarySlice) -> EarResult<&'a [u8]> {
        let end = slice
            .byte_offset
            .checked_add(slice.byte_len)
            .ok_or_else(|| EarError::ProtocolError("binary slice offset overflow".to_string()))?;
        if end > self.bytes.len() {
            return Err(EarError::ProtocolError(format!(
                "binary slice [{}, {}) out of bounds for {} bytes",
                slice.byte_offset,
                end,
                self.bytes.len()
            )));
        }
        Ok(&self.bytes[slice.byte_offset..end])
    }

    pub fn read_f32_vec(&self, slice: BinarySlice) -> EarResult<Vec<f32>> {
        let raw = self.read_bytes(slice)?;
        decode_f32_payload(raw)
    }
}

pub fn pack_binary_frame<T: Serialize>(
    kind: FrameKind,
    flags: FrameFlags,
    job_id: JobId,
    meta: &T,
    binary: &[u8],
) -> EarResult<EarbFrame> {
    let meta_bytes = serde_json::to_vec(meta)
        .map_err(|err| EarError::ProtocolError(format!("meta json encode failed: {err}")))?;
    let meta_len = u32::try_from(meta_bytes.len()).map_err(|_| {
        EarError::ProtocolError("meta json length exceeds u32::MAX bytes".to_string())
    })?;
    let total_len = META_LEN_PREFIX_BYTES
        .checked_add(meta_bytes.len())
        .and_then(|n| n.checked_add(binary.len()))
        .ok_or_else(|| EarError::ProtocolError("binary frame payload overflow".to_string()))?;
    let mut payload = Vec::with_capacity(total_len);
    payload.extend_from_slice(&meta_len.to_le_bytes());
    payload.extend_from_slice(&meta_bytes);
    payload.extend_from_slice(binary);
    EarbFrame::new(
        kind,
        flags.with(FrameFlags::BINARY_ENVELOPE),
        job_id,
        payload,
    )
}

pub fn unpack_binary_frame<T: DeserializeOwned>(frame: &EarbFrame) -> EarResult<(T, &[u8])> {
    if frame.payload.len() < META_LEN_PREFIX_BYTES {
        return Err(EarError::ProtocolError(format!(
            "binary frame payload too short: expected >= {META_LEN_PREFIX_BYTES} bytes, got {}",
            frame.payload.len()
        )));
    }
    let meta_len = u32::from_le_bytes([
        frame.payload[0],
        frame.payload[1],
        frame.payload[2],
        frame.payload[3],
    ]) as usize;
    let meta_end = META_LEN_PREFIX_BYTES
        .checked_add(meta_len)
        .ok_or_else(|| EarError::ProtocolError("meta_len overflow".to_string()))?;
    if meta_end > frame.payload.len() {
        return Err(EarError::ProtocolError(format!(
            "meta_len {meta_len} exceeds payload size {}",
            frame.payload.len() - META_LEN_PREFIX_BYTES
        )));
    }
    let meta = serde_json::from_slice(&frame.payload[META_LEN_PREFIX_BYTES..meta_end])
        .map_err(|err| EarError::ProtocolError(format!("meta json decode failed: {err}")))?;
    Ok((meta, &frame.payload[meta_end..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
    struct DummyMeta {
        tag: String,
        samples: BinarySlice,
        raw: BinarySlice,
    }

    #[test]
    fn binary_envelope_round_trips_nan_f32_and_raw_bytes() -> EarResult<()> {
        let mut builder = BinaryPayloadBuilder::new();
        let raw = builder.push_bytes(&[1, 2, 3]);
        let input = [0.5_f32, f32::NAN, -1.25, 0.0];
        let samples = builder.push_f32_slice(&input);
        assert!(samples.byte_offset.is_multiple_of(4));

        let meta = DummyMeta {
            tag: "ok".to_string(),
            samples,
            raw,
        };
        let frame = pack_binary_frame(
            FrameKind::StftTile,
            FrameFlags::FINAL_CHUNK.with(FrameFlags::LITTLE_ENDIAN_F32),
            JobId::new(42),
            &meta,
            builder.as_bytes(),
        )?;
        assert!(frame.header.flags.contains(FrameFlags::BINARY_ENVELOPE));

        let encoded = frame.encode_to_vec()?;
        let decoded_frame = EarbFrame::decode(&encoded)?;
        let (decoded_meta, bin): (DummyMeta, &[u8]) = unpack_binary_frame(&decoded_frame)?;
        assert_eq!(decoded_meta, meta);

        let reader = BinaryPayloadReader::new(bin);
        assert_eq!(reader.read_bytes(decoded_meta.raw)?, &[1, 2, 3]);
        let out_samples = reader.read_f32_vec(decoded_meta.samples)?;
        assert_eq!(out_samples.len(), 4);
        assert_eq!(out_samples[0], 0.5);
        assert!(out_samples[1].is_nan());
        assert_eq!(out_samples[2], -1.25);
        assert_eq!(out_samples[3], 0.0);
        Ok(())
    }

    #[test]
    fn rejects_out_of_bounds_slices_and_bad_meta_len() -> EarResult<()> {
        let reader = BinaryPayloadReader::new(&[0_u8; 8]);
        assert!(reader.read_f32_vec(BinarySlice::new(4, 8)).is_err());
        assert!(reader.read_f32_vec(BinarySlice::new(0, 3)).is_err());

        let bad_frame = EarbFrame::new(
            FrameKind::Command,
            FrameFlags::BINARY_ENVELOPE,
            JobId::new(1),
            vec![10, 0, 0, 0, b'{', b'}'],
        )?;
        let res: EarResult<(DummyMeta, &[u8])> = unpack_binary_frame(&bad_frame);
        assert!(res.is_err());
        Ok(())
    }
}
