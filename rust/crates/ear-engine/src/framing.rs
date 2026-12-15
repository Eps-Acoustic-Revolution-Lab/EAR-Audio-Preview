use std::io::{ErrorKind, Read, Write};

use ear_core::{EarError, EarResult, JobId};
use ear_protocol::{EarbFrame, EarbHeader, FrameFlags, EARB_HEADER_SIZE, META_LEN_PREFIX_BYTES};

use crate::commands::EncodedResponse;

pub const MAX_FRAME_PAYLOAD_BYTES: usize = 256 * 1024 * 1024;

pub fn write_encoded_response<W: Write>(
    writer: &mut W,
    job_id: JobId,
    response: &EncodedResponse,
) -> EarResult<()> {
    let meta_bytes = serde_json::to_vec(&response.meta)
        .map_err(|err| EarError::ProtocolError(format!("meta json encode failed: {err}")))?;
    let meta_len = u32::try_from(meta_bytes.len()).map_err(|_| {
        EarError::ProtocolError("meta json length exceeds u32::MAX bytes".to_string())
    })?;
    let payload_len = META_LEN_PREFIX_BYTES
        .checked_add(meta_bytes.len())
        .and_then(|n| n.checked_add(response.binary.len()))
        .ok_or_else(|| EarError::ProtocolError("response payload length overflow".to_string()))?;
    let payload_len_u32 = u32::try_from(payload_len).map_err(|_| {
        EarError::ProtocolError("response payload exceeds u32::MAX bytes".to_string())
    })?;
    let header = EarbHeader::new(
        response.kind,
        response.flags.with(FrameFlags::BINARY_ENVELOPE),
        job_id,
        payload_len_u32,
    );
    writer.write_all(&header.encode())?;
    writer.write_all(&meta_len.to_le_bytes())?;
    writer.write_all(&meta_bytes)?;
    if !response.binary.is_empty() {
        writer.write_all(&response.binary)?;
    }
    writer.flush()?;
    Ok(())
}

pub fn write_earb_frame<W: Write>(writer: &mut W, frame: &EarbFrame) -> EarResult<()> {
    let declared = frame.header.payload_len as usize;
    if declared != frame.payload.len() {
        return Err(EarError::BufferLengthMismatch {
            expected: declared,
            actual: frame.payload.len(),
        });
    }
    writer.write_all(&frame.header.encode())?;
    if !frame.payload.is_empty() {
        writer.write_all(&frame.payload)?;
    }
    writer.flush()?;
    Ok(())
}

pub fn read_earb_frame<R: Read>(reader: &mut R) -> EarResult<Option<EarbFrame>> {
    let mut header_buf = [0_u8; EARB_HEADER_SIZE];
    let mut read_so_far = 0_usize;
    while read_so_far < EARB_HEADER_SIZE {
        match reader.read(&mut header_buf[read_so_far..]) {
            Ok(0) => {
                if read_so_far == 0 {
                    return Ok(None);
                }
                return Err(EarError::ProtocolError(format!(
                    "unexpected EOF inside EARB header after {read_so_far} bytes"
                )));
            }
            Ok(n) => read_so_far += n,
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(err) => return Err(EarError::from(err)),
        }
    }
    let header = EarbHeader::decode(&header_buf)?;
    let payload_len = header.payload_len as usize;
    if payload_len > MAX_FRAME_PAYLOAD_BYTES {
        return Err(EarError::ProtocolError(format!(
            "EARB payload length {payload_len} exceeds limit {MAX_FRAME_PAYLOAD_BYTES}"
        )));
    }
    let mut payload = vec![0_u8; payload_len];
    if payload_len > 0 {
        reader.read_exact(&mut payload)?;
    }
    Ok(Some(EarbFrame { header, payload }))
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use ear_core::JobId;
    use ear_protocol::{FrameFlags, FrameKind};

    use super::*;

    #[test]
    fn stdio_frame_reader_handles_sequence_and_clean_eof() -> EarResult<()> {
        let mut wire = Vec::new();
        let f1 = EarbFrame::new(
            FrameKind::Command,
            FrameFlags::BINARY_ENVELOPE,
            JobId::new(1),
            b"hello".to_vec(),
        )?;
        let f2 = EarbFrame::new(
            FrameKind::Progress,
            FrameFlags::FINAL_CHUNK.with(FrameFlags::BINARY_ENVELOPE),
            JobId::new(2),
            b"world".to_vec(),
        )?;
        write_earb_frame(&mut wire, &f1)?;
        write_earb_frame(&mut wire, &f2)?;

        let mut cursor = Cursor::new(wire);
        assert_eq!(read_earb_frame(&mut cursor)?, Some(f1));
        assert_eq!(read_earb_frame(&mut cursor)?, Some(f2));
        assert_eq!(read_earb_frame(&mut cursor)?, None);
        Ok(())
    }
}
