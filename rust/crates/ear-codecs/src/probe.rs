use std::fs::File;
use std::io::{Cursor, Read};
use std::path::Path;

use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::error::CodecError;
use crate::ogg_opus::scan_ogg_opus_single_pass;
use crate::sphere::parse_sphere_header;

const RIFF_MAGIC: u32 = 0x4646_4952;
const WAVE_MAGIC: u32 = 0x4556_4157;
const FMT_MAGIC: u32 = 0x2074_6d66;
const DATA_MAGIC: u32 = 0x6174_6164;
const OGG_MAGIC: u32 = 0x5367_674f;
const FAST_HEADER_BYTES: usize = 65_536;

const ADTS_SAMPLE_RATES: [u32; 13] = [
    96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000,
    7_350,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioFormat {
    Wav,
    Flac,
    Mp3,
    OggVorbis,
    OggOpus,
    M4a,
    Aac,
    Sphere,
    Unknown,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AudioMetadata {
    pub format: AudioFormat,
    pub sample_rate: u32,
    pub channels: u16,
    pub bit_depth: Option<u16>,
    pub total_frames: Option<u64>,
    pub duration_secs: Option<f64>,
    pub encoding: String,
    pub file_size: u64,
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

pub fn probe_wav_header(bytes: &[u8], file_size: u64) -> Option<AudioMetadata> {
    if bytes.len() < 12
        || read_u32_le(bytes, 0)? != RIFF_MAGIC
        || read_u32_le(bytes, 8)? != WAVE_MAGIC
    {
        return None;
    }
    let mut off = 12usize;
    let mut audio_format = None;
    let mut channels = 0u16;
    let mut sample_rate = 0u32;
    let mut block_align = 0u16;
    let mut bit_depth = None;
    let mut data_bytes: Option<u64> = None;

    while off + 8 <= bytes.len() {
        let id = read_u32_le(bytes, off)?;
        let size = read_u32_le(bytes, off + 4)? as usize;
        let payload_start = off + 8;
        if id == FMT_MAGIC && size >= 16 && payload_start + 16 <= bytes.len() {
            let fmt_tag = read_u16_le(bytes, payload_start)?;
            channels = read_u16_le(bytes, payload_start + 2)?;
            sample_rate = read_u32_le(bytes, payload_start + 4)?;
            block_align = read_u16_le(bytes, payload_start + 12)?;
            let bits = read_u16_le(bytes, payload_start + 14)?;
            audio_format = Some(fmt_tag);
            if (1..=64).contains(&bits) && matches!(fmt_tag, 1 | 3 | 0xfffe) {
                bit_depth = Some(bits);
            }
        } else if id == DATA_MAGIC {
            data_bytes = Some(size as u64);
            break;
        }
        let step = size.saturating_add(size & 1);
        off = payload_start.checked_add(step)?;
    }

    let fmt_tag = audio_format?;
    if channels == 0 || sample_rate == 0 {
        return None;
    }
    let total_frames = match (data_bytes, block_align) {
        (Some(db), ba) if ba > 0 => Some(db / u64::from(ba)),
        _ => None,
    };
    let duration_secs = total_frames.map(|f| f as f64 / f64::from(sample_rate));
    let encoding = match fmt_tag {
        1 => "PCM",
        3 => "IEEE_FLOAT",
        0xfffe => "EXTENSIBLE",
        _ => "WAV",
    }
    .to_string();

    Some(AudioMetadata {
        format: AudioFormat::Wav,
        sample_rate,
        channels,
        bit_depth,
        total_frames,
        duration_secs,
        encoding,
        file_size,
    })
}

pub fn probe_flac_header(bytes: &[u8], file_size: u64) -> Option<AudioMetadata> {
    if bytes.len() < 42 || &bytes[..4] != b"fLaC" {
        return None;
    }
    let block_type = bytes[4] & 0x7f;
    let block_len =
        ((usize::from(bytes[5])) << 16) | ((usize::from(bytes[6])) << 8) | usize::from(bytes[7]);
    if block_type != 0 || block_len != 34 {
        return None;
    }
    let si = &bytes[8..42];
    let packed = u64::from_be_bytes([
        si[10], si[11], si[12], si[13], si[14], si[15], si[16], si[17],
    ]);
    let sample_rate = ((packed >> 44) & 0x000f_ffff) as u32;
    let channels = (((packed >> 41) & 0x7) as u16) + 1;
    let bit_depth = (((packed >> 36) & 0x1f) as u16) + 1;
    let total_samples = packed & 0x000f_ffff_ffff;
    if sample_rate == 0 || !(4..=32).contains(&bit_depth) {
        return None;
    }
    let total_frames = if total_samples > 0 {
        Some(total_samples)
    } else {
        None
    };
    let duration_secs = total_frames.map(|f| f as f64 / f64::from(sample_rate));
    Some(AudioMetadata {
        format: AudioFormat::Flac,
        sample_rate,
        channels,
        bit_depth: Some(bit_depth),
        total_frames,
        duration_secs,
        encoding: "FLAC".to_string(),
        file_size,
    })
}

pub fn probe_sphere_header(bytes: &[u8], file_size: u64) -> Option<AudioMetadata> {
    if bytes.len() < 16 || !bytes.starts_with(b"NIST_1A\n") {
        return None;
    }
    let header = parse_sphere_header(bytes).ok()?;
    Some(AudioMetadata {
        format: AudioFormat::Sphere,
        sample_rate: header.sample_rate,
        channels: header.channels as u16,
        bit_depth: Some(header.bit_depth),
        total_frames: Some(header.sample_count as u64),
        duration_secs: Some(header.duration_secs()),
        encoding: "PCM".to_string(),
        file_size,
    })
}

fn probe_ogg_opus_header(bytes: &[u8], file_size: u64) -> Option<AudioMetadata> {
    if bytes.len() < 47 || read_u32_le(bytes, 0)? != OGG_MAGIC {
        return None;
    }
    let segments = usize::from(bytes[26]);
    let payload_start = 27 + segments;
    if payload_start + 19 > bytes.len() || &bytes[payload_start..payload_start + 8] != b"OpusHead" {
        return None;
    }
    let channels = u16::from(bytes[payload_start + 9]);
    let total_frames = scan_ogg_opus_single_pass(bytes)
        .ok()
        .map(|scan| scan.total_samples_48k);
    let duration_secs = total_frames.map(|f| f as f64 / 48_000.0);
    Some(AudioMetadata {
        format: AudioFormat::OggOpus,
        sample_rate: 48_000,
        channels,
        bit_depth: None,
        total_frames,
        duration_secs,
        encoding: "OPUS".to_string(),
        file_size,
    })
}

fn probe_adts_header(bytes: &[u8], file_size: u64) -> Option<AudioMetadata> {
    if bytes.len() < 7 || bytes[0] != 0xff || (bytes[1] & 0xf6) != 0xf0 {
        return None;
    }
    let sr_idx = usize::from((bytes[2] >> 2) & 0x0f);
    let sample_rate = *ADTS_SAMPLE_RATES.get(sr_idx)?;
    let ch_cfg = ((bytes[2] & 0x01) << 2) | ((bytes[3] >> 6) & 0x03);
    let channels = match ch_cfg {
        1..=6 => u16::from(ch_cfg),
        7 => 8,
        _ => return None,
    };
    Some(AudioMetadata {
        format: AudioFormat::Aac,
        sample_rate,
        channels,
        bit_depth: None,
        total_frames: None,
        duration_secs: None,
        encoding: "AAC".to_string(),
        file_size,
    })
}

fn classify_format(ext_hint: Option<&str>, codec_name: &str) -> AudioFormat {
    let ext = ext_hint
        .unwrap_or("")
        .trim_start_matches('.')
        .to_ascii_lowercase();
    match ext.as_str() {
        "wav" => AudioFormat::Wav,
        "flac" => AudioFormat::Flac,
        "mp3" => AudioFormat::Mp3,
        "m4a" | "mp4" => AudioFormat::M4a,
        "aac" => AudioFormat::Aac,
        "opus" => AudioFormat::OggOpus,
        "sph" => AudioFormat::Sphere,
        "ogg" => {
            if codec_name.contains("opus") {
                AudioFormat::OggOpus
            } else {
                AudioFormat::OggVorbis
            }
        }
        _ => {
            if codec_name.contains("vorbis") {
                AudioFormat::OggVorbis
            } else if codec_name.contains("aac") {
                AudioFormat::Aac
            } else if codec_name.contains("mp3") {
                AudioFormat::Mp3
            } else if codec_name.contains("flac") {
                AudioFormat::Flac
            } else if codec_name.contains("pcm") {
                AudioFormat::Wav
            } else {
                AudioFormat::Unknown
            }
        }
    }
}

fn probe_with_symphonia(
    mss: MediaSourceStream,
    ext_hint: Option<&str>,
    file_size: u64,
) -> Result<AudioMetadata, CodecError> {
    let mut hint = Hint::new();
    if let Some(ext) = ext_hint {
        hint.with_extension(ext.trim_start_matches('.'));
    }
    let mut probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| CodecError::UnsupportedFormat(e.to_string()))?;
    let (track_id, params) = {
        let track = probed
            .format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| CodecError::UnsupportedFormat("No supported audio track".to_string()))?;
        (track.id, track.codec_params.clone())
    };
    let mut sample_rate = params.sample_rate;
    let mut channels = params.channels.map(|c| c.count() as u16).or_else(|| {
        params
            .channel_layout
            .map(|l| l.into_channels().count() as u16)
    });
    if sample_rate.is_none() || channels.is_none() {
        let mut decoder = symphonia::default::get_codecs()
            .make(&params, &DecoderOptions::default())
            .map_err(|e| CodecError::UnsupportedFormat(e.to_string()))?;
        while let Ok(packet) = probed.format.next_packet() {
            if packet.track_id() != track_id {
                continue;
            }
            if let Ok(decoded) = decoder.decode(&packet) {
                let spec = decoded.spec();
                if sample_rate.is_none() {
                    sample_rate = Some(spec.rate);
                }
                if channels.is_none() {
                    channels = Some(spec.channels.count() as u16);
                }
                break;
            }
        }
    }
    let sample_rate =
        sample_rate.ok_or_else(|| CodecError::InvalidHeader("Missing sample rate".to_string()))?;
    let channels =
        channels.ok_or_else(|| CodecError::InvalidHeader("Missing channel count".to_string()))?;
    let bit_depth = params.bits_per_sample.map(|b| b as u16);
    let total_frames = params.n_frames;
    let duration_secs = total_frames.map(|f| f as f64 / f64::from(sample_rate));
    let codec_str = format!("{:?}", params.codec).to_ascii_lowercase();
    let format = classify_format(ext_hint, &codec_str);
    let encoding = match format {
        AudioFormat::Wav | AudioFormat::Sphere => "PCM",
        AudioFormat::Flac => "FLAC",
        AudioFormat::Mp3 => "MP3",
        AudioFormat::OggVorbis => "VORBIS",
        AudioFormat::OggOpus => "OPUS",
        AudioFormat::M4a | AudioFormat::Aac => "AAC",
        AudioFormat::Unknown => "UNKNOWN",
    }
    .to_string();
    Ok(AudioMetadata {
        format,
        sample_rate,
        channels,
        bit_depth,
        total_frames,
        duration_secs,
        encoding,
        file_size,
    })
}

pub fn probe_bytes(bytes: &[u8], ext_hint: Option<&str>) -> Result<AudioMetadata, CodecError> {
    let file_size = bytes.len() as u64;
    if let Some(meta) = probe_wav_header(bytes, file_size) {
        return Ok(meta);
    }
    if let Some(meta) = probe_flac_header(bytes, file_size) {
        return Ok(meta);
    }
    if let Some(meta) = probe_sphere_header(bytes, file_size) {
        return Ok(meta);
    }
    if let Some(meta) = probe_ogg_opus_header(bytes, file_size) {
        return Ok(meta);
    }
    let ext = ext_hint
        .unwrap_or("")
        .trim_start_matches('.')
        .to_ascii_lowercase();
    if ext == "aac" {
        if let Some(meta) = probe_adts_header(bytes, file_size) {
            return Ok(meta);
        }
    }
    let mss = MediaSourceStream::new(Box::new(Cursor::new(bytes.to_vec())), Default::default());
    probe_with_symphonia(mss, ext_hint, file_size)
}

pub fn probe_file(path: &Path) -> Result<AudioMetadata, CodecError> {
    let mut file = File::open(path)?;
    let file_size = file.metadata()?.len();
    let ext_hint = path.extension().and_then(|s| s.to_str());
    let prefix_len = (file_size as usize).min(FAST_HEADER_BYTES);
    let mut prefix = vec![0u8; prefix_len];
    file.read_exact(&mut prefix)?;
    if let Some(meta) = probe_wav_header(&prefix, file_size) {
        return Ok(meta);
    }
    if let Some(meta) = probe_flac_header(&prefix, file_size) {
        return Ok(meta);
    }
    if let Some(meta) = probe_sphere_header(&prefix, file_size) {
        return Ok(meta);
    }
    let ext = ext_hint.unwrap_or("").to_ascii_lowercase();
    if ext == "aac" {
        if let Some(meta) = probe_adts_header(&prefix, file_size) {
            return Ok(meta);
        }
    }
    if prefix.len() >= 47 && read_u32_le(&prefix, 0) == Some(OGG_MAGIC) {
        let segs = usize::from(prefix[26]);
        let start = 27 + segs;
        if start + 8 <= prefix.len() && &prefix[start..start + 8] == b"OpusHead" {
            let full_bytes = std::fs::read(path)?;
            if let Some(meta) = probe_ogg_opus_header(&full_bytes, file_size) {
                return Ok(meta);
            }
        }
    }
    let reopen = File::open(path)?;
    let mss = MediaSourceStream::new(Box::new(reopen), Default::default());
    probe_with_symphonia(mss, ext_hint, file_size)
}
