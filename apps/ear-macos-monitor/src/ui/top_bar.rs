use std::path::PathBuf;

use egui::{ComboBox, RichText, Slider, Ui};

use crate::audio_engine::{AudioMonitorEngine, RtCommand};
use crate::signal_source::{ActiveSourceKind, GeneratorConfig, GeneratorWaveform};
use crate::ui::theme::{
    toggle_pill, ACCENT_CYAN, SIGNAL_AMBER, SIGNAL_GREEN, SIGNAL_RED, TEXT_MUTED, TEXT_PRIMARY,
    TEXT_SECONDARY,
};

pub struct TopBarState {
    pub active_source: ActiveSourceKind,
    pub selected_input: String,
    pub selected_output: String,
    pub passthrough_enabled: bool,
    pub generator_config: GeneratorConfig,
    pub manual_file_path: String,
    pub error_banner: Option<String>,
}

impl TopBarState {
    pub fn from_engine(engine: &AudioMonitorEngine) -> Self {
        Self {
            active_source: ActiveSourceKind::Generator,
            selected_input: engine
                .selected_input_name()
                .unwrap_or("Default Input")
                .to_string(),
            selected_output: engine
                .selected_output_name()
                .unwrap_or("Default Output")
                .to_string(),
            passthrough_enabled: false,
            generator_config: GeneratorConfig::default(),
            manual_file_path: String::new(),
            error_banner: None,
        }
    }
}

pub fn render_top_bar(ui: &mut Ui, engine: &mut AudioMonitorEngine, state: &mut TopBarState) {
    ui.horizontal_wrapped(|ui| {
        ui.label(
            RichText::new("EAR MONITOR")
                .strong()
                .monospace()
                .size(13.0)
                .color(ACCENT_CYAN),
        );
        ui.separator();

        for kind in [
            ActiveSourceKind::LiveInput,
            ActiveSourceKind::LocalFile,
            ActiveSourceKind::Generator,
        ] {
            let selected = state.active_source == kind;
            if toggle_pill(ui, kind.label(), selected, ACCENT_CYAN).clicked() && !selected {
                state.active_source = kind;
                if kind == ActiveSourceKind::LiveInput {
                    state.passthrough_enabled = false;
                    engine.send_command(RtCommand::SetPassthroughEnabled(false));
                }
                engine.send_command(RtCommand::SetSourceKind(kind));
            }
        }

        ui.separator();
        render_device_selectors(ui, engine, state);

        ui.separator();
        let rt_color = if engine.is_live_coreaudio() {
            SIGNAL_GREEN
        } else {
            SIGNAL_AMBER
        };
        ui.label(
            RichText::new(format!(
                "{:.1} kHz | {}",
                f64::from(engine.sample_rate_hz()) / 1000.0,
                engine.status_text()
            ))
            .monospace()
            .size(11.0)
            .color(rt_color),
        );
    });

    ui.add_space(4.0);
    ui.horizontal_wrapped(|ui| match state.active_source {
        ActiveSourceKind::LiveInput => render_live_input_controls(ui, engine, state),
        ActiveSourceKind::LocalFile => render_file_controls(ui, engine, state),
        ActiveSourceKind::Generator => render_generator_controls(ui, engine, state),
    });

    if let Some(err) = &state.error_banner {
        ui.add_space(2.0);
        ui.label(RichText::new(err).size(11.0).color(SIGNAL_RED));
    }
}

fn render_device_selectors(ui: &mut Ui, engine: &mut AudioMonitorEngine, state: &mut TopBarState) {
    let inputs: Vec<(String, bool)> = engine
        .devices()
        .inputs
        .iter()
        .map(|d| (d.name.clone(), d.is_virtual_loopback))
        .collect();
    let outputs: Vec<(String, bool)> = engine
        .devices()
        .outputs
        .iter()
        .map(|d| (d.name.clone(), d.is_virtual_loopback))
        .collect();

    let mut device_changed = false;

    ui.label(RichText::new("IN").size(10.0).color(TEXT_MUTED));
    ComboBox::from_id_salt("coreaudio_in_combo")
        .width(170.0)
        .selected_text(truncate_label(&state.selected_input, 22))
        .show_ui(ui, |ui| {
            for (name, is_loopback) in &inputs {
                let display = if *is_loopback {
                    format!("[LOOP] {name}")
                } else {
                    name.clone()
                };
                if ui
                    .selectable_value(&mut state.selected_input, name.clone(), display)
                    .changed()
                {
                    device_changed = true;
                }
            }
        });

    ui.label(RichText::new("OUT").size(10.0).color(TEXT_MUTED));
    ComboBox::from_id_salt("coreaudio_out_combo")
        .width(170.0)
        .selected_text(truncate_label(&state.selected_output, 22))
        .show_ui(ui, |ui| {
            for (name, is_loopback) in &outputs {
                let display = if *is_loopback {
                    format!("[VIRT] {name}")
                } else {
                    name.clone()
                };
                if ui
                    .selectable_value(&mut state.selected_output, name.clone(), display)
                    .changed()
                {
                    device_changed = true;
                }
            }
        });

    if toggle_pill(ui, "SCAN", false, TEXT_SECONDARY).clicked() {
        engine.refresh_devices();
    }

    if device_changed {
        state.passthrough_enabled = false;
        let res = engine.switch_devices(
            Some(state.selected_input.clone()),
            Some(state.selected_output.clone()),
        );
        state.error_banner = res.err().map(|err| err.to_string());
    }
}

fn render_live_input_controls(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut TopBarState,
) {
    let pass_label = if state.passthrough_enabled {
        "PASSTHROUGH: ARMED (AUDIBLE)"
    } else {
        "PASSTHROUGH: MUTED (SAFE)"
    };
    let pass_accent = if state.passthrough_enabled {
        SIGNAL_RED
    } else {
        SIGNAL_GREEN
    };
    if toggle_pill(ui, pass_label, state.passthrough_enabled, pass_accent).clicked() {
        state.passthrough_enabled = !state.passthrough_enabled;
        engine.send_command(RtCommand::SetPassthroughEnabled(state.passthrough_enabled));
    }
    ui.label(
        RichText::new("CoreAudio input feeds meters/DSP continuously. Output stays muted by default to prevent acoustic feedback.")
            .size(11.0)
            .color(TEXT_MUTED),
    );
}

fn render_file_controls(ui: &mut Ui, engine: &mut AudioMonitorEngine, state: &mut TopBarState) {
    let playing = engine.is_file_playing();
    let play_label = if playing { "PAUSE" } else { "PLAY" };
    if toggle_pill(ui, play_label, playing, SIGNAL_GREEN).clicked() {
        engine.set_file_playing(!playing);
    }

    let looping = engine.is_file_looping();
    if toggle_pill(ui, "LOOP", looping, ACCENT_CYAN).clicked() {
        engine.set_file_looping(!looping);
    }

    if let Some(info) = engine.file_info().cloned() {
        let pos = engine.file_position_secs();
        let dur = info.duration_secs.unwrap_or(0.0).max(0.01);
        let mut seek_pos = pos.clamp(0.0, dur);
        ui.label(
            RichText::new(format!(
                "{} | {} {}ch {}Hz",
                info.display_name, info.format_label, info.channels, info.sample_rate
            ))
            .monospace()
            .size(11.0)
            .color(TEXT_PRIMARY),
        );
        let seek_slider = Slider::new(&mut seek_pos, 0.0..=dur)
            .show_value(false)
            .trailing_fill(true);
        if ui.add(seek_slider).changed() {
            state.error_banner = engine
                .seek_file_seconds(seek_pos)
                .err()
                .map(|e| e.to_string());
        }
        ui.label(
            RichText::new(format!("{pos:.1}s / {dur:.1}s"))
                .monospace()
                .size(11.0)
                .color(TEXT_SECONDARY),
        );
    } else {
        ui.label(
            RichText::new("Drop WAV/FLAC/MP3/M4A/OGG/SPH file into window or paste path:")
                .size(11.0)
                .color(TEXT_MUTED),
        );
    }

    let path_resp = ui.add(
        egui::TextEdit::singleline(&mut state.manual_file_path)
            .desired_width(220.0)
            .hint_text("/path/to/audio.wav"),
    );
    let load_clicked = toggle_pill(ui, "OPEN", false, ACCENT_CYAN).clicked();
    let enter_pressed = path_resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter));
    if (load_clicked || enter_pressed) && !state.manual_file_path.trim().is_empty() {
        let path = PathBuf::from(state.manual_file_path.trim());
        state.error_banner = engine.open_audio_file(&path).err().map(|e| e.to_string());
    }
}

fn render_generator_controls(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut TopBarState,
) {
    let mut changed = false;
    for wf in GeneratorWaveform::ALL {
        let active = state.generator_config.waveform == wf;
        if toggle_pill(ui, wf.label(), active, ACCENT_CYAN).clicked() && !active {
            state.generator_config.waveform = wf;
            changed = true;
        }
    }
    ui.separator();
    ui.label(RichText::new("LEVEL").size(10.0).color(TEXT_MUTED));
    let lvl_slider = Slider::new(&mut state.generator_config.level_db, -48.0..=0.0)
        .suffix(" dBFS")
        .fixed_decimals(1);
    if ui.add(lvl_slider).changed() {
        changed = true;
    }
    if changed {
        engine.send_command(RtCommand::SetGeneratorConfig(state.generator_config));
    }
}

fn truncate_label(text: &str, max_chars: usize) -> String {
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    let prefix: String = text.chars().take(max_chars.saturating_sub(3)).collect();
    format!("{prefix}...")
}
