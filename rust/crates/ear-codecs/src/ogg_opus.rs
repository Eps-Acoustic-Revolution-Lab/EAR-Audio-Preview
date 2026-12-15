use std::collections::HashSet;

use crate::error::CodecError;

const OGG_CAPTURE_PATTERN: u32 = 0x5367_674f;
const OPUS_HEAD_PART0: u32 = 0x7375_704f;
const OPUS_HEAD_PART1: u32 = 0x6461_6548;
const OGG_CRC_POLY: u32 = 0x04c1_1db7;
const OPUS_RATE_HZ: u64 = 48_000;

const fn build_ogg_crc_tables() -> [[u32; 256]; 4] {
    let mut tables = [[0u32; 256]; 4];
    let mut value = 0usize;
    while value < 256 {
        let mut remainder = (value as u32) << 24;
        let mut bit = 0;
        while bit < 8 {
            if (remainder & 0x8000_0000) != 0 {
                remainder = (remainder << 1) ^ OGG_CRC_POLY;
            } else {
                remainder <<= 1;
            }
            bit += 1;
        }
        tables[0][value] = remainder;
        value += 1;
    }
    let mut table_idx = 1usize;
    while table_idx < 4 {
        let mut i = 0usize;
        while i < 256 {
            let prev = tables[table_idx - 1][i];
            tables[table_idx][i] = (prev << 8) ^ tables[0][(prev >> 24) as usize];
            i += 1;
        }
        table_idx += 1;
    }
    tables
}

const OGG_CRC_TABLES: [[u32; 256]; 4] = build_ogg_crc_tables();

#[inline]
fn update_crc_slice(mut crc: u32, slice: &[u8]) -> u32 {
    let (chunks, rem) = slice.as_chunks::<4>();
    for chunk in chunks {
        let word = u32::from_be_bytes(*chunk);
        let mixed = crc ^ word;
        crc = OGG_CRC_TABLES[3][((mixed >> 24) & 0xff) as usize]
            ^ OGG_CRC_TABLES[2][((mixed >> 16) & 0xff) as usize]
            ^ OGG_CRC_TABLES[1][((mixed >> 8) & 0xff) as usize]
            ^ OGG_CRC_TABLES[0][(mixed & 0xff) as usize];
    }
    for &byte in rem {
        let idx = (((crc >> 24) ^ u32::from(byte)) & 0xff) as usize;
        crc = (crc << 8) ^ OGG_CRC_TABLES[0][idx];
    }
    crc
}

pub fn compute_ogg_page_crc(page: &[u8]) -> u32 {
    if page.len() < 26 {
        return 0;
    }
    let crc = update_crc_slice(0, &page[..22]);
    let crc = update_crc_slice(crc, &[0u8; 4]);
    update_crc_slice(crc, &page[26..])
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OggOpusLogicalStream {
    pub byte_start: usize,
    pub byte_end: usize,
    pub serial: u32,
    pub channels: u8,
    pub pre_skip: u16,
    pub input_sample_rate: u32,
    pub final_granule: i64,
    pub expected_samples_48k: u64,
}

impl OggOpusLogicalStream {
    pub fn expected_samples_at_rate(&self, sample_rate: u32) -> Option<usize> {
        if sample_rate == 0 {
            return None;
        }
        let scaled = u128::from(self.expected_samples_48k) * u128::from(sample_rate);
        if scaled % u128::from(OPUS_RATE_HZ) != 0 {
            return None;
        }
        usize::try_from(scaled / u128::from(OPUS_RATE_HZ)).ok()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OggOpusScanResult {
    pub streams: Vec<OggOpusLogicalStream>,
    pub total_samples_48k: u64,
    pub channels: u8,
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Result<u16, CodecError> {
    let slice = bytes
        .get(offset..offset + 2)
        .ok_or_else(|| CodecError::TruncatedStream("Truncated Ogg Opus u16".to_string()))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, CodecError> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or_else(|| CodecError::TruncatedStream("Truncated Ogg Opus u32".to_string()))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_i64_le(bytes: &[u8], offset: usize) -> Result<i64, CodecError> {
    let slice = bytes
        .get(offset..offset + 8)
        .ok_or_else(|| CodecError::TruncatedStream("Truncated Ogg Opus i64".to_string()))?;
    Ok(i64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

struct PageBounds {
    flags: u8,
    segments: usize,
    payload_start: usize,
    payload_length: usize,
    end: usize,
    granule: i64,
    serial: u32,
    sequence: u32,
    stored_crc: u32,
}

fn parse_ogg_page_header(bytes: &[u8], offset: usize) -> Result<PageBounds, CodecError> {
    if offset + 27 > bytes.len() || read_u32_le(bytes, offset)? != OGG_CAPTURE_PATTERN {
        return Err(CodecError::InvalidData(
            "Invalid Ogg Opus page boundary".to_string(),
        ));
    }
    if bytes[offset + 4] != 0 {
        return Err(CodecError::InvalidData(
            "Unsupported Ogg page version".to_string(),
        ));
    }
    let flags = bytes[offset + 5];
    let segments = usize::from(bytes[offset + 26]);
    let payload_start = offset + 27 + segments;
    if segments == 0 || payload_start > bytes.len() {
        return Err(CodecError::TruncatedStream(
            "Truncated Ogg Opus page".to_string(),
        ));
    }
    if (flags & !7) != 0 {
        return Err(CodecError::InvalidData(
            "Invalid Ogg Opus header flags".to_string(),
        ));
    }
    let mut payload_length = 0usize;
    for &seg in &bytes[offset + 27..payload_start] {
        payload_length += usize::from(seg);
    }
    let end = payload_start + payload_length;
    if end > bytes.len() {
        return Err(CodecError::TruncatedStream(
            "Truncated Ogg Opus payload".to_string(),
        ));
    }
    Ok(PageBounds {
        flags,
        segments,
        payload_start,
        payload_length,
        end,
        granule: read_i64_le(bytes, offset + 6)?,
        serial: read_u32_le(bytes, offset + 14)?,
        sequence: read_u32_le(bytes, offset + 18)?,
        stored_crc: read_u32_le(bytes, offset + 22)?,
    })
}

fn parse_opus_head(bytes: &[u8], page: &PageBounds) -> Result<(u8, u16, u32), CodecError> {
    if page.payload_length < 19
        || page.segments != 1
        || page.payload_length >= 255
        || (page.flags & 4) != 0
    {
        return Err(CodecError::InvalidHeader(
            "Invalid OpusHead page framing".to_string(),
        ));
    }
    let start = page.payload_start;
    if read_u32_le(bytes, start)? != OPUS_HEAD_PART0
        || read_u32_le(bytes, start + 4)? != OPUS_HEAD_PART1
    {
        return Err(CodecError::UnsupportedFormat(
            "Ogg stream is not Opus".to_string(),
        ));
    }
    let version = bytes[start + 8];
    if !(1..=15).contains(&version) {
        return Err(CodecError::InvalidHeader(
            "Unsupported OpusHead version".to_string(),
        ));
    }
    let channels = bytes[start + 9];
    if channels == 0 {
        return Err(CodecError::InvalidHeader(
            "OpusHead channel count cannot be zero".to_string(),
        ));
    }
    let pre_skip = read_u16_le(bytes, start + 10)?;
    let input_sample_rate = read_u32_le(bytes, start + 12)?;
    Ok((channels, pre_skip, input_sample_rate))
}

struct ActiveStreamState {
    byte_start: usize,
    serial: u32,
    expected_sequence: u32,
    continued: bool,
    channels: u8,
    pre_skip: u16,
    input_sample_rate: u32,
}

pub fn scan_ogg_opus_single_pass(bytes: &[u8]) -> Result<OggOpusScanResult, CodecError> {
    if bytes.len() < 4 || read_u32_le(bytes, 0)? != OGG_CAPTURE_PATTERN {
        return Err(CodecError::UnsupportedFormat(
            "Input is not an Ogg container".to_string(),
        ));
    }
    let mut streams = Vec::new();
    let mut seen_serials = HashSet::new();
    let mut active: Option<ActiveStreamState> = None;
    let mut offset = 0usize;
    let mut total_samples_48k = 0u64;
    let mut expected_channels: Option<u8> = None;

    while offset < bytes.len() {
        let page = parse_ogg_page_header(bytes, offset)?;
        if compute_ogg_page_crc(&bytes[offset..page.end]) != page.stored_crc {
            return Err(CodecError::InvalidData(
                "Invalid Ogg Opus page CRC".to_string(),
            ));
        }
        let is_continued = (page.flags & 1) != 0;
        let is_bos = (page.flags & 2) != 0;
        let is_eos = (page.flags & 4) != 0;
        let next_continued = bytes[page.payload_start - 1] == 255;

        match active.as_mut() {
            None => {
                if !is_bos
                    || is_continued
                    || page.sequence != 0
                    || !seen_serials.insert(page.serial)
                {
                    return Err(CodecError::InvalidData(
                        "Invalid chained Ogg Opus stream".to_string(),
                    ));
                }
                let (channels, pre_skip, input_sample_rate) = parse_opus_head(bytes, &page)?;
                if let Some(prev_ch) = expected_channels {
                    if prev_ch != channels {
                        return Err(CodecError::DimensionMismatch(
                            "Chained Ogg Opus streams must have matching channels".to_string(),
                        ));
                    }
                } else {
                    expected_channels = Some(channels);
                }
                active = Some(ActiveStreamState {
                    byte_start: offset,
                    serial: page.serial,
                    expected_sequence: 1,
                    continued: next_continued,
                    channels,
                    pre_skip,
                    input_sample_rate,
                });
            }
            Some(state) => {
                if page.serial != state.serial {
                    return Err(CodecError::UnsupportedFormat(
                        "Multiplexed Ogg Opus streams are not supported".to_string(),
                    ));
                }
                if is_bos
                    || is_continued != state.continued
                    || page.sequence != state.expected_sequence
                {
                    return Err(CodecError::InvalidData(
                        "Invalid Ogg Opus logical stream sequence".to_string(),
                    ));
                }
                state.expected_sequence = state.expected_sequence.wrapping_add(1);
                state.continued = next_continued;
                if is_eos {
                    if state.continued || page.granule < i64::from(state.pre_skip) {
                        return Err(CodecError::InvalidData(
                            "Invalid Ogg Opus EOS granule or lacing".to_string(),
                        ));
                    }
                    let expected_48k = (page.granule - i64::from(state.pre_skip)) as u64;
                    total_samples_48k =
                        total_samples_48k.checked_add(expected_48k).ok_or_else(|| {
                            CodecError::InvalidData("Ogg Opus total sample overflow".to_string())
                        })?;
                    streams.push(OggOpusLogicalStream {
                        byte_start: state.byte_start,
                        byte_end: page.end,
                        serial: state.serial,
                        channels: state.channels,
                        pre_skip: state.pre_skip,
                        input_sample_rate: state.input_sample_rate,
                        final_granule: page.granule,
                        expected_samples_48k: expected_48k,
                    });
                    active = None;
                }
            }
        }
        offset = page.end;
    }

    if active.is_some() || streams.is_empty() {
        return Err(CodecError::TruncatedStream(
            "Ogg Opus stream has no final page".to_string(),
        ));
    }
    let channels = expected_channels.unwrap_or(0);
    Ok(OggOpusScanResult {
        streams,
        total_samples_48k,
        channels,
    })
}

pub fn single_ogg_opus_length(bytes: &[u8], sample_rate: u32, channels: u8) -> Option<usize> {
    let scan = scan_ogg_opus_single_pass(bytes).ok()?;
    if scan.streams.len() != 1 || scan.channels != channels {
        return None;
    }
    scan.streams[0].expected_samples_at_rate(sample_rate)
}

pub struct StreamingOpusTrimmer {
    remaining_pre_skip: usize,
    remaining_output: Option<usize>,
}

impl StreamingOpusTrimmer {
    pub fn new(pre_skip: usize, total_output_frames: Option<usize>) -> Self {
        Self {
            remaining_pre_skip: pre_skip,
            remaining_output: total_output_frames,
        }
    }

    pub fn from_stream(
        stream: &OggOpusLogicalStream,
        sample_rate: u32,
        decoder_handles_pre_skip: bool,
    ) -> Result<Self, CodecError> {
        let pre_skip = if decoder_handles_pre_skip {
            0
        } else {
            usize::from(stream.pre_skip)
        };
        let total = stream
            .expected_samples_at_rate(sample_rate)
            .ok_or_else(|| {
                CodecError::InvalidData("Invalid Opus sample rate scaling".to_string())
            })?;
        Ok(Self::new(pre_skip, Some(total)))
    }

    pub fn trim_chunk_in_place(&mut self, channels: &mut [Vec<f32>]) -> usize {
        let input_frames = channels.first().map_or(0, Vec::len);
        if input_frames == 0 {
            return 0;
        }
        let skip = self.remaining_pre_skip.min(input_frames);
        self.remaining_pre_skip -= skip;
        let available = input_frames - skip;
        let keep = match self.remaining_output {
            Some(rem) => {
                let take = available.min(rem);
                self.remaining_output = Some(rem - take);
                take
            }
            None => available,
        };
        for ch in channels.iter_mut() {
            if skip > 0 {
                ch.drain(0..skip);
            }
            ch.truncate(keep);
        }
        keep
    }

    pub fn remaining_output(&self) -> Option<usize> {
        self.remaining_output
    }
}
