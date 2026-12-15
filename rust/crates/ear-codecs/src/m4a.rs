use crate::error::CodecError;

const HANDLER_SOUN: u32 = 0x736f_756e;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct M4aPresentation {
    pub start: usize,
    pub length: usize,
}

#[derive(Debug, Clone, Copy)]
struct Mp4Box {
    box_type: [u8; 4],
    start: usize,
    end: usize,
}

fn read_u32_be(data: &[u8], offset: usize) -> Result<u32, CodecError> {
    let slice = data
        .get(offset..offset + 4)
        .ok_or_else(|| CodecError::TruncatedStream("Truncated M4A u32".to_string()))?;
    Ok(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_i32_be(data: &[u8], offset: usize) -> Result<i32, CodecError> {
    let slice = data
        .get(offset..offset + 4)
        .ok_or_else(|| CodecError::TruncatedStream("Truncated M4A i32".to_string()))?;
    Ok(i32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_i16_be(data: &[u8], offset: usize) -> Result<i16, CodecError> {
    let slice = data
        .get(offset..offset + 2)
        .ok_or_else(|| CodecError::TruncatedStream("Truncated M4A i16".to_string()))?;
    Ok(i16::from_be_bytes([slice[0], slice[1]]))
}

fn list_children(data: &[u8], start: usize, end: usize) -> Result<Vec<Mp4Box>, CodecError> {
    let mut out = Vec::new();
    let mut at = start;
    while at < end {
        if at + 8 > end {
            return Err(CodecError::TruncatedStream("Truncated M4A box".to_string()));
        }
        let size = read_u32_be(data, at)? as usize;
        let box_type = [data[at + 4], data[at + 5], data[at + 6], data[at + 7]];
        if size == 1 {
            return Err(CodecError::UnsupportedFormat(
                "Extended M4A boxes are not supported".to_string(),
            ));
        }
        let next = if size == 0 {
            end
        } else {
            at.saturating_add(size)
        };
        if next > end || next < at + 8 {
            return Err(CodecError::InvalidHeader(
                "Invalid M4A box size".to_string(),
            ));
        }
        out.push(Mp4Box {
            box_type,
            start: at + 8,
            end: next,
        });
        at = next;
    }
    Ok(out)
}

fn find_child(data: &[u8], parent: Mp4Box, tag: &[u8; 4]) -> Result<Option<Mp4Box>, CodecError> {
    let items = list_children(data, parent.start, parent.end)?;
    Ok(items.into_iter().find(|b| &b.box_type == tag))
}

fn check_full_box(data: &[u8], mp4_box: Mp4Box, min_size: usize) -> Result<(), CodecError> {
    if mp4_box.end - mp4_box.start < min_size || data[mp4_box.start] != 0 {
        return Err(CodecError::InvalidHeader(
            "Unsupported or truncated M4A full box".to_string(),
        ));
    }
    Ok(())
}

fn read_box_ascii(data: &[u8], mp4_box: Mp4Box, skip: usize) -> Result<&str, CodecError> {
    let len = mp4_box.end - mp4_box.start;
    if len < skip || len > 4096 {
        return Err(CodecError::InvalidHeader(
            "Invalid M4A metadata length".to_string(),
        ));
    }
    std::str::from_utf8(&data[mp4_box.start + skip..mp4_box.end])
        .map_err(|_| CodecError::InvalidHeader("Invalid M4A metadata ASCII".to_string()))
}

struct GaplessRange {
    start: usize,
    padding: usize,
    length: usize,
}

fn parse_itunes_gapless(data: &[u8], moov: Mp4Box) -> Result<Option<GaplessRange>, CodecError> {
    let Some(udta) = find_child(data, moov, b"udta")? else {
        return Ok(None);
    };
    let Some(meta) = find_child(data, udta, b"meta")? else {
        return Ok(None);
    };
    check_full_box(data, meta, 4)?;
    let meta_inner = Mp4Box {
        box_type: meta.box_type,
        start: meta.start + 4,
        end: meta.end,
    };
    let Some(ilst) = find_child(data, meta_inner, b"ilst")? else {
        return Ok(None);
    };
    for item in list_children(data, ilst.start, ilst.end)? {
        if &item.box_type != b"----" {
            continue;
        }
        let Some(name) = find_child(data, item, b"name")? else {
            continue;
        };
        if read_box_ascii(data, name, 4)? != "iTunSMPB" {
            continue;
        }
        let value = find_child(data, item, b"data")?
            .ok_or_else(|| CodecError::InvalidHeader("M4A iTunSMPB has no data".to_string()))?;
        let text = read_box_ascii(data, value, 8)?;
        let fields: Vec<&str> = text.split_whitespace().collect();
        if fields.len() < 4 {
            return Err(CodecError::InvalidHeader(
                "Invalid M4A gapless metadata".to_string(),
            ));
        }
        let start = usize::from_str_radix(fields[1], 16)
            .map_err(|_| CodecError::InvalidHeader("Invalid M4A gapless start".to_string()))?;
        let padding = usize::from_str_radix(fields[2], 16)
            .map_err(|_| CodecError::InvalidHeader("Invalid M4A gapless padding".to_string()))?;
        let length = usize::from_str_radix(fields[3], 16)
            .map_err(|_| CodecError::InvalidHeader("Invalid M4A gapless length".to_string()))?;
        if length == 0 {
            return Err(CodecError::InvalidHeader(
                "Invalid M4A gapless sample range".to_string(),
            ));
        }
        return Ok(Some(GaplessRange {
            start,
            padding,
            length,
        }));
    }
    Ok(None)
}

fn find_single_audio_track(data: &[u8], moov: Mp4Box) -> Result<Mp4Box, CodecError> {
    let mut audio_tracks = Vec::new();
    for track in list_children(data, moov.start, moov.end)? {
        if &track.box_type != b"trak" {
            continue;
        }
        let Some(mdia) = find_child(data, track, b"mdia")? else {
            continue;
        };
        let Some(hdlr) = find_child(data, mdia, b"hdlr")? else {
            continue;
        };
        if hdlr.end - hdlr.start >= 12 && read_u32_be(data, hdlr.start + 8)? == HANDLER_SOUN {
            audio_tracks.push(track);
        }
    }
    if audio_tracks.len() != 1 {
        return Err(CodecError::UnsupportedFormat(
            "M4A decoder requires exactly one audio track".to_string(),
        ));
    }
    Ok(audio_tracks[0])
}

pub fn m4a_presentation(
    data: &[u8],
    sample_rate: u32,
    decoded_samples: Option<usize>,
) -> Result<M4aPresentation, CodecError> {
    if sample_rate == 0 {
        return Err(CodecError::InvalidHeader(
            "Invalid M4A sample rate".to_string(),
        ));
    }
    let root = Mp4Box {
        box_type: *b"root",
        start: 0,
        end: data.len(),
    };
    let moov = find_child(data, root, b"moov")?
        .ok_or_else(|| CodecError::InvalidHeader("M4A has no movie metadata".to_string()))?;
    let track = find_single_audio_track(data, moov)?;
    if let Some(gapless) = parse_itunes_gapless(data, moov)? {
        if let Some(decoded) = decoded_samples {
            if gapless.start + gapless.length + gapless.padding != decoded {
                return Err(CodecError::InvalidData(
                    "M4A gapless metadata does not match decoded audio".to_string(),
                ));
            }
        }
        return Ok(M4aPresentation {
            start: gapless.start,
            length: gapless.length,
        });
    }
    let mdia = find_child(data, track, b"mdia")?
        .ok_or_else(|| CodecError::InvalidHeader("M4A has no mdia box".to_string()))?;
    let mdhd = find_child(data, mdia, b"mdhd")?
        .ok_or_else(|| CodecError::InvalidHeader("M4A has no media timing".to_string()))?;
    check_full_box(data, mdhd, 24)?;
    let media_scale = read_u32_be(data, mdhd.start + 12)?;
    if media_scale == 0 {
        return Err(CodecError::InvalidHeader(
            "Invalid M4A media timescale".to_string(),
        ));
    }
    let minf = find_child(data, mdia, b"minf")?
        .ok_or_else(|| CodecError::InvalidHeader("M4A has no minf box".to_string()))?;
    let stbl = find_child(data, minf, b"stbl")?
        .ok_or_else(|| CodecError::InvalidHeader("M4A has no stbl box".to_string()))?;
    let stts = find_child(data, stbl, b"stts")?.ok_or_else(|| {
        CodecError::UnsupportedFormat("Fragmented M4A timing unsupported".to_string())
    })?;
    check_full_box(data, stts, 8)?;
    let count = read_u32_be(data, stts.start + 4)? as usize;
    if count > (stts.end - stts.start - 8) / 8 {
        return Err(CodecError::TruncatedStream(
            "Truncated M4A sample timing".to_string(),
        ));
    }
    let mut media_duration = 0u64;
    for i in 0..count {
        let sample_count = u64::from(read_u32_be(data, stts.start + 8 + i * 8)?);
        let sample_delta = u64::from(read_u32_be(data, stts.start + 12 + i * 8)?);
        media_duration = media_duration
            .checked_add(sample_count.saturating_mul(sample_delta))
            .ok_or_else(|| CodecError::InvalidHeader("M4A duration overflow".to_string()))?;
    }
    if media_duration == 0 {
        return Err(CodecError::InvalidHeader(
            "Invalid M4A media duration".to_string(),
        ));
    }
    let mut start = 0usize;
    let mut length = ((media_duration as f64 * f64::from(sample_rate)) / f64::from(media_scale))
        .round() as usize;
    if let Some(edts) = find_child(data, track, b"edts")? {
        if let Some(edit) = find_child(data, edts, b"elst")? {
            check_full_box(data, edit, 20)?;
            let entry_count = read_u32_be(data, edit.start + 4)?;
            let rate_int = read_i16_be(data, edit.start + 16)?;
            let rate_frac = read_i16_be(data, edit.start + 18)?;
            if entry_count != 1 || rate_int != 1 || rate_frac != 0 {
                return Err(CodecError::UnsupportedFormat(
                    "Only one M4A edit at normal speed is supported".to_string(),
                ));
            }
            let media_time = read_i32_be(data, edit.start + 12)?;
            if media_time < 0 {
                return Err(CodecError::UnsupportedFormat(
                    "Empty M4A edits are not supported".to_string(),
                ));
            }
            let mvhd = find_child(data, moov, b"mvhd")?.ok_or_else(|| {
                CodecError::InvalidHeader("M4A has no movie timescale".to_string())
            })?;
            check_full_box(data, mvhd, 20)?;
            let movie_scale = read_u32_be(data, mvhd.start + 12)?;
            if movie_scale == 0 {
                return Err(CodecError::InvalidHeader(
                    "Invalid M4A movie timescale".to_string(),
                ));
            }
            start = ((media_time as f64 * f64::from(sample_rate)) / f64::from(media_scale)).round()
                as usize;
            let remaining = length.saturating_sub(start);
            let segment_dur = f64::from(read_u32_be(data, edit.start + 8)?);
            let edit_len =
                ((segment_dur * f64::from(sample_rate)) / f64::from(movie_scale)).round() as usize;
            length = remaining.min(edit_len);
        }
    }
    if length == 0 {
        return Err(CodecError::InvalidHeader(
            "Invalid M4A presentation range".to_string(),
        ));
    }
    Ok(M4aPresentation { start, length })
}
