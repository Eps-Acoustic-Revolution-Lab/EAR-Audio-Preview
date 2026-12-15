use ear_dsp::weighting::WeightingKind;
use egui::{
    Align, Align2, Color32, ComboBox, Context, Frame, Layout, Margin, Order, RichText, Rounding,
    ScrollArea, Stroke, Ui, Vec2,
};

use crate::metering::{GoniometerMode, MeterChannelMode, ALLOWED_FFT_SIZES};
use crate::monitor_dsp::{BAND_LABELS, DEFAULT_BAND_EDGES_HZ};
use crate::settings_store::{
    save_settings, settings_path, AppSettings, VolumeScaleMode, ALLOWED_LOUDNESS_TARGETS,
    ALLOWED_TILT_VALUES,
};
use crate::ui::groove_slider::{groove_slider, GrooveSliderSpec};
use crate::ui::pixel_icons::{icon_button, PixelIcon};
use crate::ui::pixel_theme::{
    hardware_pill, hardware_pill_min_width, segmented_pill, segmented_track_frame, EDGE_LINE,
    FONT_BODY, FONT_LEAD, FONT_MICRO, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_LG, RADIUS_MD,
    SIGNAL_AMBER, SIGNAL_EMERALD, SIGNAL_OK, SURFACE_0, SURFACE_1, TEXT_FAINT, TEXT_PRIMARY,
    TEXT_SECONDARY,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsCategory {
    Spectrum,
    SoundField,
    LevelsLoudness,
    FiltersCrossover,
    AudioIo,
}

pub struct SettingsWindowState {
    pub open: bool,
    pub category: SettingsCategory,
}

impl Default for SettingsWindowState {
    fn default() -> Self {
        Self {
            open: false,
            category: SettingsCategory::Spectrum,
        }
    }
}

pub struct SettingsUpdateFlags {
    pub settings_changed: bool,
    pub audio_io_changed: bool,
    pub rescan_devices: bool,
}

pub fn render_settings_window(
    ctx: &Context,
    state: &mut SettingsWindowState,
    settings: &mut AppSettings,
    inputs: &[(String, String)],
    outputs: &[(String, String)],
) -> SettingsUpdateFlags {
    let mut flags = SettingsUpdateFlags {
        settings_changed: false,
        audio_io_changed: false,
        rescan_devices: false,
    };
    if !state.open {
        return flags;
    }

    let screen = ctx.screen_rect();
    egui::Area::new(egui::Id::new("ear_settings_scrim"))
        .order(Order::Middle)
        .fixed_pos(screen.min)
        .show(ctx, |ui| {
            let (rect, _) = ui.allocate_exact_size(screen.size(), egui::Sense::click());
            ui.painter().rect_filled(
                rect,
                Rounding::ZERO,
                Color32::from_rgba_unmultiplied(0, 0, 0, 128),
            );
        });

    let mut open_flag = state.open;
    let win_w = (screen.width() - 80.0).clamp(580.0, 740.0);
    let win_h = (screen.height() - 100.0).clamp(380.0, 480.0);
    egui::Window::new("Settings")
        .id(egui::Id::new("ear_settings_window"))
        .order(Order::Foreground)
        .anchor(Align2::CENTER_CENTER, Vec2::ZERO)
        .open(&mut open_flag)
        .title_bar(false)
        .resizable(false)
        .collapsible(false)
        .fixed_size(Vec2::new(win_w, win_h))
        .frame(
            Frame::none()
                .fill(SURFACE_1)
                .stroke(Stroke::new(1.0_f32, EDGE_LINE))
                .rounding(Rounding::same(RADIUS_LG))
                .inner_margin(Margin::same(14.0)),
        )
        .show(ctx, |ui| {
            ui.set_width(win_w - 28.0);
            let mut close_clicked = false;
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("Settings")
                        .strong()
                        .size(FONT_LEAD)
                        .color(PHOSPHOR_BRIGHT),
                );
                ui.add_space(6.0);
                ui.label(
                    RichText::new("⌘,")
                        .monospace()
                        .size(FONT_MICRO)
                        .color(TEXT_FAINT),
                );
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if icon_button(
                        ui,
                        PixelIcon::Close,
                        Vec2::new(22.0, 22.0),
                        false,
                        PHOSPHOR_ACCENT,
                    )
                    .clicked()
                    {
                        close_clicked = true;
                    }
                    if hardware_pill(ui, "Reset Defaults", false, SIGNAL_AMBER).clicked() {
                        *settings = AppSettings::default();
                        flags.settings_changed = true;
                    }
                });
            });
            if close_clicked {
                state.open = false;
                return;
            }

            ui.add_space(10.0);
            let inner_w = win_w - 28.0;
            let body_h = (win_h - 68.0).max(260.0);
            let sidebar_w = 166.0_f32;
            let detail_w = (inner_w - sidebar_w - 12.0).max(340.0);
            ui.horizontal_top(|ui| {
                ui.spacing_mut().item_spacing.x = 12.0;
                ui.allocate_ui_with_layout(
                    Vec2::new(sidebar_w, body_h),
                    Layout::top_down(Align::LEFT),
                    |ui| {
                        Frame::none()
                            .fill(SURFACE_0)
                            .stroke(Stroke::new(1.0_f32, EDGE_LINE))
                            .rounding(Rounding::same(RADIUS_MD))
                            .inner_margin(Margin::same(8.0))
                            .show(ui, |ui| {
                                ui.set_min_size(Vec2::new(sidebar_w - 18.0, body_h - 18.0));
                                ui.vertical(|ui| {
                                    ui.spacing_mut().item_spacing.y = 5.0;
                                    let tabs = [
                                        (SettingsCategory::Spectrum, "Spectrum"),
                                        (SettingsCategory::SoundField, "Sound Field"),
                                        (SettingsCategory::LevelsLoudness, "Levels & Loudness"),
                                        (SettingsCategory::FiltersCrossover, "Filters & Crossover"),
                                        (SettingsCategory::AudioIo, "Audio I/O"),
                                    ];
                                    for (cat, label) in tabs {
                                        let active = state.category == cat;
                                        if hardware_pill_min_width(
                                            ui,
                                            label,
                                            active,
                                            SIGNAL_EMERALD,
                                            sidebar_w - 18.0,
                                        )
                                        .clicked()
                                        {
                                            state.category = cat;
                                        }
                                    }
                                });
                            });
                    },
                );

                ui.allocate_ui_with_layout(
                    Vec2::new(detail_w, body_h),
                    Layout::top_down(Align::LEFT),
                    |ui| {
                        Frame::none()
                            .fill(SURFACE_0)
                            .stroke(Stroke::new(1.0_f32, EDGE_LINE))
                            .rounding(Rounding::same(RADIUS_MD))
                            .inner_margin(Margin::same(12.0))
                            .show(ui, |ui| {
                                ui.set_min_size(Vec2::new(detail_w - 26.0, body_h - 26.0));
                                ScrollArea::vertical()
                                    .id_salt("settings_detail_scroll")
                                    .show(ui, |ui| {
                                        ui.vertical(|ui| {
                                            ui.set_width(detail_w - 28.0);
                                            ui.spacing_mut().item_spacing.y = 10.0;
                                            match state.category {
                                                SettingsCategory::Spectrum => {
                                                    if render_spectrum_tab(ui, settings) {
                                                        flags.settings_changed = true;
                                                    }
                                                }
                                                SettingsCategory::SoundField => {
                                                    if render_sound_field_tab(ui, settings) {
                                                        flags.settings_changed = true;
                                                    }
                                                }
                                                SettingsCategory::LevelsLoudness => {
                                                    if render_levels_tab(ui, settings) {
                                                        flags.settings_changed = true;
                                                    }
                                                }
                                                SettingsCategory::FiltersCrossover => {
                                                    if render_filters_tab(ui, settings) {
                                                        flags.settings_changed = true;
                                                    }
                                                }
                                                SettingsCategory::AudioIo => {
                                                    render_audio_io_tab(
                                                        ui, settings, inputs, outputs, &mut flags,
                                                    );
                                                }
                                            }
                                        });
                                    });
                            });
                    },
                );
            });
        });

    state.open = state.open && open_flag;
    if flags.settings_changed || flags.audio_io_changed {
        *settings = settings.clone().sanitized();
        let _ = save_settings(settings);
    }
    flags
}

fn render_spectrum_tab(ui: &mut Ui, settings: &mut AppSettings) -> bool {
    let mut changed = false;
    section_heading(ui, "Spectrum Analyzer");
    setting_row(ui, "FFT Size", |ui| {
        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                for &sz in ALLOWED_FFT_SIZES.iter().rev() {
                    if segmented_pill(ui, &format!("{sz}"), settings.spectrum.fft_size == sz)
                        .clicked()
                    {
                        settings.spectrum.fft_size = sz;
                        changed = true;
                    }
                }
            });
        });
    });
    setting_row(ui, "Spectral Tilt (dB/oct)", |ui| {
        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                for &tilt in ALLOWED_TILT_VALUES.iter().rev() {
                    let active = (settings.spectrum.tilt_db_per_oct - tilt).abs() < 0.05;
                    let lbl = if (tilt - tilt.round()).abs() < 0.01 {
                        format!("{tilt:.0}")
                    } else {
                        format!("{tilt:.1}")
                    };
                    if segmented_pill(ui, &lbl, active).clicked() {
                        settings.spectrum.tilt_db_per_oct = tilt;
                        changed = true;
                    }
                }
            });
        });
    });
    setting_row(ui, "Frequency Weighting", |ui| {
        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                for (wt, lbl) in [
                    (WeightingKind::C, "C-Wt"),
                    (WeightingKind::A, "A-Wt"),
                    (WeightingKind::Z, "Z (Flat)"),
                ] {
                    if segmented_pill(ui, lbl, settings.spectrum.weighting == wt).clicked() {
                        settings.spectrum.weighting = wt;
                        changed = true;
                    }
                }
            });
        });
    });
    setting_row(ui, "Release Rate", |ui| {
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.spectrum.release_db_per_sec, 0.5..=36.0)
                .track_width(150.0)
                .accent(SIGNAL_EMERALD)
                .reset_value(15.0)
                .suffix(" dB/s")
                .decimals(1)
                .readout_width(64.0),
        )
        .changed()
        {
            changed = true;
        }
    });
    setting_row(ui, "Peak Hold Time", |ui| {
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.spectrum.peak_hold_sec, 0.0..=3.0)
                .track_width(150.0)
                .accent(PHOSPHOR_ACCENT)
                .reset_value(1.6)
                .suffix(" s")
                .decimals(2)
                .readout_width(54.0),
        )
        .changed()
        {
            changed = true;
        }
    });
    setting_row(ui, "Akima / B-Spline Smoothing", |ui| {
        if hardware_pill(
            ui,
            if settings.spectrum.smoothing_enabled {
                "Enabled"
            } else {
                "Off"
            },
            settings.spectrum.smoothing_enabled,
            SIGNAL_OK,
        )
        .clicked()
        {
            settings.spectrum.smoothing_enabled = !settings.spectrum.smoothing_enabled;
            changed = true;
        }
    });
    changed
}

fn render_sound_field_tab(ui: &mut Ui, settings: &mut AppSettings) -> bool {
    let mut changed = false;
    section_heading(ui, "Sound Field & Goniometer");
    setting_row(ui, "Display Mode", |ui| {
        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                for (mode, lbl) in [
                    (GoniometerMode::Lissajous, "Lissajous"),
                    (GoniometerMode::PolarLevel, "Polar Level"),
                    (GoniometerMode::PolarSample, "Polar Sample"),
                ] {
                    if segmented_pill(ui, lbl, settings.goniometer.mode == mode).clicked() {
                        settings.goniometer.mode = mode;
                        changed = true;
                    }
                }
            });
        });
    });
    setting_row(ui, "Radial Gamma", |ui| {
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.goniometer.radial_gamma, 0.1..=1.0)
                .track_width(150.0)
                .accent(SIGNAL_EMERALD)
                .reset_value(0.5)
                .decimals(2)
                .readout_width(48.0),
        )
        .changed()
        {
            changed = true;
        }
    });
    setting_row(ui, "Fill Brightness Boost", |ui| {
        let mut pct = f32::from(settings.goniometer.fill_brightness_pct);
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut pct, 0.0..=50.0)
                .track_width(150.0)
                .accent(PHOSPHOR_ACCENT)
                .reset_value(10.0)
                .suffix(" %")
                .decimals(0)
                .readout_width(48.0),
        )
        .changed()
        {
            settings.goniometer.fill_brightness_pct = pct.round().clamp(0.0, 50.0) as u8;
            changed = true;
        }
    });
    setting_row(ui, "Directional Gate", |ui| {
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.goniometer.gate_db, -60.0..=0.0)
                .track_width(150.0)
                .accent(PHOSPHOR_ACCENT)
                .reset_value(-11.0)
                .suffix(" dB")
                .decimals(1)
                .readout_width(58.0),
        )
        .changed()
        {
            changed = true;
        }
    });
    setting_row(ui, "Field Release", |ui| {
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.goniometer.release_db_per_sec, 0.5..=36.0)
                .track_width(150.0)
                .accent(SIGNAL_EMERALD)
                .reset_value(15.0)
                .suffix(" dB/s")
                .decimals(1)
                .readout_width(64.0),
        )
        .changed()
        {
            changed = true;
        }
    });
    changed
}

fn render_levels_tab(ui: &mut Ui, settings: &mut AppSettings) -> bool {
    let mut changed = false;
    section_heading(ui, "Level Meter & Loudness");
    setting_row(ui, "Meter Columns", |ui| {
        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                if segmented_pill(
                    ui,
                    "M / S",
                    settings.levels.channel_mode == MeterChannelMode::Ms,
                )
                .clicked()
                {
                    settings.levels.channel_mode = MeterChannelMode::Ms;
                    changed = true;
                }
                if segmented_pill(
                    ui,
                    "L / R",
                    settings.levels.channel_mode == MeterChannelMode::Lr,
                )
                .clicked()
                {
                    settings.levels.channel_mode = MeterChannelMode::Lr;
                    changed = true;
                }
            });
        });
    });
    setting_row(ui, "Peak Hold", |ui| {
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.levels.peak_hold_sec, 0.0..=5.0)
                .track_width(150.0)
                .accent(PHOSPHOR_ACCENT)
                .reset_value(2.0)
                .suffix(" s")
                .decimals(1)
                .readout_width(48.0),
        )
        .changed()
        {
            changed = true;
        }
    });
    setting_row(ui, "Meter Release", |ui| {
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.levels.release_db_per_sec, 0.5..=36.0)
                .track_width(150.0)
                .accent(SIGNAL_EMERALD)
                .reset_value(15.0)
                .suffix(" dB/s")
                .decimals(1)
                .readout_width(64.0),
        )
        .changed()
        {
            changed = true;
        }
    });
    setting_row(ui, "Volume Scale", |ui| {
        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                if segmented_pill(
                    ui,
                    "Linear %",
                    settings.levels.volume_scale == VolumeScaleMode::Linear,
                )
                .clicked()
                {
                    settings.levels.volume_scale = VolumeScaleMode::Linear;
                    changed = true;
                }
                if segmented_pill(
                    ui,
                    "dB",
                    settings.levels.volume_scale == VolumeScaleMode::Decibel,
                )
                .clicked()
                {
                    settings.levels.volume_scale = VolumeScaleMode::Decibel;
                    changed = true;
                }
            });
        });
    });
    setting_row(ui, "Loudness Target", |ui| {
        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                for &target in ALLOWED_LOUDNESS_TARGETS.iter().rev() {
                    let active = (settings.loudness.target_lufs - target).abs() < 0.2;
                    if segmented_pill(ui, &format!("{target:.0} LUFS"), active).clicked() {
                        settings.loudness.target_lufs = target;
                        changed = true;
                    }
                }
            });
        });
    });
    changed
}

fn render_filters_tab(ui: &mut Ui, settings: &mut AppSettings) -> bool {
    let mut changed = false;
    section_heading(ui, "Filters, Crossover & Limiter");
    setting_row(ui, "High-Pass Filter", |ui| {
        if hardware_pill(
            ui,
            if settings.filters.hpf_enabled {
                "ON"
            } else {
                "OFF"
            },
            settings.filters.hpf_enabled,
            SIGNAL_EMERALD,
        )
        .clicked()
        {
            settings.filters.hpf_enabled = !settings.filters.hpf_enabled;
            changed = true;
        }
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.filters.hpf_freq_hz, 20.0..=1000.0)
                .track_width(130.0)
                .logarithmic(true)
                .enabled(settings.filters.hpf_enabled)
                .suffix(" Hz")
                .decimals(0)
                .readout_width(58.0),
        )
        .changed()
        {
            changed = true;
        }
    });
    setting_row(ui, "Low-Pass Filter", |ui| {
        if hardware_pill(
            ui,
            if settings.filters.lpf_enabled {
                "ON"
            } else {
                "OFF"
            },
            settings.filters.lpf_enabled,
            SIGNAL_EMERALD,
        )
        .clicked()
        {
            settings.filters.lpf_enabled = !settings.filters.lpf_enabled;
            changed = true;
        }
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.filters.lpf_freq_hz, 1000.0..=22_000.0)
                .track_width(130.0)
                .logarithmic(true)
                .enabled(settings.filters.lpf_enabled)
                .suffix(" Hz")
                .decimals(0)
                .readout_width(64.0),
        )
        .changed()
        {
            changed = true;
        }
    });
    setting_row(ui, "True-Peak Limiter", |ui| {
        if hardware_pill(
            ui,
            if settings.filters.limiter_enabled {
                "ON"
            } else {
                "OFF"
            },
            settings.filters.limiter_enabled,
            SIGNAL_OK,
        )
        .clicked()
        {
            settings.filters.limiter_enabled = !settings.filters.limiter_enabled;
            changed = true;
        }
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut settings.filters.limiter_ceiling_db, -6.0..=0.0)
                .track_width(130.0)
                .accent(SIGNAL_AMBER)
                .enabled(settings.filters.limiter_enabled)
                .reset_value(-0.3)
                .suffix(" dBTP")
                .decimals(1)
                .readout_width(64.0),
        )
        .changed()
        {
            changed = true;
        }
    });

    ui.add_space(4.0);
    ui.horizontal(|ui| {
        ui.label(
            RichText::new("5-Band Crossover Edges")
                .size(FONT_BODY)
                .color(TEXT_PRIMARY),
        );
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if segmented_pill(ui, "Reset Edges", false).clicked() {
                settings.filters.band_edges_hz = DEFAULT_BAND_EDGES_HZ;
                changed = true;
            }
        });
    });
    for idx in 1..5 {
        let label = format!("{} / {}", BAND_LABELS[idx - 1], BAND_LABELS[idx]);
        let lo = (settings.filters.band_edges_hz[idx - 1] * 1.15).max(25.0) as f32;
        let hi = (settings.filters.band_edges_hz[idx + 1] / 1.15).min(20_000.0) as f32;
        if hi > lo + 5.0 {
            let mut hz = (settings.filters.band_edges_hz[idx] as f32).clamp(lo, hi);
            setting_row(ui, &label, |ui| {
                if groove_slider(
                    ui,
                    GrooveSliderSpec::new(&mut hz, lo..=hi)
                        .track_width(150.0)
                        .logarithmic(true)
                        .suffix(" Hz")
                        .decimals(0)
                        .readout_width(64.0),
                )
                .changed()
                {
                    settings.filters.band_edges_hz[idx] = f64::from(hz.round());
                    changed = true;
                }
            });
        }
    }
    changed
}

fn render_audio_io_tab(
    ui: &mut Ui,
    settings: &mut AppSettings,
    inputs: &[(String, String)],
    outputs: &[(String, String)],
    flags: &mut SettingsUpdateFlags,
) {
    section_heading(ui, "CoreAudio Devices & Safety");
    let mut sel_in = settings
        .audio_io
        .preferred_input
        .clone()
        .unwrap_or_else(|| "System Default".to_string());
    setting_row(ui, "Preferred Input", |ui| {
        ComboBox::from_id_salt("settings_pref_in")
            .width(210.0)
            .selected_text(&sel_in)
            .show_ui(ui, |ui| {
                if ui
                    .selectable_value(&mut sel_in, "System Default".to_string(), "System Default")
                    .changed()
                {
                    settings.audio_io.preferred_input = None;
                    flags.audio_io_changed = true;
                }
                for (name, display) in inputs {
                    if ui
                        .selectable_value(&mut sel_in, name.clone(), display.as_str())
                        .changed()
                    {
                        settings.audio_io.preferred_input = Some(name.clone());
                        flags.audio_io_changed = true;
                    }
                }
            });
    });

    let mut sel_out = settings
        .audio_io
        .preferred_output
        .clone()
        .unwrap_or_else(|| "System Default".to_string());
    setting_row(ui, "Preferred Output", |ui| {
        ComboBox::from_id_salt("settings_pref_out")
            .width(210.0)
            .selected_text(&sel_out)
            .show_ui(ui, |ui| {
                if ui
                    .selectable_value(&mut sel_out, "System Default".to_string(), "System Default")
                    .changed()
                {
                    settings.audio_io.preferred_output = None;
                    flags.audio_io_changed = true;
                }
                for (name, display) in outputs {
                    if ui
                        .selectable_value(&mut sel_out, name.clone(), display.as_str())
                        .changed()
                    {
                        settings.audio_io.preferred_output = Some(name.clone());
                        flags.audio_io_changed = true;
                    }
                }
            });
    });

    setting_row(ui, "Passthrough Safety Lock", |ui| {
        let locked = settings.audio_io.passthrough_safety_lock;
        if hardware_pill(
            ui,
            if locked { "Armed Safe" } else { "Unlocked" },
            locked,
            SIGNAL_OK,
        )
        .clicked()
        {
            settings.audio_io.passthrough_safety_lock = !locked;
            flags.settings_changed = true;
        }
    });

    setting_row(ui, "CoreAudio Inventory", |ui| {
        if hardware_pill(ui, "Rescan Devices", false, PHOSPHOR_ACCENT).clicked() {
            flags.rescan_devices = true;
        }
    });

    ui.add_space(6.0);
    ui.label(
        RichText::new(format!("Config file: {}", settings_path().display()))
            .monospace()
            .size(FONT_MICRO)
            .color(TEXT_FAINT),
    );
}

fn section_heading(ui: &mut Ui, title: &str) {
    ui.label(
        RichText::new(title)
            .strong()
            .size(FONT_BODY)
            .color(PHOSPHOR_BRIGHT),
    );
    ui.separator();
}

fn setting_row(ui: &mut Ui, label: &str, add_control: impl FnOnce(&mut Ui)) {
    ui.horizontal(|ui| {
        ui.label(RichText::new(label).size(FONT_BODY).color(TEXT_SECONDARY));
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            add_control(ui);
        });
    });
}
