use egui::{RichText, Slider, Ui};

use crate::audio_engine::{AudioMonitorEngine, RtCommand};
use crate::monitor_dsp::{
    builtin_harman_preset_text, builtin_vocal_check_preset_text, effective_band_mask, MonitorMode,
    PreparedEqProfile, BAND_LABELS, BAND_RANGE_LABELS, FULL_BAND_MASK, MONITOR_BAND_COUNT,
};
use crate::ui::theme::{
    toggle_pill, ACCENT_CYAN, SIGNAL_AMBER, SIGNAL_GREEN, SIGNAL_PURPLE, SIGNAL_RED, TEXT_MUTED,
    TEXT_SECONDARY,
};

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
        }
    }
}

impl MatrixBarState {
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
    limiter_gr_db: f32,
) {
    ui.horizontal_wrapped(|ui| {
        ui.label(
            RichText::new("MATRIX")
                .size(10.0)
                .monospace()
                .color(TEXT_MUTED),
        );
        for mode in MonitorMode::ALL {
            let active = state.mode == mode;
            if toggle_pill(ui, mode.label(), active, ACCENT_CYAN).clicked() && !active {
                state.mode = mode;
                engine.send_command(RtCommand::SetMode(mode));
            }
        }

        ui.separator();
        ui.label(
            RichText::new("5-BAND")
                .size(10.0)
                .monospace()
                .color(TEXT_MUTED),
        );
        let mut mask_changed = false;
        for idx in 0..MONITOR_BAND_COUNT {
            let bit = 1_u8 << idx;
            let is_solo = (state.solo_mask & bit) != 0;
            let is_mute = (state.mute_mask & bit) != 0;
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                if toggle_pill(ui, BAND_LABELS[idx], is_solo, SIGNAL_AMBER)
                    .on_hover_text(format!(
                        "Solo {} ({} Hz)",
                        BAND_LABELS[idx], BAND_RANGE_LABELS[idx]
                    ))
                    .clicked()
                {
                    state.solo_mask ^= bit;
                    mask_changed = true;
                }
                if toggle_pill(ui, "M", is_mute, SIGNAL_RED)
                    .on_hover_text(format!("Mute {}", BAND_LABELS[idx]))
                    .clicked()
                {
                    state.mute_mask ^= bit;
                    mask_changed = true;
                }
            });
        }
        let eff = effective_band_mask(state.solo_mask, state.mute_mask);
        if eff != FULL_BAND_MASK && toggle_pill(ui, "ALL", false, SIGNAL_GREEN).clicked() {
            state.solo_mask = 0;
            state.mute_mask = 0;
            mask_changed = true;
        }
        if mask_changed {
            engine.send_command(RtCommand::SetBandMasks {
                solo_mask: state.solo_mask,
                mute_mask: state.mute_mask,
            });
        }
    });

    ui.add_space(4.0);
    ui.horizontal_wrapped(|ui| {
        render_filters_and_eq(ui, engine, state);
        ui.separator();
        render_gain_and_limiter(ui, engine, state, limiter_gr_db);
    });
}

fn render_filters_and_eq(ui: &mut Ui, engine: &mut AudioMonitorEngine, state: &mut MatrixBarState) {
    let mut hpf_changed = false;
    if toggle_pill(ui, "HPF", state.hpf_enabled, ACCENT_CYAN).clicked() {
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

    let mut lpf_changed = false;
    if toggle_pill(ui, "LPF", state.lpf_enabled, ACCENT_CYAN).clicked() {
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

    ui.separator();
    ui.label(RichText::new("EQ").size(10.0).monospace().color(TEXT_MUTED));
    if toggle_pill(ui, &state.eq_profile_name, state.eq_enabled, SIGNAL_PURPLE)
        .on_hover_text("Toggle Headphone PEQ (drop .txt/.json AutoEq file to load)")
        .clicked()
    {
        state.eq_enabled = !state.eq_enabled;
        engine.send_command(RtCommand::SetEqEnabled(state.eq_enabled));
    }
    if toggle_pill(ui, "HARMAN", false, TEXT_SECONDARY).clicked() {
        let _ =
            state.load_eq_preset_text(engine, builtin_harman_preset_text(), Some("Harman-Ref.txt"));
    }
    if toggle_pill(ui, "VOCAL", false, TEXT_SECONDARY).clicked() {
        let _ = state.load_eq_preset_text(
            engine,
            builtin_vocal_check_preset_text(),
            Some("Vocal-Check.txt"),
        );
    }
    if toggle_pill(ui, "MATCH", state.eq_listen_match, SIGNAL_PURPLE)
        .on_hover_text("Equal-power listen-match gain compensation")
        .clicked()
    {
        state.eq_listen_match = !state.eq_listen_match;
        if let Some(text) = state.eq_preset_text.clone() {
            let name = state.eq_profile_name.clone();
            let _ = state.load_eq_preset_text(engine, &text, Some(&name));
        }
    }
}

fn render_gain_and_limiter(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    state: &mut MatrixBarState,
    limiter_gr_db: f32,
) {
    ui.label(
        RichText::new("GAIN")
            .size(10.0)
            .monospace()
            .color(TEXT_MUTED),
    );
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
    if toggle_pill(
        ui,
        "0 dB",
        state.master_gain_db.abs() < 0.05,
        TEXT_SECONDARY,
    )
    .clicked()
    {
        state.master_gain_db = 0.0;
        engine.send_command(RtCommand::SetMasterGainDb(0.0));
    }

    ui.separator();
    let mut lim_changed = false;
    let lim_color = if limiter_gr_db < -0.5 {
        SIGNAL_AMBER
    } else {
        SIGNAL_GREEN
    };
    if toggle_pill(ui, "LIMIT", state.limiter_enabled, lim_color).clicked() {
        state.limiter_enabled = !state.limiter_enabled;
        lim_changed = true;
    }
    let lim_slider = Slider::new(&mut state.limiter_ceiling_db, -6.0..=0.0)
        .suffix(" dB")
        .fixed_decimals(1);
    if ui.add_enabled(state.limiter_enabled, lim_slider).changed() {
        lim_changed = true;
    }
    if lim_changed {
        engine.send_command(RtCommand::SetLimiter {
            enabled: state.limiter_enabled,
            ceiling_db: state.limiter_ceiling_db,
        });
    }
    ui.label(
        RichText::new(format!("GR {limiter_gr_db:+.1} dB"))
            .monospace()
            .size(11.0)
            .color(if limiter_gr_db < -0.5 {
                SIGNAL_AMBER
            } else {
                TEXT_MUTED
            }),
    );
}
