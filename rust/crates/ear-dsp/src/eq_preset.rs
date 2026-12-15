use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::biquad::{EqFilterBand, EqFilterType};
use crate::error::DspError;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EqPreset {
    pub name: String,
    pub preamp_db: f64,
    pub filters: Vec<EqFilterBand>,
}

pub fn parse_eq_preset(text: &str, file_name: Option<&str>) -> Result<EqPreset, DspError> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(DspError::PresetParse("empty preset text".to_string()));
    }
    if trimmed.starts_with('{') {
        return parse_json_preset(trimmed, file_name);
    }
    parse_txt_preset(trimmed, file_name)
}

pub fn sanitize_preset_file_name(display_name: &str) -> String {
    let base = slug_file_base(display_name);
    if base.is_empty() {
        return "preset.json".to_string();
    }
    format!("{base}.json")
}

fn map_filter_type(raw: &str) -> EqFilterType {
    match raw.trim().to_ascii_uppercase().as_str() {
        "LOW_SHELF" | "LOWSHELF" | "LSC" | "LS" => EqFilterType::LowShelf,
        "HIGH_SHELF" | "HIGHSHELF" | "HSC" | "HS" => EqFilterType::HighShelf,
        _ => EqFilterType::Peaking,
    }
}

fn slug_file_base(name: &str) -> String {
    let without_ext = match name.rfind('.') {
        Some(idx) if idx > 0 => &name[..idx],
        _ => name,
    };
    let mut out = String::with_capacity(without_ext.len().min(80));
    let mut prev_dash = false;
    for ch in without_ext.chars() {
        let keep = ch.is_alphanumeric() || ch == '_' || ch == '.' || ch == '-';
        if keep {
            if ch == '-' {
                if !prev_dash && !out.is_empty() {
                    out.push('-');
                    prev_dash = true;
                }
            } else {
                out.push(ch);
                prev_dash = false;
            }
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 80 {
            break;
        }
    }
    out.trim_matches('-').to_string()
}

fn auto_preamp_db(filters: &[EqFilterBand]) -> f64 {
    let max_boost = filters
        .iter()
        .filter(|band| band.enabled && band.gain_db > 0.0)
        .map(|band| band.gain_db)
        .fold(0.0_f64, f64::max);
    -max_boost
}

fn parse_json_preset(text: &str, file_name: Option<&str>) -> Result<EqPreset, DspError> {
    let root: Value =
        serde_json::from_str(text).map_err(|err| DspError::PresetParse(err.to_string()))?;
    let obj = root
        .as_object()
        .ok_or_else(|| DspError::PresetParse("json root must be an object".to_string()))?;

    if let Some(profile) = obj.get("profile").and_then(Value::as_object) {
        return extract_profile_object(profile, file_name);
    }
    if obj.contains_key("filters") && obj.contains_key("displayName") {
        return extract_profile_object(obj, file_name);
    }
    if let Some(peq) = obj.get("parametric_eq").and_then(Value::as_object) {
        let raw_filters = peq
            .get("filters")
            .and_then(Value::as_array)
            .ok_or_else(|| DspError::PresetParse("parametric_eq missing filters".to_string()))?;
        let filters = parse_json_filters(raw_filters);
        if filters.is_empty() {
            return Err(DspError::PresetParse(
                "parametric_eq has no filters".to_string(),
            ));
        }
        let preamp_db = peq
            .get("preamp")
            .and_then(Value::as_f64)
            .unwrap_or_else(|| auto_preamp_db(&filters));
        let name = default_preset_name(file_name);
        return Ok(EqPreset {
            name,
            preamp_db,
            filters,
        });
    }

    Err(DspError::PresetParse(
        "unrecognized json preset format".to_string(),
    ))
}

fn extract_profile_object(
    obj: &serde_json::Map<String, Value>,
    file_name: Option<&str>,
) -> Result<EqPreset, DspError> {
    let raw_filters = obj
        .get("filters")
        .and_then(Value::as_array)
        .ok_or_else(|| DspError::PresetParse("profile missing filters array".to_string()))?;
    let filters = parse_json_filters(raw_filters);
    let preamp_db = obj
        .get("preampDb")
        .and_then(Value::as_f64)
        .or_else(|| obj.get("preamp_db").and_then(Value::as_f64))
        .unwrap_or_else(|| auto_preamp_db(&filters));
    let name = obj
        .get("displayName")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .unwrap_or_else(|| default_preset_name(file_name));
    Ok(EqPreset {
        name,
        preamp_db,
        filters,
    })
}

fn parse_json_filters(raw_filters: &[Value]) -> Vec<EqFilterBand> {
    let mut filters = Vec::with_capacity(raw_filters.len());
    for item in raw_filters {
        let Some(map) = item.as_object() else {
            continue;
        };
        let enabled = map.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        let raw_type = map
            .get("type")
            .or_else(|| map.get("filter_type"))
            .and_then(Value::as_str)
            .unwrap_or("PEAKING");
        let frequency_hz = map
            .get("frequency")
            .or_else(|| map.get("frequency_hz"))
            .or_else(|| map.get("fc"))
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(1000.0);
        let gain_db = map
            .get("gainDb")
            .or_else(|| map.get("gain_db"))
            .or_else(|| map.get("gain"))
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .unwrap_or(0.0);
        let q = map
            .get("q")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(1.0);
        filters.push(EqFilterBand {
            enabled,
            filter_type: map_filter_type(raw_type),
            frequency_hz,
            gain_db,
            q,
        });
    }
    filters
}

fn parse_txt_preset(text: &str, file_name: Option<&str>) -> Result<EqPreset, DspError> {
    let mut filters = Vec::new();
    let mut preamp_db = 0.0_f64;
    let mut saw_preamp = false;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(parsed_preamp) = parse_preamp_line(line) {
            preamp_db = parsed_preamp;
            saw_preamp = true;
            continue;
        }
        if let Some(band) = parse_filter_line(line) {
            filters.push(band);
        }
    }

    if filters.is_empty() {
        return Err(DspError::PresetParse(
            "no filters found in preset text".to_string(),
        ));
    }
    if !saw_preamp {
        preamp_db = auto_preamp_db(&filters);
    }

    Ok(EqPreset {
        name: default_preset_name(file_name),
        preamp_db,
        filters,
    })
}

fn parse_preamp_line(line: &str) -> Option<f64> {
    let (prefix, rest) = line.split_once(':')?;
    if !prefix.trim().eq_ignore_ascii_case("preamp") {
        return None;
    }
    let token = rest.split_whitespace().next()?;
    let value = token.parse::<f64>().ok()?;
    if value.is_finite() {
        Some(value)
    } else {
        None
    }
}

fn parse_filter_line(line: &str) -> Option<EqFilterBand> {
    let (prefix, rest) = line.split_once(':')?;
    let mut prefix_words = prefix.split_whitespace();
    if !prefix_words.next()?.eq_ignore_ascii_case("filter") {
        return None;
    }
    let after_colon = rest.trim_start();
    let body = match after_colon.strip_prefix(':') {
        Some(stripped) => stripped,
        None => after_colon,
    };
    let tokens: Vec<&str> = body.split_whitespace().collect();
    let state_pos = tokens
        .iter()
        .position(|tok| tok.eq_ignore_ascii_case("ON") || tok.eq_ignore_ascii_case("OFF"))?;
    let enabled = tokens[state_pos].eq_ignore_ascii_case("ON");
    let type_tok = *tokens.get(state_pos + 1)?;
    let filter_type = map_filter_type(type_tok);

    let frequency_hz = find_keyword_number(&tokens[state_pos + 2..], "Fc").unwrap_or(1000.0);
    let gain_db = find_keyword_number(&tokens[state_pos + 2..], "Gain").unwrap_or(0.0);
    let q = find_keyword_number(&tokens[state_pos + 2..], "Q").unwrap_or(1.0);

    Some(EqFilterBand {
        enabled,
        filter_type,
        frequency_hz,
        gain_db,
        q,
    })
}

fn find_keyword_number(tokens: &[&str], keyword: &str) -> Option<f64> {
    for pair in tokens.windows(2) {
        if pair[0].eq_ignore_ascii_case(keyword) {
            if let Ok(val) = pair[1].parse::<f64>() {
                if val.is_finite() {
                    return Some(val);
                }
            }
        }
    }
    None
}

fn default_preset_name(file_name: Option<&str>) -> String {
    match file_name {
        Some(name) => {
            let slug = slug_file_base(name);
            if slug.is_empty() {
                "Imported preset".to_string()
            } else {
                slug
            }
        }
        None => "Imported preset".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_equalizer_apo_text_preset() -> Result<(), DspError> {
        let text = "\
# AutoEQ profile
Preamp: -4.2 dB
Filter 1: ON LSC Fc 105 Hz Gain 3.5 dB Q 0.71
Filter 2: ON PK Fc 2400 Hz Gain -2.1 dB Q 2.0
Filter 3: OFF HSC Fc 10000 Hz Gain 1.5 dB Q 0.70
";
        let preset = parse_eq_preset(text, Some("HD650 Harman.txt"))?;
        assert_eq!(preset.name, "HD650-Harman");
        assert!((preset.preamp_db - (-4.2)).abs() < 1e-12);
        assert_eq!(preset.filters.len(), 3);
        assert_eq!(preset.filters[0].filter_type, EqFilterType::LowShelf);
        assert!(preset.filters[0].enabled);
        assert_eq!(preset.filters[1].filter_type, EqFilterType::Peaking);
        assert!((preset.filters[1].frequency_hz - 2400.0).abs() < 1e-12);
        assert!(!preset.filters[2].enabled);
        assert_eq!(preset.filters[2].filter_type, EqFilterType::HighShelf);
        Ok(())
    }

    #[test]
    fn parses_autoeq_json_with_auto_preamp() -> Result<(), DspError> {
        let json = r#"{
            "parametric_eq": {
                "filters": [
                    { "type": "LOW_SHELF", "fc": 105, "gain": 5.5, "q": 0.7 },
                    { "type": "PEAKING", "fc": 3000, "gain": -2.0, "q": 1.8 }
                ]
            }
        }"#;
        let preset = parse_eq_preset(json, Some("target.json"))?;
        assert!((preset.preamp_db - (-5.5)).abs() < 1e-12);
        assert_eq!(preset.filters.len(), 2);
        assert_eq!(
            sanitize_preset_file_name("My Target / v2"),
            "My-Target-v2.json"
        );
        Ok(())
    }
}
