use ear_core::{EarError, EarResult, JobId};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::frame::{EarbFrame, FrameFlags, FrameKind};
use crate::schema::{
    AlignmentRequest, AlignmentResultSchema, EngineConfig, HarmonicRequest, HarmonicResultHeader,
    LoudnessRequest, LoudnessSummary, SequenceRequest, SequenceResultHeader, StftRequest,
    StftResultHeader,
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ProtocolCommand {
    Configure(EngineConfig),
    ComputeStft(StftRequest),
    ComputeLoudness(LoudnessRequest),
    ComputeSequence(SequenceRequest),
    ComputeHarmonic(HarmonicRequest),
    ComputeAlignment(AlignmentRequest),
    CancelJob { target_job_id: JobId },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ProtocolEvent {
    Progress { percent: f32, stage: String },
    StftReady(StftResultHeader),
    LoudnessReady(LoudnessSummary),
    SequenceReady(SequenceResultHeader),
    HarmonicReady(HarmonicResultHeader),
    AlignmentReady(AlignmentResultSchema),
    Cancelled { job_id: JobId },
    Error { code: String, message: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RequestEnvelope {
    pub job_id: JobId,
    pub track_id: String,
    pub audio_revision: u64,
    pub settings_revision: u64,
    pub command: ProtocolCommand,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResponseEnvelope {
    pub job_id: JobId,
    pub track_id: String,
    pub audio_revision: u64,
    pub settings_revision: u64,
    pub event: ProtocolEvent,
}

pub fn pack_json_frame<T: Serialize>(
    kind: FrameKind,
    flags: FrameFlags,
    job_id: JobId,
    value: &T,
) -> EarResult<EarbFrame> {
    let payload = serde_json::to_vec(value)
        .map_err(|err| EarError::ProtocolError(format!("json encode failed: {err}")))?;
    EarbFrame::new(kind, flags, job_id, payload)
}

pub fn unpack_json_frame<T: DeserializeOwned>(frame: &EarbFrame) -> EarResult<T> {
    serde_json::from_slice(&frame.payload)
        .map_err(|err| EarError::ProtocolError(format!("json decode failed: {err}")))
}

#[cfg(test)]
mod tests {
    use ear_core::{DbFs, SampleRateHz, Seconds};

    use super::*;
    use crate::schema::{FrequencyScale, WindowKind};

    #[test]
    fn request_and_response_envelopes_round_trip_in_earb_frames() -> EarResult<()> {
        let req = RequestEnvelope {
            job_id: JobId::new(12),
            track_id: "track-a".to_string(),
            audio_revision: 3,
            settings_revision: 5,
            command: ProtocolCommand::ComputeStft(StftRequest {
                sample_rate: SampleRateHz::new(48_000)?,
                window_size: 2048,
                window_type: WindowKind::Hann,
                hop_size: 512,
                min_time: Seconds::ZERO,
                max_time: Seconds::new(60.0)?,
                min_freq_hz: 20.0,
                max_freq_hz: 20_000.0,
                frequency_scale: FrequencyScale::Hybrid,
                mel_bins: Some(128),
            }),
        };
        let frame = pack_json_frame(
            FrameKind::Command,
            FrameFlags::FINAL_CHUNK,
            req.job_id,
            &req,
        )?;
        let bytes = frame.encode_to_vec()?;
        let decoded_frame = EarbFrame::decode(&bytes)?;
        let decoded_req: RequestEnvelope = unpack_json_frame(&decoded_frame)?;
        assert_eq!(decoded_req, req);

        let resp = ResponseEnvelope {
            job_id: req.job_id,
            track_id: req.track_id,
            audio_revision: req.audio_revision,
            settings_revision: req.settings_revision,
            event: ProtocolEvent::StftReady(StftResultHeader {
                frame_count: 1024,
                bin_count: 513,
                sample_rate: SampleRateHz::new(48_000)?,
                hop_size: 512,
                min_freq_hz: 20.0,
                max_freq_hz: 20_000.0,
                db_floor: DbFs::new(-100.0)?,
                db_ceiling: DbFs::ZERO,
            }),
        };
        let resp_frame = pack_json_frame(
            FrameKind::StftTile,
            FrameFlags::FINAL_CHUNK,
            resp.job_id,
            &resp,
        )?;
        let decoded_resp: ResponseEnvelope = unpack_json_frame(&resp_frame)?;
        assert_eq!(decoded_resp, resp);
        Ok(())
    }
}
