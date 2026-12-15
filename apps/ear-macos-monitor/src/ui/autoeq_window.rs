use std::path::PathBuf;

use ear_dsp::biquad::{EqFilterBand, EqFilterType};
use egui::{
    Align, Align2, Color32, ComboBox, Context, Frame, Layout, Margin, Order, RichText, Rounding,
    ScrollArea, Stroke, Ui, Vec2,
};

use crate::autoeq::{
    compatible_targets, delete_local_preset, import_preset_file, list_local_presets,
    load_local_preset, save_local_preset, search_entries, AutoEqClient, AutoEqEntries,
    AutoEqEntryVariant, AutoEqEqualizeRequest, AutoEqEvent, AutoEqTarget, HeadphoneEqProfile,
    HeadphoneEqProfileMeta, LocalPresetEntry,
};
use crate::monitor_dsp::{
    builtin_harman_preset_text, builtin_vocal_check_preset_text, PreparedEqProfile,
};
use crate::settings_store::{save_headphone_eq, HeadphoneEqPersistedState};
use crate::ui::autoeq_canvas::{render_eq_canvas, EqCanvasState};
use crate::ui::groove_slider::{groove_slider, GrooveSliderSpec};
use crate::ui::pixel_canvas::{DotMatrixTextures, UiScratchBuffers};
use crate::ui::pixel_icons::{icon_button, icon_label_pill, PixelIcon};
use crate::ui::pixel_theme::{
    hardware_pill, segmented_pill, segmented_track_frame, EDGE_LINE, FONT_BODY, FONT_LEAD,
    FONT_MICRO, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_LG, RADIUS_MD, SIGNAL_AMBER,
    SIGNAL_EMERALD, SIGNAL_OK, SIGNAL_RED, SURFACE_0, SURFACE_1, TEXT_FAINT, TEXT_SECONDARY,
};

pub struct AutoEqWindowState {
    pub open: bool,
    pub persisted: HeadphoneEqPersistedState,
    pub client: AutoEqClient,
    pub catalog_requested: bool,
    pub entries: AutoEqEntries,
    pub targets: Vec<AutoEqTarget>,
    pub search_query: String,
    pub selected_entry: String,
    pub selected_variant_idx: usize,
    pub selected_target: String,
    pub local_presets: Vec<LocalPresetEntry>,
    pub import_path_input: String,
    pub status_text: String,
    pub status_is_error: bool,
    pub canvas: EqCanvasState,
}

impl AutoEqWindowState {
    pub fn from_persisted(mut persisted: HeadphoneEqPersistedState) -> Self {
        if persisted.profile.is_none() {
            if let Ok(profile) = crate::autoeq::parse_preset_file(
                builtin_harman_preset_text(),
                Some("Harman-Ref.txt"),
            ) {
                persisted.profile = Some(profile);
            }
        }
        let local_presets = list_local_presets().unwrap_or_default();
        Self {
            open: false,
            persisted,
            client: AutoEqClient::new(),
            catalog_requested: false,
            entries: AutoEqEntries::new(),
            targets: Vec::new(),
            search_query: String::new(),
            selected_entry: String::new(),
            selected_variant_idx: 0,
            selected_target: String::new(),
            local_presets,
            import_path_input: String::new(),
            status_text: "Drag handles to adjust Fc/Gain · Scroll over handle for Q".to_string(),
            status_is_error: false,
            canvas: EqCanvasState::default(),
        }
    }

    pub fn ensure_catalog_loaded(&mut self) {
        if !self.catalog_requested {
            self.catalog_requested = true;
            self.client.request_entries();
            self.client.request_targets();
        }
    }

    pub fn poll_events(&mut self) -> bool {
        let mut applied_new_profile = false;
        while let Some(ev) = self.client.poll_event() {
            match ev {
                AutoEqEvent::EntriesLoaded(entries) => {
                    let count = entries.len();
                    self.entries = entries;
                    if self.selected_entry.is_empty() {
                        if let Some(first) = self.entries.keys().next() {
                            self.selected_entry = first.clone();
                        }
                    }
                    self.status_text = format!("AutoEq catalog ready ({count} headphones)");
                    self.status_is_error = false;
                }
                AutoEqEvent::TargetsLoaded(targets) => {
                    self.targets = targets;
                    self.sync_selected_target();
                }
                AutoEqEvent::ProfileEqualized(profile) => {
                    self.status_text = format!(
                        "Applied {} ({} bands, preamp {:+.1} dB)",
                        profile.display_name,
                        profile.filters.len(),
                        profile.preamp_db
                    );
                    self.status_is_error = false;
                    self.persisted.profile = Some(profile);
                    self.persisted.bypassed = false;
                    let _ = save_headphone_eq(&self.persisted);
                    applied_new_profile = true;
                }
                AutoEqEvent::Error { operation, message } => {
                    self.status_text = format!("AutoEq {operation}: {message}");
                    self.status_is_error = true;
                }
            }
        }
        applied_new_profile
    }

    pub fn active_profile_mut(&mut self) -> &mut HeadphoneEqProfile {
        self.persisted
            .profile
            .get_or_insert_with(default_flat_profile)
    }

    pub fn build_prepared_profile(&self, sample_rate_hz: f64) -> Option<PreparedEqProfile> {
        let profile = self.persisted.profile.as_ref()?;
        let apo = profile.to_equalizer_apo_text();
        PreparedEqProfile::from_preset_text(
            &apo,
            Some(&profile.display_name),
            sample_rate_hz,
            self.persisted.listen_match,
        )
        .ok()
    }

    fn sync_selected_target(&mut self) {
        if let Some(variant) = self.current_variant() {
            let compat = compatible_targets(&self.targets, &variant);
            if !compat.is_empty() && !compat.iter().any(|t| t.label == self.selected_target) {
                self.selected_target = compat[0].label.clone();
            }
        } else if self.selected_target.is_empty() {
            if let Some(first) = self.targets.first() {
                self.selected_target = first.label.clone();
            }
        }
    }

    fn current_variant(&self) -> Option<AutoEqEntryVariant> {
        let list = self.entries.get(&self.selected_entry)?;
        list.get(self.selected_variant_idx)
            .or_else(|| list.first())
            .cloned()
    }
}

pub fn render_autoeq_window(
    ctx: &Context,
    state: &mut AutoEqWindowState,
    sample_rate_hz: u32,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) -> bool {
    if !state.open {
        return false;
    }
    state.ensure_catalog_loaded();
    let mut eq_changed = false;
    let mut open_flag = state.open;

    let screen = ctx.screen_rect();
    egui::Area::new(egui::Id::new("ear_autoeq_scrim"))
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

    let win_w = (screen.width() - 72.0).clamp(820.0, 1020.0);
    let win_h = (screen.height() - 80.0).clamp(520.0, 620.0);
    egui::Window::new("Headphone EQ & AutoEq")
        .id(egui::Id::new("ear_autoeq_window"))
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
            let inner_w = win_w - 28.0;
            ui.set_width(inner_w);
            let mut close_clicked = false;
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("Headphone EQ & AutoEq")
                        .strong()
                        .size(FONT_LEAD)
                        .color(PHOSPHOR_BRIGHT),
                );
                ui.add_space(6.0);
                let active_name = state
                    .persisted
                    .profile
                    .as_ref()
                    .map(|p| p.display_name.as_str())
                    .unwrap_or("Flat");
                ui.label(
                    RichText::new(active_name)
                        .monospace()
                        .size(FONT_MICRO)
                        .color(if state.persisted.bypassed {
                            TEXT_FAINT
                        } else {
                            SIGNAL_EMERALD
                        }),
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
                    let enabled = !state.persisted.bypassed;
                    if hardware_pill(
                        ui,
                        if enabled { "Active" } else { "Bypassed" },
                        enabled,
                        SIGNAL_OK,
                    )
                    .clicked()
                    {
                        state.persisted.bypassed = !state.persisted.bypassed;
                        let _ = save_headphone_eq(&state.persisted);
                        eq_changed = true;
                    }
                    if hardware_pill(
                        ui,
                        "Listen Match",
                        state.persisted.listen_match,
                        PHOSPHOR_ACCENT,
                    )
                    .clicked()
                    {
                        state.persisted.listen_match = !state.persisted.listen_match;
                        let _ = save_headphone_eq(&state.persisted);
                        eq_changed = true;
                    }
                });
            });
            if close_clicked {
                state.open = false;
                return;
            }

            ui.add_space(8.0);
            if render_autoeq_catalog_bar(ui, state, sample_rate_hz) {
                eq_changed = true;
            }

            ui.add_space(8.0);
            let canvas_w = ui.available_width().max(520.0);
            let canvas_h = 228.0_f32;
            let bypassed = state.persisted.bypassed;
            let profile = state
                .persisted
                .profile
                .get_or_insert_with(default_flat_profile);
            if render_eq_canvas(
                ui,
                profile.preamp_db,
                &mut profile.filters,
                bypassed,
                &mut state.canvas,
                textures,
                scratch,
                Vec2::new(canvas_w, canvas_h),
            ) {
                profile.is_customized = true;
                let _ = save_headphone_eq(&state.persisted);
                eq_changed = true;
            }

            ui.add_space(8.0);
            if render_preamp_and_actions_row(ui, state) {
                eq_changed = true;
            }

            ui.add_space(8.0);
            let split_w = inner_w;
            let left_w = (split_w * 0.69).max(520.0);
            let right_w = (split_w - left_w - 10.0).max(200.0);
            let bottom_h = 166.0_f32;
            ui.horizontal_top(|ui| {
                ui.spacing_mut().item_spacing.x = 10.0;
                ui.allocate_ui_with_layout(
                    Vec2::new(left_w, bottom_h),
                    Layout::top_down(Align::LEFT),
                    |ui| {
                        if render_band_table(ui, state, left_w, bottom_h) {
                            eq_changed = true;
                        }
                    },
                );
                ui.allocate_ui_with_layout(
                    Vec2::new(right_w, bottom_h),
                    Layout::top_down(Align::LEFT),
                    |ui| {
                        if render_local_presets_panel(ui, state, right_w, bottom_h) {
                            eq_changed = true;
                        }
                    },
                );
            });

            ui.add_space(6.0);
            ui.horizontal(|ui| {
                let status_col = if state.status_is_error {
                    SIGNAL_RED
                } else if state.client.is_busy() {
                    SIGNAL_AMBER
                } else {
                    TEXT_FAINT
                };
                let prefix = if state.client.is_busy() {
                    "Fetching AutoEq… "
                } else {
                    ""
                };
                ui.label(
                    RichText::new(format!("{prefix}{}", state.status_text))
                        .monospace()
                        .size(FONT_MICRO)
                        .color(status_col),
                );
            });
        });

    state.open = state.open && open_flag;
    eq_changed
}

fn render_autoeq_catalog_bar(
    ui: &mut Ui,
    state: &mut AutoEqWindowState,
    sample_rate_hz: u32,
) -> bool {
    Frame::none()
        .fill(SURFACE_0)
        .stroke(Stroke::new(1.0_f32, EDGE_LINE))
        .rounding(Rounding::same(RADIUS_MD))
        .inner_margin(Margin::symmetric(10.0, 7.0))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new("AutoEq").size(FONT_MICRO).color(TEXT_FAINT));
                let search_resp = ui.add(
                    egui::TextEdit::singleline(&mut state.search_query)
                        .desired_width(170.0)
                        .hint_text("Search headphones (e.g. HD 650)…"),
                );
                let matches = search_entries(&state.entries, &state.search_query, 24);
                if search_resp.changed()
                    && !matches.is_empty()
                    && !matches.contains(&state.selected_entry)
                {
                    state.selected_entry = matches[0].clone();
                    state.selected_variant_idx = 0;
                    state.sync_selected_target();
                }

                let combo_label = if state.selected_entry.is_empty() {
                    if state.entries.is_empty() {
                        "Catalog loading…".to_string()
                    } else {
                        "Select headphone…".to_string()
                    }
                } else {
                    truncate(&state.selected_entry, 24)
                };
                ComboBox::from_id_salt("autoeq_model_combo")
                    .width(176.0)
                    .selected_text(combo_label)
                    .show_ui(ui, |ui| {
                        for name in &matches {
                            if ui
                                .selectable_value(
                                    &mut state.selected_entry,
                                    name.clone(),
                                    name.as_str(),
                                )
                                .changed()
                            {
                                state.selected_variant_idx = 0;
                                state.sync_selected_target();
                            }
                        }
                    });

                let variants = state
                    .entries
                    .get(&state.selected_entry)
                    .cloned()
                    .unwrap_or_default();
                let var_lbl = variants
                    .get(state.selected_variant_idx)
                    .map(|v| {
                        if v.rig.is_empty() {
                            v.source.clone()
                        } else {
                            format!("{} · {}", v.source, v.rig)
                        }
                    })
                    .unwrap_or_else(|| "Measurement".to_string());
                ComboBox::from_id_salt("autoeq_variant_combo")
                    .width(126.0)
                    .selected_text(truncate(&var_lbl, 16))
                    .show_ui(ui, |ui| {
                        for (idx, v) in variants.iter().enumerate() {
                            let label = if v.rig.is_empty() {
                                v.source.clone()
                            } else {
                                format!("{} ({})", v.source, v.rig)
                            };
                            if ui
                                .selectable_value(&mut state.selected_variant_idx, idx, label)
                                .changed()
                            {
                                state.sync_selected_target();
                            }
                        }
                    });

                let compat_labels: Vec<String> = if let Some(v) = state.current_variant() {
                    let c = compatible_targets(&state.targets, &v);
                    if c.is_empty() {
                        state.targets.iter().map(|t| t.label.clone()).collect()
                    } else {
                        c.into_iter().map(|t| t.label.clone()).collect()
                    }
                } else {
                    state.targets.iter().map(|t| t.label.clone()).collect()
                };
                let tgt_lbl = if state.selected_target.is_empty() {
                    "Target".to_string()
                } else {
                    truncate(&state.selected_target, 16)
                };
                ComboBox::from_id_salt("autoeq_target_combo")
                    .width(124.0)
                    .selected_text(tgt_lbl)
                    .show_ui(ui, |ui| {
                        for label in &compat_labels {
                            ui.selectable_value(
                                &mut state.selected_target,
                                label.clone(),
                                label.as_str(),
                            );
                        }
                    });

                let can_eq = !state.selected_entry.is_empty()
                    && state.current_variant().is_some()
                    && !state.selected_target.is_empty();
                if hardware_pill(ui, "Equalize", can_eq, SIGNAL_EMERALD).clicked() && can_eq {
                    if let Some(variant) = state.current_variant() {
                        state.client.request_equalize(
                            AutoEqEqualizeRequest {
                                name: state.selected_entry.clone(),
                                source: variant.source.clone(),
                                rig: variant.rig.clone(),
                                target: state.selected_target.clone(),
                                fs: sample_rate_hz,
                            },
                            variant,
                        );
                        state.status_text = format!("Equalizing {}…", state.selected_entry);
                        state.status_is_error = false;
                    }
                }
            });
        });
    false
}

fn render_preamp_and_actions_row(ui: &mut Ui, state: &mut AutoEqWindowState) -> bool {
    let mut changed = false;
    ui.horizontal(|ui| {
        ui.label(
            RichText::new("Preamp")
                .size(FONT_BODY)
                .color(TEXT_SECONDARY),
        );
        let mut preamp_f32 = state.active_profile_mut().preamp_db as f32;
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut preamp_f32, -18.0..=6.0)
                .track_width(130.0)
                .accent(SIGNAL_EMERALD)
                .zero_notch(0.0)
                .reset_value(0.0)
                .suffix(" dB")
                .decimals(1)
                .readout_width(54.0),
        )
        .changed()
        {
            let p = state.active_profile_mut();
            p.preamp_db = f64::from(preamp_f32);
            p.is_customized = true;
            let _ = save_headphone_eq(&state.persisted);
            changed = true;
        }

        ui.add_space(6.0);
        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                if segmented_pill(ui, "Harman", false).clicked() {
                    if let Ok(p) = crate::autoeq::parse_preset_file(
                        builtin_harman_preset_text(),
                        Some("Harman-Ref.txt"),
                    ) {
                        state.persisted.profile = Some(p);
                        state.persisted.bypassed = false;
                        let _ = save_headphone_eq(&state.persisted);
                        changed = true;
                    }
                }
                if segmented_pill(ui, "Vocal", false).clicked() {
                    if let Ok(p) = crate::autoeq::parse_preset_file(
                        builtin_vocal_check_preset_text(),
                        Some("Vocal-Check.txt"),
                    ) {
                        state.persisted.profile = Some(p);
                        state.persisted.bypassed = false;
                        let _ = save_headphone_eq(&state.persisted);
                        changed = true;
                    }
                }
                if segmented_pill(ui, "Flat", false).clicked() {
                    state.persisted.profile = Some(default_flat_profile());
                    let _ = save_headphone_eq(&state.persisted);
                    changed = true;
                }
            });
        });

        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if icon_label_pill(ui, PixelIcon::Save, "Save", false, SIGNAL_EMERALD).clicked() {
                if let Some(p) = state.persisted.profile.as_ref() {
                    match save_local_preset(p) {
                        Ok(path) => {
                            state.local_presets = list_local_presets().unwrap_or_default();
                            state.status_text = format!("Saved {}", path.display());
                            state.status_is_error = false;
                        }
                        Err(err) => {
                            state.status_text = err.to_string();
                            state.status_is_error = true;
                        }
                    }
                }
            }
            if icon_label_pill(ui, PixelIcon::Plus, "Add Band", false, PHOSPHOR_ACCENT).clicked() {
                let p = state.active_profile_mut();
                if p.filters.len() < 12 {
                    p.filters.push(EqFilterBand {
                        enabled: true,
                        filter_type: EqFilterType::Peaking,
                        frequency_hz: 1000.0,
                        gain_db: 0.0,
                        q: 1.41,
                    });
                    state.canvas.selected_index = Some(p.filters.len() - 1);
                    let _ = save_headphone_eq(&state.persisted);
                    changed = true;
                }
            }
        });
    });
    changed
}

fn render_band_table(ui: &mut Ui, state: &mut AutoEqWindowState, width: f32, height: f32) -> bool {
    let mut changed = false;
    let mut remove_idx = None;
    Frame::none()
        .fill(SURFACE_0)
        .stroke(Stroke::new(1.0_f32, EDGE_LINE))
        .rounding(Rounding::same(RADIUS_MD))
        .inner_margin(Margin::same(8.0))
        .show(ui, |ui| {
            ui.set_min_size(Vec2::new(width - 18.0, height - 18.0));
            ui.vertical(|ui| {
                ui.label(
                    RichText::new("Parametric Bands (PK / LS / HS)")
                        .size(FONT_MICRO)
                        .color(TEXT_FAINT),
                );
                ui.add_space(4.0);
                ScrollArea::vertical()
                    .id_salt("autoeq_bands_scroll")
                    .max_height((height - 38.0).max(100.0))
                    .show(ui, |ui| {
                        ui.vertical(|ui| {
                            ui.spacing_mut().item_spacing.y = 4.0;
                            let selected = &mut state.canvas.selected_index;
                            let profile = state
                                .persisted
                                .profile
                                .get_or_insert_with(default_flat_profile);
                            for (idx, band) in profile.filters.iter_mut().enumerate() {
                                ui.horizontal(|ui| {
                                    let is_sel = *selected == Some(idx);
                                    if segmented_pill(ui, &format!("#{}", idx + 1), is_sel)
                                        .clicked()
                                    {
                                        *selected = Some(idx);
                                    }
                                    if segmented_pill(
                                        ui,
                                        if band.enabled { "ON" } else { "OFF" },
                                        band.enabled,
                                    )
                                    .clicked()
                                    {
                                        band.enabled = !band.enabled;
                                        changed = true;
                                    }
                                    let next_type = match band.filter_type {
                                        EqFilterType::Peaking => ("PK", EqFilterType::LowShelf),
                                        EqFilterType::LowShelf => ("LS", EqFilterType::HighShelf),
                                        EqFilterType::HighShelf => ("HS", EqFilterType::Peaking),
                                    };
                                    if segmented_pill(ui, next_type.0, true).clicked() {
                                        band.filter_type = next_type.1;
                                        changed = true;
                                    }
                                    let mut freq = band.frequency_hz as f32;
                                    if groove_slider(
                                        ui,
                                        GrooveSliderSpec::new(&mut freq, 20.0..=20_000.0)
                                            .track_width(72.0)
                                            .logarithmic(true)
                                            .suffix("Hz")
                                            .decimals(0)
                                            .readout_width(48.0),
                                    )
                                    .changed()
                                    {
                                        band.frequency_hz = f64::from(freq.round());
                                        changed = true;
                                    }
                                    let mut gain = band.gain_db as f32;
                                    if groove_slider(
                                        ui,
                                        GrooveSliderSpec::new(&mut gain, -18.0..=12.0)
                                            .track_width(64.0)
                                            .accent(SIGNAL_EMERALD)
                                            .zero_notch(0.0)
                                            .reset_value(0.0)
                                            .suffix("dB")
                                            .decimals(1)
                                            .readout_width(46.0),
                                    )
                                    .changed()
                                    {
                                        band.gain_db = f64::from((gain * 10.0).round() / 10.0);
                                        changed = true;
                                    }
                                    let mut q = band.q as f32;
                                    if groove_slider(
                                        ui,
                                        GrooveSliderSpec::new(&mut q, 0.1..=12.0)
                                            .track_width(48.0)
                                            .logarithmic(true)
                                            .suffix("Q")
                                            .decimals(2)
                                            .readout_width(40.0),
                                    )
                                    .changed()
                                    {
                                        band.q = f64::from((q * 100.0).round() / 100.0);
                                        changed = true;
                                    }
                                    if icon_button(
                                        ui,
                                        PixelIcon::Trash,
                                        Vec2::new(20.0, 20.0),
                                        false,
                                        SIGNAL_RED,
                                    )
                                    .clicked()
                                    {
                                        remove_idx = Some(idx);
                                    }
                                });
                            }
                        });
                    });
            });
        });
    if let Some(idx) = remove_idx {
        let p = state.active_profile_mut();
        if p.filters.len() > 1 && idx < p.filters.len() {
            p.filters.remove(idx);
            changed = true;
        }
    }
    if changed {
        state.active_profile_mut().is_customized = true;
        let _ = save_headphone_eq(&state.persisted);
    }
    changed
}

fn render_local_presets_panel(
    ui: &mut Ui,
    state: &mut AutoEqWindowState,
    width: f32,
    height: f32,
) -> bool {
    let mut changed = false;
    let mut load_path: Option<PathBuf> = None;
    let mut delete_name: Option<String> = None;
    Frame::none()
        .fill(SURFACE_0)
        .stroke(Stroke::new(1.0_f32, EDGE_LINE))
        .rounding(Rounding::same(RADIUS_MD))
        .inner_margin(Margin::same(8.0))
        .show(ui, |ui| {
            ui.set_min_size(Vec2::new(width - 18.0, height - 18.0));
            ui.vertical(|ui| {
                ui.set_width(width - 18.0);
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("Local Presets")
                            .size(FONT_MICRO)
                            .color(TEXT_FAINT),
                    );
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if icon_label_pill(ui, PixelIcon::Upload, "Import", false, PHOSPHOR_ACCENT)
                            .clicked()
                        {
                            let p = state.import_path_input.trim().to_string();
                            if !p.is_empty() {
                                match import_preset_file(&PathBuf::from(&p)) {
                                    Ok(profile) => {
                                        state.persisted.profile = Some(profile);
                                        state.persisted.bypassed = false;
                                        state.local_presets =
                                            list_local_presets().unwrap_or_default();
                                        let _ = save_headphone_eq(&state.persisted);
                                        state.status_text = format!("Imported {p}");
                                        state.status_is_error = false;
                                        changed = true;
                                    }
                                    Err(err) => {
                                        state.status_text = err.to_string();
                                        state.status_is_error = true;
                                    }
                                }
                            }
                        }
                    });
                });
                ui.add_space(4.0);
                ui.add(
                    egui::TextEdit::singleline(&mut state.import_path_input)
                        .desired_width(width - 22.0)
                        .hint_text("Path to .txt / .json preset…"),
                );
                ui.add_space(4.0);
                ScrollArea::vertical()
                    .id_salt("autoeq_local_presets_scroll")
                    .max_height((height - 76.0).max(60.0))
                    .show(ui, |ui| {
                        ui.vertical(|ui| {
                            if state.local_presets.is_empty() {
                                ui.label(
                                    RichText::new(
                                        "No saved presets yet. Click Save or drop .txt/.json.",
                                    )
                                    .size(FONT_MICRO)
                                    .color(TEXT_FAINT),
                                );
                            }
                            for entry in &state.local_presets {
                                ui.horizontal(|ui| {
                                    if hardware_pill(
                                        ui,
                                        &truncate(&entry.display_name, 20),
                                        false,
                                        PHOSPHOR_ACCENT,
                                    )
                                    .clicked()
                                    {
                                        load_path = Some(entry.path.clone());
                                    }
                                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                        if icon_button(
                                            ui,
                                            PixelIcon::Trash,
                                            Vec2::new(19.0, 19.0),
                                            false,
                                            SIGNAL_RED,
                                        )
                                        .clicked()
                                        {
                                            delete_name = Some(entry.file_name.clone());
                                        }
                                    });
                                });
                            }
                        });
                    });
            });
        });

    if let Some(path) = load_path {
        match load_local_preset(&path) {
            Ok(profile) => {
                state.status_text = format!("Loaded {}", profile.display_name);
                state.status_is_error = false;
                state.persisted.profile = Some(profile);
                state.persisted.bypassed = false;
                let _ = save_headphone_eq(&state.persisted);
                changed = true;
            }
            Err(err) => {
                state.status_text = err.to_string();
                state.status_is_error = true;
            }
        }
    }
    if let Some(name) = delete_name {
        if let Err(err) = delete_local_preset(&name) {
            state.status_text = err.to_string();
            state.status_is_error = true;
        } else {
            state.local_presets = list_local_presets().unwrap_or_default();
        }
    }
    changed
}

fn default_flat_profile() -> HeadphoneEqProfile {
    HeadphoneEqProfile {
        id: "flat|default".to_string(),
        display_name: "Flat Reference".to_string(),
        meta: HeadphoneEqProfileMeta {
            name: "Flat Reference".to_string(),
            source: "builtin".to_string(),
            rig: String::new(),
            form: "custom".to_string(),
            target_label: "Flat".to_string(),
            origin: "builtin".to_string(),
            imported_from: None,
        },
        preamp_db: 0.0,
        filters: vec![
            EqFilterBand {
                enabled: true,
                filter_type: EqFilterType::LowShelf,
                frequency_hz: 105.0,
                gain_db: 0.0,
                q: 0.71,
            },
            EqFilterBand {
                enabled: true,
                filter_type: EqFilterType::Peaking,
                frequency_hz: 1000.0,
                gain_db: 0.0,
                q: 1.41,
            },
            EqFilterBand {
                enabled: true,
                filter_type: EqFilterType::HighShelf,
                frequency_hz: 8000.0,
                gain_db: 0.0,
                q: 0.71,
            },
        ],
        is_customized: false,
    }
}

fn truncate(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let prefix: String = s.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{prefix}…")
}
