use std::path::PathBuf;
use std::process::Command;
use std::sync::mpsc::{self, Receiver};
use std::thread;

use egui::{
    Align, ComboBox, Layout, Pos2, Rect, RichText, Rounding, Sense, Stroke, TextureHandle, Ui, Vec2,
};

use crate::audio_engine::{AudioMonitorEngine, RtCommand};
use crate::signal_source::{ActiveSourceKind, GeneratorConfig, GeneratorWaveform};
use crate::ui::groove_slider::{groove_slider, GrooveSliderSpec};
use crate::ui::pixel_icons::{icon_button, icon_label_pill, paint_pixel_icon, PixelIcon};
use crate::ui::pixel_theme::{
    hardware_pill, segmented_pill, segmented_track_frame, with_alpha, EDGE_LINE, FONT_BODY,
    FONT_LEAD, FONT_MICRO, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_SM, SIGNAL_AMBER,
    SIGNAL_EMERALD, SIGNAL_OK, SIGNAL_RED, SURFACE_0, TEXT_FAINT, TEXT_PRIMARY, TEXT_SECONDARY,
};

pub struct TopBarActions {
    pub toggle_autoeq: bool,
    pub toggle_settings: bool,
    pub device_switched: bool,
}

pub struct TopBarState {
    pub active_source: ActiveSourceKind,
    pub selected_input: String,
    pub selected_output: String,
    pub cached_inputs: Vec<(String, String)>,
    pub cached_outputs: Vec<(String, String)>,
    pub passthrough_enabled: bool,
    pub generator_config: GeneratorConfig,
    pub manual_file_path: String,
    pub pending_seek_sec: Option<f64>,
    pub error_banner: Option<String>,
    file_dialog_rx: Option<Receiver<Option<PathBuf>>>,
}

impl TopBarState {
    pub fn from_engine(engine: &AudioMonitorEngine) -> Self {
        let mut state = Self {
            active_source: ActiveSourceKind::Generator,
            selected_input: String::new(),
            selected_output: String::new(),
            cached_inputs: Vec::new(),
            cached_outputs: Vec::new(),
            passthrough_enabled: false,
            generator_config: GeneratorConfig::default(),
            manual_file_path: String::new(),
            pending_seek_sec: None,
            error_banner: None,
            file_dialog_rx: None,
        };
        state.sync_from_engine(engine);
        state
    }

    pub fn sync_from_engine(&mut self, engine: &AudioMonitorEngine) {
        self.selected_input = engine
            .selected_input_name()
            .unwrap_or("Default Input")
            .to_string();
        self.selected_output = engine
            .selected_output_name()
            .unwrap_or("Default Output")
            .to_string();
        self.cached_inputs.clear();
        for d in &engine.devices().inputs {
            let display = if d.is_virtual_loopback {
                format!("Loop · {}", d.name)
            } else {
                d.name.clone()
            };
            self.cached_inputs.push((d.name.clone(), display));
        }
        self.cached_outputs.clear();
        for d in &engine.devices().outputs {
            let display = if d.is_virtual_loopback {
                format!("Virt · {}", d.name)
            } else {
                d.name.clone()
            };
            self.cached_outputs.push((d.name.clone(), display));
        }
    }

    pub fn open_native_file_dialog(&mut self) {
        if self.file_dialog_rx.is_some() {
            return;
        }
        let (tx, rx) = mpsc::channel();
        self.file_dialog_rx = Some(rx);
        let _ = thread::Builder::new()
            .name("ear-macos-open-dialog".to_string())
            .spawn(move || {
                let picked = pick_audio_file_macos();
                let _ = tx.send(picked);
            });
    }

    pub fn poll_file_dialog(&mut self) -> Option<PathBuf> {
        let rx = self.file_dialog_rx.as_ref()?;
        match rx.try_recv() {
            Ok(path) => {
                self.file_dialog_rx = None;
                path
            }
            Err(mpsc::TryRecvError::Empty) => None,
            Err(mpsc::TryRecvError::Disconnected) => {
                self.file_dialog_rx = None;
                None
            }
        }
    }
}

fn pick_audio_file_macos() -> Option<PathBuf> {
    let script = "POSIX path of (choose file with prompt \"Open Audio File\" of type {\"public.audio\", \"wav\", \"flac\", \"mp3\", \"ogg\", \"opus\", \"m4a\", \"aac\", \"aiff\", \"sph\"})";
    let output = Command::new("osascript")
        .arg("-e")
        .arg(script)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let path_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if path_str.is_empty() {
        None
    } else {
        Some(PathBuf::from(path_str))
    }
}

#[allow(clippy::too_many_arguments)]
pub fn render_top_bar(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut TopBarState,
    app_icon: Option<&TextureHandle>,
    autoeq_open: bool,
    settings_open: bool,
    eq_active: bool,
    passthrough_locked: bool,
) -> TopBarActions {
    let mut actions = TopBarActions {
        toggle_autoeq: false,
        toggle_settings: false,
        device_switched: false,
    };

    ui.horizontal(|ui| {
        if let Some(tex) = app_icon {
            let (icon_rect, _) = ui.allocate_exact_size(Vec2::splat(20.0), Sense::hover());
            ui.painter().image(
                tex.id(),
                icon_rect,
                Rect::from_min_max(Pos2::ZERO, Pos2::new(1.0, 1.0)),
                egui::Color32::WHITE,
            );
        } else {
            let (mark_rect, _) = ui.allocate_exact_size(Vec2::splat(18.0), Sense::hover());
            paint_pixel_icon(
                ui.painter(),
                mark_rect.center(),
                14.0,
                PixelIcon::BrandMark,
                PHOSPHOR_BRIGHT,
            );
        }
        ui.label(
            RichText::new("EAR Monitor")
                .strong()
                .size(FONT_LEAD)
                .color(PHOSPHOR_BRIGHT),
        );
        ui.add_space(6.0);

        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                for (kind, icon, label) in [
                    (ActiveSourceKind::LiveInput, PixelIcon::Mic, "Input"),
                    (ActiveSourceKind::LocalFile, PixelIcon::File, "File"),
                    (ActiveSourceKind::Generator, PixelIcon::Wave, "Generator"),
                ] {
                    let selected = state.active_source == kind;
                    if icon_label_pill(ui, icon, label, selected, PHOSPHOR_ACCENT).clicked()
                        && !selected
                    {
                        state.active_source = kind;
                        if kind == ActiveSourceKind::LiveInput && passthrough_locked {
                            state.passthrough_enabled = false;
                            engine.send_command(RtCommand::SetPassthroughEnabled(false));
                        }
                        engine.send_command(RtCommand::SetSourceKind(kind));
                    }
                }
            });
        });

        ui.add_space(4.0);
        if render_device_selectors(ui, engine, state) {
            actions.device_switched = true;
        }

        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            paint_coreaudio_status_pill(ui, engine);
            ui.add_space(4.0);
            if icon_label_pill(
                ui,
                PixelIcon::Gear,
                "Settings",
                settings_open,
                PHOSPHOR_ACCENT,
            )
            .on_hover_text("Settings (⌘,)")
            .clicked()
            {
                actions.toggle_settings = true;
            }
            if icon_label_pill(
                ui,
                PixelIcon::Headphone,
                "EQ",
                autoeq_open || eq_active,
                if eq_active {
                    SIGNAL_EMERALD
                } else {
                    PHOSPHOR_ACCENT
                },
            )
            .on_hover_text("Headphone EQ & AutoEq (⇧⌘E)")
            .clicked()
            {
                actions.toggle_autoeq = true;
            }
        });
    });

    ui.add_space(6.0);
    ui.horizontal(|ui| match state.active_source {
        ActiveSourceKind::LiveInput => render_live_input_controls(ui, engine, state),
        ActiveSourceKind::LocalFile => render_file_controls(ui, engine, state),
        ActiveSourceKind::Generator => render_generator_controls(ui, engine, state),
    });

    if let Some(err) = &state.error_banner {
        ui.add_space(4.0);
        ui.label(RichText::new(err).size(FONT_MICRO).color(SIGNAL_RED));
    }
    actions
}

fn paint_coreaudio_status_pill(ui: &mut Ui, engine: &AudioMonitorEngine) {
    let rt_ok = engine.is_live_coreaudio();
    let led_col = if rt_ok { SIGNAL_OK } else { SIGNAL_AMBER };
    let text = format!(
        "{} · {:.1} kHz",
        if rt_ok { "CoreAudio" } else { "Clock" },
        f64::from(engine.sample_rate_hz()) / 1000.0
    );
    let galley =
        ui.painter()
            .layout_no_wrap(text, egui::FontId::monospace(FONT_MICRO), TEXT_PRIMARY);
    let desired = Vec2::new(galley.size().x + 22.0, 22.0);
    let (rect, _) = ui.allocate_exact_size(desired, Sense::hover());
    let painter = ui.painter();
    painter.rect(
        rect.shrink(0.5),
        Rounding::same(RADIUS_SM),
        SURFACE_0,
        Stroke::new(1.0_f32, EDGE_LINE),
    );
    painter.circle_filled(Pos2::new(rect.left() + 9.0, rect.center().y), 3.0, led_col);
    painter.galley(
        Pos2::new(
            (rect.left() + 16.0).round(),
            (rect.center().y - galley.size().y * 0.5).round(),
        ),
        galley,
        TEXT_PRIMARY,
    );
}

fn render_device_selectors(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut TopBarState,
) -> bool {
    let mut device_changed = false;
    let prev_input = state.selected_input.clone();
    let prev_output = state.selected_output.clone();

    let combo_w = if ui.available_width() < 560.0 {
        106.0
    } else {
        134.0
    };
    let max_chars = if combo_w < 120.0 { 13 } else { 17 };

    ui.label(RichText::new("In").size(FONT_MICRO).color(TEXT_FAINT));
    ComboBox::from_id_salt("coreaudio_in_combo")
        .width(combo_w)
        .selected_text(truncate_label(&state.selected_input, max_chars))
        .show_ui(ui, |ui| {
            for (name, display) in &state.cached_inputs {
                if ui
                    .selectable_value(&mut state.selected_input, name.clone(), display.as_str())
                    .changed()
                {
                    device_changed = true;
                }
            }
        });

    ui.label(RichText::new("Out").size(FONT_MICRO).color(TEXT_FAINT));
    ComboBox::from_id_salt("coreaudio_out_combo")
        .width(combo_w)
        .selected_text(truncate_label(&state.selected_output, max_chars))
        .show_ui(ui, |ui| {
            for (name, display) in &state.cached_outputs {
                if ui
                    .selectable_value(&mut state.selected_output, name.clone(), display.as_str())
                    .changed()
                {
                    device_changed = true;
                }
            }
        });

    if icon_button(
        ui,
        PixelIcon::Refresh,
        Vec2::new(22.0, 22.0),
        false,
        PHOSPHOR_ACCENT,
    )
    .on_hover_text("Rescan CoreAudio devices")
    .clicked()
    {
        engine.refresh_devices();
        state.sync_from_engine(engine);
    }

    if device_changed {
        state.passthrough_enabled = false;
        match engine.switch_devices(
            Some(state.selected_input.clone()),
            Some(state.selected_output.clone()),
        ) {
            Ok(()) => {
                state.sync_from_engine(engine);
                state.error_banner = None;
                return true;
            }
            Err(err) => {
                state.selected_input = prev_input;
                state.selected_output = prev_output;
                state.sync_from_engine(engine);
                state.error_banner = Some(err.to_string());
            }
        }
    }
    false
}

fn render_live_input_controls(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut TopBarState,
) {
    let icon = if state.passthrough_enabled {
        PixelIcon::SpeakerOn
    } else {
        PixelIcon::SpeakerMuted
    };
    let label = if state.passthrough_enabled {
        "Passthrough live"
    } else {
        "Monitor muted"
    };
    let accent = if state.passthrough_enabled {
        SIGNAL_RED
    } else {
        SIGNAL_OK
    };
    if icon_label_pill(ui, icon, label, state.passthrough_enabled, accent).clicked() {
        state.passthrough_enabled = !state.passthrough_enabled;
        engine.send_command(RtCommand::SetPassthroughEnabled(state.passthrough_enabled));
    }
    let (pip_rect, _) = ui.allocate_exact_size(Vec2::new(6.0, 6.0), Sense::hover());
    ui.painter()
        .circle_filled(pip_rect.center(), 2.5, with_alpha(accent, 220));
    ui.label(
        RichText::new(if state.passthrough_enabled {
            "Output armed"
        } else {
            "Meters live · Output safe"
        })
        .size(FONT_MICRO)
        .color(TEXT_SECONDARY),
    );
}

fn render_file_controls(ui: &mut Ui, engine: &mut AudioMonitorEngine, state: &mut TopBarState) {
    let has_file = engine.file_info().is_some();
    let playing = has_file && engine.is_file_playing();
    let play_icon = if playing {
        PixelIcon::Pause
    } else {
        PixelIcon::Play
    };
    if icon_button(ui, play_icon, Vec2::new(26.0, 22.0), playing, SIGNAL_OK).clicked() && has_file {
        engine.set_file_playing(!playing);
    }

    let looping = engine.is_file_looping();
    if icon_button(
        ui,
        PixelIcon::Loop,
        Vec2::new(26.0, 22.0),
        looping,
        PHOSPHOR_ACCENT,
    )
    .clicked()
    {
        engine.set_file_looping(!looping);
    }

    if let Some(info) = engine.file_info().cloned() {
        let pos = engine.file_position_secs();
        let dur = info.duration_secs.unwrap_or(0.0).max(0.01);
        let mut seek_pos = state.pending_seek_sec.unwrap_or(pos).clamp(0.0, dur) as f32;
        ui.label(
            RichText::new(format!(
                "{} · {} {}ch {} Hz",
                truncate_label(&info.display_name, 24),
                info.format_label,
                info.channels,
                info.sample_rate
            ))
            .monospace()
            .size(FONT_MICRO)
            .color(TEXT_PRIMARY),
        );
        let resp = groove_slider(
            ui,
            GrooveSliderSpec::new(&mut seek_pos, 0.0..=(dur as f32))
                .track_width(150.0)
                .accent(SIGNAL_EMERALD)
                .show_readout(false),
        );
        if resp.dragged() {
            state.pending_seek_sec = Some(f64::from(seek_pos));
        } else if resp.drag_stopped() || resp.changed() {
            let target = state.pending_seek_sec.take().unwrap_or(f64::from(seek_pos));
            state.error_banner = engine
                .seek_file_seconds(target)
                .err()
                .map(|e| e.to_string());
        }
        let display_pos = state.pending_seek_sec.unwrap_or(pos);
        ui.label(
            RichText::new(format!("{display_pos:.1} / {dur:.1} s"))
                .monospace()
                .size(FONT_MICRO)
                .color(TEXT_SECONDARY),
        );
    } else {
        state.pending_seek_sec = None;
    }

    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
        if hardware_pill(ui, "Browse…", false, PHOSPHOR_ACCENT)
            .on_hover_text("Open Audio File (⌘O)")
            .clicked()
        {
            state.open_native_file_dialog();
        }
        let load_clicked = hardware_pill(ui, "Load", false, SIGNAL_EMERALD).clicked();
        let path_resp = ui.add(
            egui::TextEdit::singleline(&mut state.manual_file_path)
                .desired_width(180.0)
                .hint_text("Drop audio file or path"),
        );
        let enter_pressed = path_resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter));
        if (load_clicked || enter_pressed) && !state.manual_file_path.trim().is_empty() {
            let path = PathBuf::from(state.manual_file_path.trim());
            state.error_banner = engine.open_audio_file(&path).err().map(|e| e.to_string());
        }
    });
}

fn render_generator_controls(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut TopBarState,
) {
    let mut changed = false;
    segmented_track_frame().show(ui, |ui| {
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 2.0;
            for (wf, short_lbl) in [
                (GeneratorWaveform::Sine1kHz, "1 kHz Sine"),
                (GeneratorWaveform::Sine440Hz, "440 Hz"),
                (GeneratorWaveform::PhaseInverted1kHz, "1 kHz Inv"),
                (GeneratorWaveform::PinkNoise, "Pink Noise"),
            ] {
                let active = state.generator_config.waveform == wf;
                if segmented_pill(ui, short_lbl, active).clicked() && !active {
                    state.generator_config.waveform = wf;
                    changed = true;
                }
            }
        });
    });

    ui.add_space(8.0);
    ui.label(RichText::new("Level").size(FONT_BODY).color(TEXT_SECONDARY));
    if groove_slider(
        ui,
        GrooveSliderSpec::new(&mut state.generator_config.level_db, -48.0..=0.0)
            .track_width(126.0)
            .accent(SIGNAL_EMERALD)
            .reset_value(-12.0)
            .suffix(" dBFS")
            .decimals(1)
            .readout_width(64.0),
    )
    .changed()
    {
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
    let prefix: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{prefix}…")
}
