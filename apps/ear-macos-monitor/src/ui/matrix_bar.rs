use egui::{Align, Layout, Pos2, Rect, RichText, Rounding, Sense, Slider, Stroke, Ui, Vec2};

use crate::audio_engine::{AudioMonitorEngine, RtCommand};
use crate::metering::TelemetrySnapshot;
use crate::monitor_dsp::{
    builtin_harman_preset_text, builtin_vocal_check_preset_text, MonitorMode, PreparedEqProfile,
};
use crate::ui::band_deck::{render_band_deck, BandDeckState};
use crate::ui::pixel_icons::{icon_label_pill, PixelIcon};
use crate::ui::pixel_theme::{
    paint_hardware_well, segmented_pill, segmented_track_frame, with_alpha, EDGE_LINE, FONT_BODY,
    FONT_MICRO, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_MD, RADIUS_SM, SIGNAL_AMBER, SIGNAL_OK,
    SURFACE_0, TEXT_FAINT, TEXT_PRIMARY, TEXT_SECONDARY,
};
use crate::ui::polar_stage::{render_polar_stage, PolarStageState};

pub struct MatrixBarState {
    pub mode: MonitorMode,
    pub solo_mask: u8,
    pub mute_mask: u8,
    pub hpf_enabled: bool,
    pub hpf_freq_hz: f32,
    pub lpf_enabled: bool,
    pub lpf_freq_hz: f32,
    pub master_gain_db: f32,
    pub limiter_enabled: bool,
    pub limiter_ceiling_db: f32,
    pub eq_enabled: bool,
    pub eq_listen_match: bool,
    pub eq_profile_name: String,
    pub eq_preset_text: Option<String>,
    pub eq_error: Option<String>,
    pub polar_stage: PolarStageState,
    pub band_deck: BandDeckState,
}

impl Default for MatrixBarState {
    fn default() -> Self {
        Self {
            mode: MonitorMode::Lr,
            solo_mask: 0,
            mute_mask: 0,
            hpf_enabled: false,
            hpf_freq_hz: 80.0,
            lpf_enabled: false,
            lpf_freq_hz: 16_000.0,
            master_gain_db: 0.0,
            limiter_enabled: true,
            limiter_ceiling_db: -0.3,
            eq_enabled: false,
            eq_listen_match: true,
            eq_profile_name: "Flat".to_string(),
            eq_preset_text: None,
            eq_error: None,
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
) {
    let avail_w = ui.available_width().max(760.0);
    let dock_h = 138.0_f32;
    let gap = 10.0_f32;
    let polar_w = (avail_w * 0.24).clamp(220.0, 270.0);
    let band_w = (avail_w * 0.33).clamp(280.0, 380.0);
    let right_w = (avail_w - polar_w - band_w - gap * 2.0).max(320.0);

    ui.horizontal_top(|ui| {
        ui.spacing_mut().item_spacing.x = gap;

        ui.allocate_ui(Vec2::new(polar_w, dock_h), |ui| {
            if let Some(next) = render_polar_stage(
                ui,
                state.mode,
                &mut state.polar_stage,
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
                &mut state.band_deck,
                snapshot,
                Vec2::new(band_w, dock_h),
            ) {
                engine.send_command(RtCommand::SetBandMasks {
                    solo_mask: state.solo_mask,
                    mute_mask: state.mute_mask,
                });
            }
        });

        ui.allocate_ui(Vec2::new(right_w, dock_h), |ui| {
            render_conditioning_console(
                ui,
                engine,
                state,
                snapshot.limiter_gr_db,
                Vec2::new(right_w, dock_h),
            );
        });
    });
}

fn render_conditioning_console(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut MatrixBarState,
    limiter_gr_db: f32,
    size: Vec2,
) {
    let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
    let painter = ui.painter_at(rect);
    paint_hardware_well(&painter, rect, RADIUS_MD);

    let inner = rect.shrink2(Vec2::new(10.0, 8.0));
    ui.allocate_new_ui(egui::UiBuilder::new().max_rect(inner), |ui| {
        ui.vertical(|ui| {
            ui.spacing_mut().item_spacing.y = 7.0;
            render_filter_row(ui, engine, state);
            paint_console_divider(ui);
            render_eq_row(ui, engine, state);
            paint_console_divider(ui);
            render_output_row(ui, engine, state, limiter_gr_db);
        });
    });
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

fn render_filter_row(ui: &mut Ui, engine: &mut AudioMonitorEngine, state: &mut MatrixBarState) {
    ui.horizontal(|ui| {
        ui.spacing_mut().slider_width = 70.0;
        let mut hpf_changed = false;
        if icon_label_pill(
            ui,
            PixelIcon::Hpf,
            "HPF",
            state.hpf_enabled,
            PHOSPHOR_ACCENT,
        )
        .clicked()
        {
            state.hpf_enabled = !state.hpf_enabled;
            hpf_changed = true;
        }
        let hpf_slider = Slider::new(&mut state.hpf_freq_hz, 20.0..=1000.0)
            .logarithmic(true)
            .suffix(" Hz")
            .fixed_decimals(0);
        if ui.add_enabled(state.hpf_enabled, hpf_slider).changed() {
            hpf_changed = true;
        }
        if hpf_changed {
            engine.send_command(RtCommand::SetHpf {
                enabled: state.hpf_enabled,
                freq_hz: state.hpf_freq_hz,
            });
        }

        ui.add_space(6.0);

        let mut lpf_changed = false;
        if icon_label_pill(
            ui,
            PixelIcon::Lpf,
            "LPF",
            state.lpf_enabled,
            PHOSPHOR_ACCENT,
        )
        .clicked()
        {
            state.lpf_enabled = !state.lpf_enabled;
            lpf_changed = true;
        }
        let lpf_slider = Slider::new(&mut state.lpf_freq_hz, 1000.0..=22_000.0)
            .logarithmic(true)
            .suffix(" Hz")
            .fixed_decimals(0);
        if ui.add_enabled(state.lpf_enabled, lpf_slider).changed() {
            lpf_changed = true;
        }
        if lpf_changed {
            engine.send_command(RtCommand::SetLpf {
                enabled: state.lpf_enabled,
                freq_hz: state.lpf_freq_hz,
            });
        }
    });
}

fn render_eq_row(ui: &mut Ui, engine: &mut AudioMonitorEngine, state: &mut MatrixBarState) {
    ui.horizontal(|ui| {
        if icon_label_pill(
            ui,
            PixelIcon::SlidersEq,
            &state.eq_profile_name,
            state.eq_enabled,
            PHOSPHOR_ACCENT,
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
    });
}

fn render_output_row(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut MatrixBarState,
    limiter_gr_db: f32,
) {
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 4.0;
        ui.spacing_mut().slider_width = 52.0;
        ui.label(RichText::new("Out").size(FONT_BODY).color(TEXT_SECONDARY));
        if ui
            .add(
                Slider::new(&mut state.master_gain_db, -60.0..=12.0)
                    .suffix(" dB")
                    .fixed_decimals(1),
            )
            .changed()
        {
            engine.send_command(RtCommand::SetMasterGainDb(state.master_gain_db));
        }
        if segmented_pill(ui, "0 dB", state.master_gain_db.abs() < 0.05).clicked() {
            state.master_gain_db = 0.0;
            engine.send_command(RtCommand::SetMasterGainDb(0.0));
        }

        ui.add_space(2.0);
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
        ui.spacing_mut().slider_width = 44.0;
        let lim_slider = Slider::new(&mut state.limiter_ceiling_db, -6.0..=0.0).fixed_decimals(1);
        if ui.add_enabled(state.limiter_enabled, lim_slider).changed() {
            lim_changed = true;
        }
        if lim_changed {
            engine.send_command(RtCommand::SetLimiter {
                enabled: state.limiter_enabled,
                ceiling_db: state.limiter_ceiling_db,
            });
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
    let _ = (PHOSPHOR_BRIGHT, TEXT_PRIMARY);
}

fn paint_gr_micro_bar(ui: &mut Ui, gr_db: f32) {
    let (rect, _) = ui.allocate_exact_size(Vec2::new(38.0, 10.0), Sense::hover());
    let painter = ui.painter_at(rect);
    painter.rect(
        rect,
        Rounding::same(RADIUS_SM - 2.0),
        SURFACE_0,
        Stroke::new(1.0_f32, crate::ui::pixel_theme::EDGE_STRONG),
    );
    let norm = (-gr_db / 12.0).clamp(0.0, 1.0);
    if norm > 0.02 {
        let w = (rect.width() - 2.0) * norm;
        let fill = Rect::from_min_max(
            Pos2::new(rect.right() - 1.0 - w, rect.top() + 1.0),
            Pos2::new(rect.right() - 1.0, rect.bottom() - 1.0),
        );
        painter.rect_filled(fill, Rounding::same(1.0), with_alpha(SIGNAL_AMBER, 220));
    }
}
