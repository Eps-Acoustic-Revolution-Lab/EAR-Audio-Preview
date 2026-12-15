use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};

use crate::error::CodecError;

const MIN_HEADER_SIZE: usize = 1024;
const MAX_HEADER_SIZE: usize = 1_048_576;
const MAX_CHANNELS: usize = 32;
const MAX_SAMPLE_RATE: u32 = 768_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SphereHeader {
    pub header_size: usize,
    pub channels: usize,
    pub sample_count: usize,
    pub sample_rate: u32,
    pub bytes_per_sample: usize,
    pub bit_depth: u16,
    pub little_endian: bool,
}

impl SphereHeader {
    pub fn duration_secs(&self) -> f64 {
        if self.sample_rate == 0 {
            return 0.0;
        }
        self.sample_count as f64 / f64::from(self.sample_rate)
    }

    pub fn payload_bytes(&self) -> Option<usize> {
        self.channels
            .checked_mul(self.sample_count)?
            .checked_mul(self.bytes_per_sample)
    }
}

#[derive(Debug, Clone)]
pub struct SpherePlanarChunk {
    pub channels: Vec<Vec<f32>>,
    pub frames: usize,
    pub sample_rate: u32,
}

#[derive(Debug, Clone)]
struct HeaderField {
    field_type: String,
    value: String,
}

fn validate_ascii(bytes: &[u8]) -> Result<&str, CodecError> {
    if bytes.iter().any(|&b| b > 127) {
        return Err(CodecError::InvalidHeader(
            "Invalid SPHERE ASCII header".to_string(),
        ));
    }
    std::str::from_utf8(bytes)
        .map_err(|_| CodecError::InvalidHeader("Invalid SPHERE ASCII header".to_string()))
}

fn parse_prefix(prefix: &str) -> Result<usize, CodecError> {
    let rest = prefix
        .strip_prefix("NIST_1A\n")
        .ok_or_else(|| CodecError::InvalidHeader("Invalid NIST SPHERE signature".to_string()))?;
    let digits_part = rest
        .strip_suffix('\n')
        .ok_or_else(|| CodecError::InvalidHeader("Invalid NIST SPHERE signature".to_string()))?;
    let trimmed = digits_part.trim_start_matches(' ');
    if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return Err(CodecError::InvalidHeader(
            "Invalid NIST SPHERE signature".to_string(),
        ));
    }
    let header_size = trimmed
        .parse::<usize>()
        .map_err(|_| CodecError::InvalidHeader("Invalid SPHERE header size".to_string()))?;
    if !(MIN_HEADER_SIZE..=MAX_HEADER_SIZE).contains(&header_size)
        || header_size % MIN_HEADER_SIZE != 0
    {
        return Err(CodecError::InvalidHeader(
            "Invalid SPHERE header size".to_string(),
        ));
    }
    Ok(header_size)
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn parse_header_line(line: &str) -> Result<(String, HeaderField), CodecError> {
    let bytes = line.as_bytes();
    let mut idx = 0usize;
    while idx < bytes.len() && is_word_byte(bytes[idx]) {
        idx += 1;
    }
    if idx == 0 {
        return Err(CodecError::InvalidHeader(
            "Invalid or duplicate SPHERE header field".to_string(),
        ));
    }
    let name = &line[..idx];
    let sep_start = idx;
    while idx < bytes.len() && (bytes[idx] == b' ' || bytes[idx] == b'\t') {
        idx += 1;
    }
    if idx == sep_start || idx >= bytes.len() || bytes[idx] != b'-' {
        return Err(CodecError::InvalidHeader(
            "Invalid or duplicate SPHERE header field".to_string(),
        ));
    }
    idx += 1;
    let type_start = idx;
    while idx < bytes.len() && bytes[idx] != b' ' && bytes[idx] != b'\t' {
        idx += 1;
    }
    let field_type = &line[type_start..idx];
    let valid_type = field_type == "i"
        || field_type == "r"
        || (field_type.starts_with('s')
            && field_type.len() > 1
            && field_type.as_bytes()[1..].iter().all(u8::is_ascii_digit));
    if !valid_type {
        return Err(CodecError::InvalidHeader(
            "Invalid or duplicate SPHERE header field".to_string(),
        ));
    }
    let val_sep_start = idx;
    while idx < bytes.len() && (bytes[idx] == b' ' || bytes[idx] == b'\t') {
        idx += 1;
    }
    if idx == val_sep_start {
        return Err(CodecError::InvalidHeader(
            "Invalid or duplicate SPHERE header field".to_string(),
        ));
    }
    let value = &line[idx..];
    if let Some(len_str) = field_type.strip_prefix('s') {
        let expected_len = len_str.parse::<usize>().map_err(|_| {
            CodecError::InvalidHeader("Invalid SPHERE string field length".to_string())
        })?;
        if value.len() != expected_len {
            return Err(CodecError::InvalidHeader(
                "Invalid SPHERE string field length".to_string(),
            ));
        }
    }
    Ok((
        name.to_string(),
        HeaderField {
            field_type: field_type.to_string(),
            value: value.to_string(),
        },
    ))
}

fn get_int_field(fields: &HashMap<String, HeaderField>, name: &str) -> Result<i64, CodecError> {
    let field = fields
        .get(name)
        .ok_or_else(|| CodecError::InvalidHeader(format!("Invalid SPHERE {name}")))?;
    if field.field_type != "i" {
        return Err(CodecError::InvalidHeader(format!("Invalid SPHERE {name}")));
    }
    let val_bytes = field.value.as_bytes();
    let digits = val_bytes.strip_prefix(b"-").unwrap_or(val_bytes);
    if digits.is_empty() || !digits.iter().all(u8::is_ascii_digit) {
        return Err(CodecError::InvalidHeader(format!("Invalid SPHERE {name}")));
    }
    field
        .value
        .parse::<i64>()
        .map_err(|_| CodecError::InvalidHeader(format!("Invalid SPHERE {name}")))
}

fn get_str_field<'a>(
    fields: &'a HashMap<String, HeaderField>,
    name: &str,
) -> Result<&'a str, CodecError> {
    let field = fields
        .get(name)
        .ok_or_else(|| CodecError::InvalidHeader(format!("Invalid SPHERE {name}")))?;
    if !field.field_type.starts_with('s') {
        return Err(CodecError::InvalidHeader(format!("Invalid SPHERE {name}")));
    }
    Ok(field.value.as_str())
}

fn parse_byte_order(bytes_per_sample: usize, order: &str) -> Result<bool, CodecError> {
    let ascending = match bytes_per_sample {
        1 => "0",
        2 => "01",
        3 => "012",
        4 => "0123",
        _ => "",
    };
    let descending = match bytes_per_sample {
        1 => "0",
        2 => "10",
        3 => "210",
        4 => "3210",
        _ => "",
    };
    if order == ascending {
        return Ok(true);
    }
    if order == descending {
        return Ok(false);
    }
    if bytes_per_sample == 1 && order == "1" {
        return Ok(true);
    }
    Err(CodecError::InvalidHeader(
        "Unsupported SPHERE sample byte order".to_string(),
    ))
}

pub fn parse_sphere_header(data: &[u8]) -> Result<SphereHeader, CodecError> {
    if data.len() < 16 {
        return Err(CodecError::InvalidHeader(
            "Invalid NIST SPHERE signature".to_string(),
        ));
    }
    let prefix = validate_ascii(&data[..16])?;
    let header_size = parse_prefix(prefix)?;
    if header_size > data.len() {
        return Err(CodecError::InvalidHeader(
            "Invalid SPHERE header size".to_string(),
        ));
    }
    let body = validate_ascii(&data[16..header_size])?;
    let mut fields: HashMap<String, HeaderField> = HashMap::new();
    let mut ended = false;
    for line in body.split('\n') {
        if line == "end_head" {
            ended = true;
            break;
        }
        let (name, field) = parse_header_line(line)?;
        if fields.insert(name, field).is_some() {
            return Err(CodecError::InvalidHeader(
                "Invalid or duplicate SPHERE header field".to_string(),
            ));
        }
    }
    if !ended {
        return Err(CodecError::InvalidHeader(
            "Missing SPHERE end_head marker".to_string(),
        ));
    }
    let channels_i64 = get_int_field(&fields, "channel_count")?;
    let count_i64 = get_int_field(&fields, "sample_count")?;
    let rate_i64 = get_int_field(&fields, "sample_rate")?;
    let bytes_i64 = get_int_field(&fields, "sample_n_bytes")?;
    let coding = if fields.contains_key("sample_coding") {
        get_str_field(&fields, "sample_coding")?
    } else {
        "pcm"
    };
    if coding != "pcm" {
        return Err(CodecError::UnsupportedCoding(format!(
            "Unsupported SPHERE coding: {coding}"
        )));
    }
    if !(1..=MAX_CHANNELS as i64).contains(&channels_i64)
        || count_i64 < 1
        || !(1..=i64::from(MAX_SAMPLE_RATE)).contains(&rate_i64)
        || !(1..=4).contains(&bytes_i64)
    {
        return Err(CodecError::InvalidHeader(
            "Unsupported SPHERE PCM dimensions".to_string(),
        ));
    }
    let channels = channels_i64 as usize;
    let sample_count = count_i64 as usize;
    let sample_rate = rate_i64 as u32;
    let bytes_per_sample = bytes_i64 as usize;
    let bit_depth = (bytes_per_sample * 8) as u16;
    if fields.contains_key("sample_sig_bits")
        && get_int_field(&fields, "sample_sig_bits")? != i64::from(bit_depth)
    {
        return Err(CodecError::InvalidHeader(
            "Unsupported SPHERE significant-bit packing".to_string(),
        ));
    }
    if fields.contains_key("channels_interleaved")
        && get_int_field(&fields, "channels_interleaved")? != 1
    {
        return Err(CodecError::InvalidHeader(
            "Unsupported non-interleaved SPHERE channels".to_string(),
        ));
    }
    let order = get_str_field(&fields, "sample_byte_format")?;
    let little_endian = parse_byte_order(bytes_per_sample, order)?;
    Ok(SphereHeader {
        header_size,
        channels,
        sample_count,
        sample_rate,
        bytes_per_sample,
        bit_depth,
        little_endian,
    })
}

fn decode_pcm_chunk_bytes(
    raw: &[u8],
    header: &SphereHeader,
    frames: usize,
    out_channels: &mut [Vec<f32>],
) {
    let ch_count = header.channels;
    match (header.bytes_per_sample, header.little_endian) {
        (1, _) => {
            let mut offset = 0usize;
            for frame in 0..frames {
                for ch in out_channels.iter_mut().take(ch_count) {
                    let signed = raw[offset] as i8;
                    ch[frame] = f32::from(signed) * (1.0 / 128.0);
                    offset += 1;
                }
            }
        }
        (2, true) => {
            let mut offset = 0usize;
            for frame in 0..frames {
                for ch in out_channels.iter_mut().take(ch_count) {
                    let signed = i16::from_le_bytes([raw[offset], raw[offset + 1]]);
                    ch[frame] = f32::from(signed) * (1.0 / 32_768.0);
                    offset += 2;
                }
            }
        }
        (2, false) => {
            let mut offset = 0usize;
            for frame in 0..frames {
                for ch in out_channels.iter_mut().take(ch_count) {
                    let signed = i16::from_be_bytes([raw[offset], raw[offset + 1]]);
                    ch[frame] = f32::from(signed) * (1.0 / 32_768.0);
                    offset += 2;
                }
            }
        }
        (3, true) => {
            let mut offset = 0usize;
            for frame in 0..frames {
                for ch in out_channels.iter_mut().take(ch_count) {
                    let packed = (i32::from(raw[offset])
                        | (i32::from(raw[offset + 1]) << 8)
                        | (i32::from(raw[offset + 2]) << 16))
                        << 8;
                    let signed = packed >> 8;
                    ch[frame] = (signed as f64 * (1.0 / 8_388_608.0)) as f32;
                    offset += 3;
                }
            }
        }
        (3, false) => {
            let mut offset = 0usize;
            for frame in 0..frames {
                for ch in out_channels.iter_mut().take(ch_count) {
                    let packed = ((i32::from(raw[offset]) << 16)
                        | (i32::from(raw[offset + 1]) << 8)
                        | i32::from(raw[offset + 2]))
                        << 8;
                    let signed = packed >> 8;
                    ch[frame] = (signed as f64 * (1.0 / 8_388_608.0)) as f32;
                    offset += 3;
                }
            }
        }
        (4, true) => {
            let mut offset = 0usize;
            for frame in 0..frames {
                for ch in out_channels.iter_mut().take(ch_count) {
                    let signed = i32::from_le_bytes([
                        raw[offset],
                        raw[offset + 1],
                        raw[offset + 2],
                        raw[offset + 3],
                    ]);
                    ch[frame] = (f64::from(signed) * (1.0 / 2_147_483_648.0)) as f32;
                    offset += 4;
                }
            }
        }
        (4, false) => {
            let mut offset = 0usize;
            for frame in 0..frames {
                for ch in out_channels.iter_mut().take(ch_count) {
                    let signed = i32::from_be_bytes([
                        raw[offset],
                        raw[offset + 1],
                        raw[offset + 2],
                        raw[offset + 3],
                    ]);
                    ch[frame] = (f64::from(signed) * (1.0 / 2_147_483_648.0)) as f32;
                    offset += 4;
                }
            }
        }
        _ => {}
    }
}

pub struct SphereStreamDecoder<R: Read + Seek> {
    reader: R,
    header: SphereHeader,
    frames_read: usize,
    raw_scratch: Vec<u8>,
}

impl<R: Read + Seek> SphereStreamDecoder<R> {
    pub fn new(mut reader: R) -> Result<Self, CodecError> {
        let total_len = reader.seek(SeekFrom::End(0))?;
        reader.seek(SeekFrom::Start(0))?;
        let mut prefix_buf = [0u8; 16];
        reader
            .read_exact(&mut prefix_buf)
            .map_err(|_| CodecError::InvalidHeader("Invalid NIST SPHERE signature".to_string()))?;
        let prefix = validate_ascii(&prefix_buf)?;
        let header_size = parse_prefix(prefix)?;
        if (header_size as u64) > total_len {
            return Err(CodecError::InvalidHeader(
                "Invalid SPHERE header size".to_string(),
            ));
        }
        let mut header_bytes = vec![0u8; header_size];
        header_bytes[..16].copy_from_slice(&prefix_buf);
        reader.read_exact(&mut header_bytes[16..])?;
        let header = parse_sphere_header(&header_bytes)?;
        let expected_payload = header
            .payload_bytes()
            .ok_or_else(|| CodecError::InvalidHeader("SPHERE sample count overflow".to_string()))?;
        let actual_payload = total_len.saturating_sub(header.header_size as u64);
        if actual_payload != expected_payload as u64 {
            return Err(CodecError::InvalidData(
                "SPHERE sample count does not match PCM payload".to_string(),
            ));
        }
        Ok(Self {
            reader,
            header,
            frames_read: 0,
            raw_scratch: Vec::new(),
        })
    }

    pub fn header(&self) -> &SphereHeader {
        &self.header
    }

    pub fn seek_frame(&mut self, frame: usize) -> Result<(), CodecError> {
        if frame > self.header.sample_count {
            return Err(CodecError::SeekFailed(
                "SPHERE seek frame beyond sample count".to_string(),
            ));
        }
        let byte_offset = self.header.header_size as u64
            + (frame as u64)
                * (self.header.channels as u64)
                * (self.header.bytes_per_sample as u64);
        self.reader.seek(SeekFrom::Start(byte_offset))?;
        self.frames_read = frame;
        Ok(())
    }

    pub fn next_chunk_into(
        &mut self,
        max_frames: usize,
        out_channels: &mut Vec<Vec<f32>>,
    ) -> Result<usize, CodecError> {
        if max_frames == 0 || self.frames_read >= self.header.sample_count {
            return Ok(0);
        }
        let remaining = self.header.sample_count - self.frames_read;
        let frames = remaining.min(max_frames);
        let frame_bytes = self.header.channels * self.header.bytes_per_sample;
        let bytes_needed = frames * frame_bytes;
        if self.raw_scratch.len() < bytes_needed {
            self.raw_scratch.resize(bytes_needed, 0);
        }
        self.reader
            .read_exact(&mut self.raw_scratch[..bytes_needed])?;
        if out_channels.len() != self.header.channels {
            *out_channels = vec![vec![0.0; frames]; self.header.channels];
        } else {
            for ch in out_channels.iter_mut() {
                ch.resize(frames, 0.0);
            }
        }
        decode_pcm_chunk_bytes(
            &self.raw_scratch[..bytes_needed],
            &self.header,
            frames,
            out_channels,
        );
        self.frames_read += frames;
        Ok(frames)
    }

    pub fn next_chunk(
        &mut self,
        max_frames: usize,
    ) -> Result<Option<SpherePlanarChunk>, CodecError> {
        let mut channels = Vec::new();
        let frames = self.next_chunk_into(max_frames, &mut channels)?;
        if frames == 0 {
            return Ok(None);
        }
        Ok(Some(SpherePlanarChunk {
            channels,
            frames,
            sample_rate: self.header.sample_rate,
        }))
    }

    pub fn decode_all(&mut self) -> Result<SpherePlanarChunk, CodecError> {
        self.seek_frame(0)?;
        let total = self.header.sample_count;
        let mut channels = Vec::new();
        let frames = self.next_chunk_into(total, &mut channels)?;
        Ok(SpherePlanarChunk {
            channels,
            frames,
            sample_rate: self.header.sample_rate,
        })
    }
}
