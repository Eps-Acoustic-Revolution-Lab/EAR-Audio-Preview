use cpal::traits::{DeviceTrait, HostTrait};
use cpal::{Device, SampleFormat, SupportedStreamConfig};
use serde::{Deserialize, Serialize};
use thiserror::Error;

const STANDARD_SAMPLE_RATES: [u32; 6] = [44_100, 48_000, 88_200, 96_000, 176_400, 192_000];

const LOOPBACK_KEYWORDS: [&str; 10] = [
    "blackhole",
    "loopback",
    "soundflower",
    "vb-cable",
    "vbcable",
    "virtual",
    "aggregate",
    "multi-output",
    "background music",
    "existential",
];

#[derive(Debug, Error)]
pub enum DeviceError {
    #[error("failed to enumerate CoreAudio devices: {0}")]
    EnumerationFailed(String),
    #[error("no audio device found: {0}")]
    DeviceNotFound(String),
    #[error("failed to query device stream config: {0}")]
    ConfigUnavailable(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioDeviceInfo {
    pub name: String,
    pub is_default_input: bool,
    pub is_default_output: bool,
    pub is_virtual_loopback: bool,
    pub max_input_channels: u16,
    pub max_output_channels: u16,
    pub default_input_sample_rate: Option<u32>,
    pub default_output_sample_rate: Option<u32>,
    pub supported_input_rates: Vec<u32>,
    pub supported_output_rates: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioDeviceInventory {
    pub host_name: String,
    pub default_input: Option<String>,
    pub default_output: Option<String>,
    pub inputs: Vec<AudioDeviceInfo>,
    pub outputs: Vec<AudioDeviceInfo>,
}

pub fn is_virtual_loopback_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    LOOPBACK_KEYWORDS
        .iter()
        .any(|keyword| lower.contains(keyword))
}

fn collect_supported_rates(min_hz: u32, max_hz: u32, rates: &mut Vec<u32>) {
    for rate in STANDARD_SAMPLE_RATES {
        if rate >= min_hz && rate <= max_hz && !rates.contains(&rate) {
            rates.push(rate);
        }
    }
}

fn inspect_device(
    device: &Device,
    default_input_name: Option<&str>,
    default_output_name: Option<&str>,
) -> AudioDeviceInfo {
    let name = device
        .name()
        .unwrap_or_else(|_| "Unknown CoreAudio Device".to_string());
    let is_default_input = default_input_name.is_some_and(|d| d == name);
    let is_default_output = default_output_name.is_some_and(|d| d == name);
    let is_virtual_loopback = is_virtual_loopback_name(&name);

    let mut max_input_channels = 0_u16;
    let mut supported_input_rates = Vec::new();
    if let Ok(configs) = device.supported_input_configs() {
        for cfg in configs {
            max_input_channels = max_input_channels.max(cfg.channels());
            collect_supported_rates(
                cfg.min_sample_rate().0,
                cfg.max_sample_rate().0,
                &mut supported_input_rates,
            );
        }
    }
    supported_input_rates.sort_unstable();

    let mut max_output_channels = 0_u16;
    let mut supported_output_rates = Vec::new();
    if let Ok(configs) = device.supported_output_configs() {
        for cfg in configs {
            max_output_channels = max_output_channels.max(cfg.channels());
            collect_supported_rates(
                cfg.min_sample_rate().0,
                cfg.max_sample_rate().0,
                &mut supported_output_rates,
            );
        }
    }
    supported_output_rates.sort_unstable();

    let default_input_sample_rate = device
        .default_input_config()
        .ok()
        .map(|cfg| cfg.sample_rate().0);
    let default_output_sample_rate = device
        .default_output_config()
        .ok()
        .map(|cfg| cfg.sample_rate().0);

    if max_input_channels == 0 {
        if let Ok(cfg) = device.default_input_config() {
            max_input_channels = cfg.channels();
        }
    }
    if max_output_channels == 0 {
        if let Ok(cfg) = device.default_output_config() {
            max_output_channels = cfg.channels();
        }
    }

    AudioDeviceInfo {
        name,
        is_default_input,
        is_default_output,
        is_virtual_loopback,
        max_input_channels,
        max_output_channels,
        default_input_sample_rate,
        default_output_sample_rate,
        supported_input_rates,
        supported_output_rates,
    }
}

pub fn enumerate_devices() -> Result<AudioDeviceInventory, DeviceError> {
    let host = cpal::default_host();
    let host_name = format!("{:?}", host.id());
    let default_input = host.default_input_device().and_then(|d| d.name().ok());
    let default_output = host.default_output_device().and_then(|d| d.name().ok());

    let mut inputs = Vec::new();
    let input_iter = host
        .input_devices()
        .map_err(|err| DeviceError::EnumerationFailed(err.to_string()))?;
    for device in input_iter {
        let info = inspect_device(&device, default_input.as_deref(), default_output.as_deref());
        if info.max_input_channels > 0 {
            inputs.push(info);
        }
    }

    let mut outputs = Vec::new();
    let output_iter = host
        .output_devices()
        .map_err(|err| DeviceError::EnumerationFailed(err.to_string()))?;
    for device in output_iter {
        let info = inspect_device(&device, default_input.as_deref(), default_output.as_deref());
        if info.max_output_channels > 0 {
            outputs.push(info);
        }
    }

    Ok(AudioDeviceInventory {
        host_name,
        default_input,
        default_output,
        inputs,
        outputs,
    })
}

pub fn find_input_device(name: Option<&str>) -> Result<Device, DeviceError> {
    let host = cpal::default_host();
    if let Some(target_name) = name {
        let devices = host
            .input_devices()
            .map_err(|err| DeviceError::EnumerationFailed(err.to_string()))?;
        for device in devices {
            if device.name().ok().as_deref() == Some(target_name) {
                return Ok(device);
            }
        }
        return Err(DeviceError::DeviceNotFound(format!(
            "input device '{target_name}' not found"
        )));
    }
    host.default_input_device()
        .ok_or_else(|| DeviceError::DeviceNotFound("no default CoreAudio input device".to_string()))
}

pub fn find_output_device(name: Option<&str>) -> Result<Device, DeviceError> {
    let host = cpal::default_host();
    if let Some(target_name) = name {
        let devices = host
            .output_devices()
            .map_err(|err| DeviceError::EnumerationFailed(err.to_string()))?;
        for device in devices {
            if device.name().ok().as_deref() == Some(target_name) {
                return Ok(device);
            }
        }
        return Err(DeviceError::DeviceNotFound(format!(
            "output device '{target_name}' not found"
        )));
    }
    host.default_output_device().ok_or_else(|| {
        DeviceError::DeviceNotFound("no default CoreAudio output device".to_string())
    })
}

pub fn select_input_config(
    device: &Device,
    preferred_rate_hz: u32,
) -> Result<SupportedStreamConfig, DeviceError> {
    if let Ok(ranges) = device.supported_input_configs() {
        let mut best: Option<(i32, SupportedStreamConfig)> = None;
        for range in ranges {
            let rate =
                preferred_rate_hz.clamp(range.min_sample_rate().0, range.max_sample_rate().0);
            let mut score = 0_i32;
            if range.sample_format() == SampleFormat::F32 {
                score += 40;
            }
            if range.channels() == 2 {
                score += 30;
            } else if range.channels() > 2 {
                score += 20;
            } else {
                score += 10;
            }
            if rate == preferred_rate_hz {
                score += 25;
            }
            let candidate = range.with_sample_rate(cpal::SampleRate(rate));
            if best
                .as_ref()
                .is_none_or(|(best_score, _)| score > *best_score)
            {
                best = Some((score, candidate));
            }
        }
        if let Some((_, cfg)) = best {
            return Ok(cfg);
        }
    }
    device
        .default_input_config()
        .map_err(|err| DeviceError::ConfigUnavailable(err.to_string()))
}

pub fn select_output_config(
    device: &Device,
    preferred_rate_hz: u32,
) -> Result<SupportedStreamConfig, DeviceError> {
    if let Ok(ranges) = device.supported_output_configs() {
        let mut best: Option<(i32, SupportedStreamConfig)> = None;
        for range in ranges {
            let rate =
                preferred_rate_hz.clamp(range.min_sample_rate().0, range.max_sample_rate().0);
            let mut score = 0_i32;
            if range.sample_format() == SampleFormat::F32 {
                score += 40;
            }
            if range.channels() == 2 {
                score += 30;
            } else if range.channels() > 2 {
                score += 20;
            } else {
                score += 10;
            }
            if rate == preferred_rate_hz {
                score += 25;
            }
            let candidate = range.with_sample_rate(cpal::SampleRate(rate));
            if best
                .as_ref()
                .is_none_or(|(best_score, _)| score > *best_score)
            {
                best = Some((score, candidate));
            }
        }
        if let Some((_, cfg)) = best {
            return Ok(cfg);
        }
    }
    device
        .default_output_config()
        .map_err(|err| DeviceError::ConfigUnavailable(err.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_virtual_loopback_device_names() {
        assert!(is_virtual_loopback_name("BlackHole 2ch"));
        assert!(is_virtual_loopback_name("BlackHole 16ch"));
        assert!(is_virtual_loopback_name("Rogue Amoeba Loopback Audio"));
        assert!(is_virtual_loopback_name("Multi-Output Device"));
        assert!(!is_virtual_loopback_name("MacBook Pro Speakers"));
        assert!(!is_virtual_loopback_name("Built-in Microphone"));
    }

    #[test]
    fn enumerates_coreaudio_devices_and_serializes_json() -> Result<(), Box<dyn std::error::Error>>
    {
        let inventory = enumerate_devices()?;
        let json = serde_json::to_string_pretty(&inventory)?;
        assert!(json.contains("host_name"));
        assert!(!inventory.host_name.is_empty());
        Ok(())
    }
}
