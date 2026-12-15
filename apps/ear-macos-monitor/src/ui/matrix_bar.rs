use egui::{Align, Layout, Pos2, Rect, RichText, Rounding, Sense, Stroke, Ui, Vec2};

use crate::audio_engine::{AudioMonitorEngine, RtCommand};
use crate::metering::TelemetrySnapshot;
use crate::monitor_dsp::{
    builtin_harman_preset_text, builtin_vocal_check_preset_text, MonitorMode, PreparedEqProfile,
    MONITOR_BAND_COUNT,
};
use crate::ui::band_deck::{default_edges_hz, render_band_deck, BandDeckState};
use crate::ui::groove_slider::{groove_slider, GrooveSliderSpec};
use crate::ui::pixel_canvas::DotMatrixTextures;
use crate::ui::pixel_icons::{icon_label_pill, PixelIcon};
use crate::ui::pixel_theme::{
    paint_hardware_well, segmented_pill, segmented_track_frame, with_alpha, EDGE_LINE, EDGE_STRONG,
    FONT_BODY, FONT_MICRO, PHOSPHOR_ACCENT, RADIUS_MD, RADIUS_SM, SIGNAL_AMBER, SIGNAL_EMERALD,
    SIGNAL_OK, SURFACE_0, TEXT_FAINT, TEXT_SECONDARY,
};
use crate::ui::polar_stage::{render_polar_stage, PolarStageState};

pub struct MatrixBarState {
    pub mode: MonitorMode,
    pub solo_mask: u8,
    pub mute_mask: u8,
    pub band_edges_hz: [f64; MONITOR_BAND_COUNT + 1],
    pub hpf_enabled: bool,
    pub hpf_freq_hz: f32,
    pub lpf_enabled: bool,
    pub lpf_freq_hz: f32,
    pub master_gain_db: f32,
    pub master_muted: bool,
    pub saved_gain_before_mute_db: f32,
    pub limiter_enabled: bool,
    pub limiter_ceiling_db: f32,
    pub eq_enabled: bool,
    pub eq_listen_match: bool,
    pub eq_profile_name: String,
    pub eq_preset_text: Option<String>,
    pub eq_error: Option<String>,
    pub open_autoeq_requested: bool,
    pub polar_stage: PolarStageState,
    pub band_deck: BandDeckState,
}

impl Default for MatrixBarState {
    fn default() -> Self {
        Self {
            mode: MonitorMode::Lr,
            solo_mask: 0,
            mute_mask: 0,
            band_edges_hz: default_edges_hz(),
            hpf_enabled: false,
            hpf_freq_hz: 80.0,
            lpf_enabled: false,
            lpf_freq_hz: 16_000.0,
            master_gain_db: 0.0,
            master_muted: false,
            saved_gain_before_mute_db: 0.0,
            limiter_enabled: true,
            limiter_ceiling_db: -0.3,
            eq_enabled: false,
            eq_listen_match: true,
            eq_profile_name: "Flat".to_string(),
            eq_preset_text: None,
            eq_error: None,
            open_autoeq_requested: false,
            polar_stage: PolarStageState::default(),
            band_deck: BandDeckState::default(),
        }
    }
}

impl MatrixBarState {
    pub fn advance(&mut self, dt_sec: f32, snapshot: &TelemetrySnapshot) {
        self.polar_stage.advance(dt_sec, snapshot);
        self.band_deck
            .advance(dt_sec, self.solo_mask, self.mute_mask, snapshot);
    }

    pub fn toggle_mute(&mut self, engine: &mut AudioMonitorEngine) {
        if self.master_muted {
            self.master_muted = false;
            self.master_gain_db = self.saved_gain_before_mute_db;
        } else {
            self.saved_gain_before_mute_db = self.master_gain_db;
            self.master_muted = true;
            self.master_gain_db = -60.0;
        }
        engine.send_command(RtCommand::SetMasterGainDb(self.master_gain_db));
    }

    pub fn load_eq_preset_text(
        &mut self,
        engine: &mut AudioMonitorEngine,
        text: &str,
        file_name: Option<&str>,
    ) -> Result<(), String> {
        let profile = PreparedEqProfile::from_preset_text(
            text,
            file_name,
            f64::from(engine.sample_rate_hz()),
            self.eq_listen_match,
        )
        .map_err(|err| err.to_string())?;
        self.eq_profile_name = profile.name.clone();
        self.eq_preset_text = Some(text.to_string());
        self.eq_enabled = true;
        engine.apply_eq_profile(&profile, true);
        Ok(())
    }
}

pub fn render_matrix_bar(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut MatrixBarState,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
) -> bool {
    let mut filters_changed = false;
    let avail_w = ui.available_width().max(760.0);
    let dock_h = 142.0_f32;
    let gap = 10.0_f32;
    let polar_w = (avail_w * 0.23).clamp(216.0, 266.0);
    let band_w = (avail_w * 0.31).clamp(270.0, 360.0);
    let right_w = (avail_w - polar_w - band_w - gap * 2.0).max(360.0);

    ui.horizontal_top(|ui| {
        ui.spacing_mut().item_spacing.x = gap;

        ui.allocate_ui(Vec2::new(polar_w, dock_h), |ui| {
            if let Some(next) = render_polar_stage(
                ui,
                state.mode,
                &mut state.polar_stage,
                textures,
                Vec2::new(polar_w, dock_h),
            ) {
                state.mode = next;
                engine.send_command(RtCommand::SetMode(next));
            }
        });

        ui.allocate_ui(Vec2::new(band_w, dock_h), |ui| {
            if render_band_deck(
                ui,
                &mut state.solo_mask,
                &mut state.mute_mask,
                &state.band_edges_hz,
                &mut state.band_deck,
                snapshot,
                textures,
                Vec2::new(band_w, dock_h),
            ) {
                engine.send_command(RtCommand::SetBandMasks {
                    solo_mask: state.solo_mask,
                    mute_mask: state.mute_mask,
                });
            }
        });

        ui.allocate_ui(Vec2::new(right_w, dock_h), |ui| {
            if render_conditioning_console(
                ui,
                engine,
                state,
                snapshot.limiter_gr_db,
                Vec2::new(right_w, dock_h),
            ) {
                filters_changed = true;
            }
        });
    });
    filters_changed
}

fn render_conditioning_console(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut MatrixBarState,
    limiter_gr_db: f32,
    size: Vec2,
) -> bool {
    let mut changed = false;
    let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
    paint_hardware_well(ui.painter(), rect, RADIUS_MD);

    let inner = rect.shrink2(Vec2::new(10.0, 8.0));
    ui.allocate_new_ui(egui::UiBuilder::new().max_rect(inner), |ui| {
        ui.vertical(|ui| {
            ui.spacing_mut().item_spacing.y = 7.0;
            if render_filter_row(ui, engine, state) {
                changed = true;
            }
            paint_console_divider(ui);
            render_eq_row(ui, engine, state);
            paint_console_divider(ui);
            if render_output_row(ui, engine, state, limiter_gr_db) {
                changed = true;
            }
        });
    });
    changed
}

fn paint_console_divider(ui: &mut Ui) {
    let w = ui.available_width().max(10.0);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(w, 1.0), Sense::hover());
    ui.painter().line_segment(
        [
            Pos2::new(rect.left(), rect.center().y),
            Pos2::new(rect.right(), rect.center().y),
        ],
        Stroke::new(1.0_f32, EDGE_LINE),
    );
}

fn render_filter_row(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut MatrixBarState,
) -> bool {
    let mut any_changed = false;
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 5.0;
        let mut hpf_changed = false;
        if icon_label_pill(ui, PixelIcon::Hpf, "HPF", state.hpf_enabled, SIGNAL_EMERALD).clicked() {
            state.hpf_enabled = !state.hpf_enabled;
            hpf_changed = true;
        }
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut state.hpf_freq_hz, 20.0..=1000.0)
                .track_width(68.0)
                .logarithmic(true)
                .enabled(state.hpf_enabled)
                .accent(SIGNAL_EMERALD)
                .reset_value(80.0)
                .suffix("Hz")
                .decimals(0)
                .readout_width(42.0),
        )
        .changed()
        {
            hpf_changed = true;
        }
        if hpf_changed {
            engine.send_command(RtCommand::SetHpf {
                enabled: state.hpf_enabled,
                freq_hz: state.hpf_freq_hz,
            });
            any_changed = true;
        }

        ui.add_space(4.0);

        let mut lpf_changed = false;
        if icon_label_pill(ui, PixelIcon::Lpf, "LPF", state.lpf_enabled, SIGNAL_EMERALD).clicked() {
            state.lpf_enabled = !state.lpf_enabled;
            lpf_changed = true;
        }
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut state.lpf_freq_hz, 1000.0..=22_000.0)
                .track_width(68.0)
                .logarithmic(true)
                .enabled(state.lpf_enabled)
                .accent(SIGNAL_EMERALD)
                .reset_value(16_000.0)
                .suffix("Hz")
                .decimals(0)
                .readout_width(48.0),
        )
        .changed()
        {
            lpf_changed = true;
        }
        if lpf_changed {
            engine.send_command(RtCommand::SetLpf {
                enabled: state.lpf_enabled,
                freq_hz: state.lpf_freq_hz,
            });
            any_changed = true;
        }
    });
    any_changed
}

fn render_eq_row(ui: &mut Ui, engine: &mut AudioMonitorEngine, state: &mut MatrixBarState) {
    ui.horizontal(|ui| {
        if icon_label_pill(
            ui,
            PixelIcon::SlidersEq,
            &truncate_eq_name(&state.eq_profile_name, 14),
            state.eq_enabled,
            SIGNAL_EMERALD,
        )
        .clicked()
        {
            state.eq_enabled = !state.eq_enabled;
            engine.send_command(RtCommand::SetEqEnabled(state.eq_enabled));
        }

        segmented_track_frame().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                let is_harman = state.eq_enabled && state.eq_profile_name.contains("Harman");
                if segmented_pill(ui, "Harman", is_harman).clicked() {
                    match state.load_eq_preset_text(
                        engine,
                        builtin_harman_preset_text(),
                        Some("Harman-Ref.txt"),
                    ) {
                        Ok(()) => state.eq_error = None,
                        Err(err) => state.eq_error = Some(err),
                    }
                }
                let is_vocal = state.eq_enabled && state.eq_profile_name.contains("Vocal");
                if segmented_pill(ui, "Vocal", is_vocal).clicked() {
                    match state.load_eq_preset_text(
                        engine,
                        builtin_vocal_check_preset_text(),
                        Some("Vocal-Check.txt"),
                    ) {
                        Ok(()) => state.eq_error = None,
                        Err(err) => state.eq_error = Some(err),
                    }
                }
                if segmented_pill(ui, "Match", state.eq_listen_match).clicked() {
                    state.eq_listen_match = !state.eq_listen_match;
                    if let Some(text) = state.eq_preset_text.clone() {
                        let name = state.eq_profile_name.clone();
                        match state.load_eq_preset_text(engine, &text, Some(&name)) {
                            Ok(()) => state.eq_error = None,
                            Err(err) => state.eq_error = Some(err),
                        }
                    }
                }
            });
        });

        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if icon_label_pill(ui, PixelIcon::Headphone, "AutoEq", false, PHOSPHOR_ACCENT)
                .on_hover_text("Headphone EQ & AutoEq Editor (⇧⌘E)")
                .clicked()
            {
                state.open_autoeq_requested = true;
            }
        });
    });
}

fn render_output_row(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut MatrixBarState,
    limiter_gr_db: f32,
) -> bool {
    let mut changed = false;
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 5.0;
        ui.label(RichText::new("Out").size(FONT_BODY).color(TEXT_SECONDARY));
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut state.master_gain_db, -60.0..=12.0)
                .track_width(82.0)
                .accent(SIGNAL_EMERALD)
                .zero_notch(0.0)
                .reset_value(0.0)
                .suffix(" dB")
                .decimals(1)
                .readout_width(52.0),
        )
        .changed()
        {
            state.master_muted = false;
            engine.send_command(RtCommand::SetMasterGainDb(state.master_gain_db));
        }

        let lim_accent = if limiter_gr_db < -0.5 {
            SIGNAL_AMBER
        } else {
            SIGNAL_OK
        };
        let mut lim_changed = false;
        if icon_label_pill(
            ui,
            PixelIcon::Limiter,
            "Lim",
            state.limiter_enabled,
            lim_accent,
        )
        .clicked()
        {
            state.limiter_enabled = !state.limiter_enabled;
            lim_changed = true;
        }
        if groove_slider(
            ui,
            GrooveSliderSpec::new(&mut state.limiter_ceiling_db, -6.0..=0.0)
                .track_width(48.0)
                .accent(SIGNAL_AMBER)
                .enabled(state.limiter_enabled)
                .reset_value(-0.3)
                .suffix("dB")
                .decimals(1)
                .readout_width(38.0),
        )
        .changed()
        {
            lim_changed = true;
        }
        if lim_changed {
            engine.send_command(RtCommand::SetLimiter {
                enabled: state.limiter_enabled,
                ceiling_db: state.limiter_ceiling_db,
            });
            changed = true;
        }

        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            let gr_col = if limiter_gr_db < -0.5 {
                SIGNAL_AMBER
            } else {
                TEXT_FAINT
            };
            ui.label(
                RichText::new(format!("GR {limiter_gr_db:+.1}"))
                    .monospace()
                    .size(FONT_MICRO)
                    .color(gr_col),
            );
            paint_gr_micro_bar(ui, limiter_gr_db);
        });
    });
    changed
}

fn paint_gr_micro_bar(ui: &mut Ui, gr_db: f32) {
    let (rect, _) = ui.allocate_exact_size(Vec2::new(32.0, 10.0), Sense::hover());
    let painter = ui.painter();
    painter.rect(
        rect.shrink(0.5),
        Rounding::same(RADIUS_SM - 2.0),
        SURFACE_0,
        Stroke::new(1.0_f32, EDGE_STRONG),
    );
    let norm = (-gr_db / 12.0).clamp(0.0, 1.0);
    if norm > 0.02 {
        let w = (rect.width() - 3.0) * norm;
        let fill = Rect::from_min_max(
            Pos2::new(rect.right() - 1.5 - w, rect.top() + 1.5),
            Pos2::new(rect.right() - 1.5, rect.bottom() - 1.5),
        );
        painter.rect_filled(fill, Rounding::same(1.0), with_alpha(SIGNAL_AMBER, 220));
    }
}

fn truncate_eq_name(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let prefix: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{prefix}…")
}
