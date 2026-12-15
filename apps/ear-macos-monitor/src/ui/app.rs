use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use eframe::egui;
use egui::{TextureHandle, ViewportCommand};

use crate::audio_engine::{AudioMonitorEngine, RtCommand};
use crate::autoeq::parse_preset_file;
use crate::metering::{GoniometerMode, TelemetrySnapshot};
use crate::monitor_dsp::{builtin_harman_preset_text, MonitorMode};
use crate::settings_store::{
    load_headphone_eq, load_settings, save_headphone_eq, save_settings, AppSettings,
};
use crate::signal_source::{ActiveSourceKind, GeneratorConfig, GeneratorWaveform};
use crate::ui::app_icon::{load_toolbar_icon_texture, viewport_icon_data};
use crate::ui::autoeq_window::{render_autoeq_window, AutoEqWindowState};
use crate::ui::goniometer_view::render_goniometer_view;
use crate::ui::level_meter::render_level_meter;
use crate::ui::loudness_view::render_loudness_view;
use crate::ui::matrix_bar::{render_matrix_bar, MatrixBarState};
use crate::ui::pixel_canvas::{DotMatrixTextures, UiScratchBuffers};
use crate::ui::pixel_theme::{
    apply_cockpit_theme, module_frame, paint_specular_top, EDGE_LINE, SURFACE_0, SURFACE_1,
};
use crate::ui::preview_capture::PreviewCaptureState;
use crate::ui::settings_window::{render_settings_window, SettingsWindowState};
use crate::ui::spectrum_view::render_spectrum_view;
use crate::ui::top_bar::{render_top_bar, TopBarState};

const MAX_PRESET_BYTES: u64 = 512 * 1024;
const FRAME_INTERVAL_60HZ: Duration = Duration::from_nanos(16_666_667);

pub struct EarMonitorApp {
    engine: AudioMonitorEngine,
    settings: AppSettings,
    top_bar: TopBarState,
    matrix_bar: MatrixBarState,
    settings_win: SettingsWindowState,
    autoeq_win: AutoEqWindowState,
    last_snapshot: TelemetrySnapshot,
    theme_applied: bool,
    textures: Option<DotMatrixTextures>,
    app_icon_tex: Option<TextureHandle>,
    scratch: UiScratchBuffers,
    last_frame_at: Instant,
    capture: PreviewCaptureState,
}

impl EarMonitorApp {
    pub fn new(initial_file: Option<PathBuf>) -> Result<Self, String> {
        let mut engine = AudioMonitorEngine::new().map_err(|err| err.to_string())?;
        let capture = PreviewCaptureState::from_env();
        let mut settings = if capture.is_active() {
            AppSettings::default()
        } else {
            load_settings()
        };
        let eq_state = if capture.is_active() {
            crate::settings_store::HeadphoneEqPersistedState::default()
        } else {
            load_headphone_eq()
        };

        let mut top_bar = TopBarState::from_engine(&engine);
        let mut matrix_bar = MatrixBarState::default();
        let mut settings_win = SettingsWindowState::default();
        let mut autoeq_win = AutoEqWindowState::from_persisted(eq_state);

        sync_matrix_from_settings(&mut matrix_bar, &settings);
        let _ = engine.apply_app_settings(&settings);
        if !autoeq_win.persisted.bypassed {
            let _ = engine.apply_headphone_eq_state(&autoeq_win.persisted);
        }
        sync_matrix_from_autoeq(&mut matrix_bar, &autoeq_win);

        if let Some(path) = initial_file {
            match engine.open_audio_file(&path) {
                Ok(_) => {
                    top_bar.active_source = ActiveSourceKind::LocalFile;
                    top_bar.manual_file_path = path.display().to_string();
                }
                Err(err) => {
                    top_bar.error_banner = Some(err.to_string());
                }
            }
        } else if capture.is_active() {
            apply_capture_demo_preset(
                capture.demo_preset(),
                &mut engine,
                &mut settings,
                &mut top_bar,
                &mut matrix_bar,
                &mut settings_win,
                &mut autoeq_win,
            );
        }

        let last_snapshot = engine.pump_and_snapshot();
        Ok(Self {
            engine,
            settings,
            top_bar,
            matrix_bar,
            settings_win,
            autoeq_win,
            last_snapshot,
            theme_applied: false,
            textures: None,
            app_icon_tex: None,
            scratch: UiScratchBuffers::default(),
            last_frame_at: Instant::now(),
            capture,
        })
    }

    fn handle_dropped_files(&mut self, ctx: &egui::Context) {
        let dropped: Vec<PathBuf> = ctx.input(|i| {
            i.raw
                .dropped_files
                .iter()
                .filter_map(|f| f.path.clone())
                .collect()
        });
        for path in dropped {
            self.load_dropped_path(&path);
        }
    }

    fn load_dropped_path(&mut self, path: &Path) {
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "txt" || ext == "json" {
            match fs::metadata(path) {
                Ok(meta) if meta.len() > MAX_PRESET_BYTES => {
                    self.top_bar.error_banner = Some(format!(
                        "EQ preset too large ({} bytes, max {MAX_PRESET_BYTES})",
                        meta.len()
                    ));
                    return;
                }
                Err(err) => {
                    self.top_bar.error_banner = Some(format!("EQ preset stat failed: {err}"));
                    return;
                }
                Ok(_) => {}
            }
            match fs::read_to_string(path) {
                Ok(text) => {
                    let name = path.file_name().and_then(|s| s.to_str());
                    match parse_preset_file(&text, name) {
                        Ok(profile) => {
                            self.autoeq_win.persisted.profile = Some(profile);
                            self.autoeq_win.persisted.bypassed = false;
                            let _ = save_headphone_eq(&self.autoeq_win.persisted);
                            self.apply_autoeq_to_engine();
                            self.top_bar.error_banner = None;
                        }
                        Err(err) => {
                            self.top_bar.error_banner = Some(err.to_string());
                        }
                    }
                }
                Err(err) => {
                    self.top_bar.error_banner = Some(format!("EQ preset read failed: {err}"));
                }
            }
            return;
        }
        self.open_audio_path(path);
    }

    fn open_audio_path(&mut self, path: &Path) {
        match self.engine.open_audio_file(path) {
            Ok(_) => {
                self.top_bar.active_source = ActiveSourceKind::LocalFile;
                self.top_bar.manual_file_path = path.display().to_string();
                self.top_bar.error_banner = None;
            }
            Err(err) => {
                self.top_bar.error_banner = Some(err.to_string());
            }
        }
    }

    fn apply_autoeq_to_engine(&mut self) {
        match self
            .engine
            .apply_headphone_eq_state(&self.autoeq_win.persisted)
        {
            Ok(()) => {
                sync_matrix_from_autoeq(&mut self.matrix_bar, &self.autoeq_win);
                self.top_bar.error_banner = None;
            }
            Err(err) => {
                self.top_bar.error_banner = Some(err.to_string());
            }
        }
    }

    fn handle_shortcuts(&mut self, ctx: &egui::Context) {
        let mut quit_requested = false;
        let mut close_window = false;
        let mut open_dialog = false;
        let mut reset_meters = false;
        let mut toggle_mute = false;
        let mut toggle_play = false;
        let mut mode_pick = None;
        let typing = ctx.wants_keyboard_input();

        ctx.input(|i| {
            let cmd = i.modifiers.command;
            let shift = i.modifiers.shift;
            if cmd && i.key_pressed(egui::Key::Q) {
                quit_requested = true;
                return;
            }
            if cmd && i.key_pressed(egui::Key::Comma) {
                self.settings_win.open = !self.settings_win.open;
                return;
            }
            if cmd && shift && i.key_pressed(egui::Key::E) {
                self.autoeq_win.open = !self.autoeq_win.open;
                return;
            }
            if cmd && i.key_pressed(egui::Key::O) {
                open_dialog = true;
                return;
            }
            if cmd && i.key_pressed(egui::Key::R) {
                reset_meters = true;
                return;
            }
            if cmd && i.key_pressed(egui::Key::M) {
                toggle_mute = true;
                return;
            }
            if cmd && i.key_pressed(egui::Key::W) {
                if self.autoeq_win.open {
                    self.autoeq_win.open = false;
                } else if self.settings_win.open {
                    self.settings_win.open = false;
                } else {
                    close_window = true;
                }
                return;
            }
            if i.key_pressed(egui::Key::Escape) {
                if self.autoeq_win.open {
                    self.autoeq_win.open = false;
                } else if self.settings_win.open {
                    self.settings_win.open = false;
                }
                return;
            }
            if typing || i.modifiers.any() {
                return;
            }
            if i.key_pressed(egui::Key::Space) {
                toggle_play = true;
            }
            if i.key_pressed(egui::Key::Num1) {
                mode_pick = Some(MonitorMode::Lr);
            } else if i.key_pressed(egui::Key::Num2) {
                mode_pick = Some(MonitorMode::Swap);
            } else if i.key_pressed(egui::Key::Num3) {
                mode_pick = Some(MonitorMode::Left);
            } else if i.key_pressed(egui::Key::Num4) {
                mode_pick = Some(MonitorMode::Right);
            } else if i.key_pressed(egui::Key::Num5) {
                mode_pick = Some(MonitorMode::Mid);
            } else if i.key_pressed(egui::Key::Num6) {
                mode_pick = Some(MonitorMode::Side);
            }
        });

        if quit_requested || close_window {
            ctx.send_viewport_cmd(ViewportCommand::Close);
            return;
        }
        if open_dialog {
            self.top_bar.open_native_file_dialog();
        }
        if reset_meters {
            self.engine.reset_loudness();
            self.engine.clear_clips();
        }
        if toggle_mute {
            self.matrix_bar.toggle_mute(&mut self.engine);
        }
        if toggle_play
            && self.top_bar.active_source == ActiveSourceKind::LocalFile
            && self.engine.file_info().is_some()
        {
            let next = !self.engine.is_file_playing();
            self.engine.set_file_playing(next);
        }
        if let Some(mode) = mode_pick {
            self.set_mode(mode);
        }
    }

    fn set_mode(&mut self, mode: MonitorMode) {
        self.matrix_bar.mode = mode;
        self.matrix_bar.polar_stage.sync_mode(mode);
        self.engine.send_command(RtCommand::SetMode(mode));
    }

    pub fn render_ui_frame(&mut self, ctx: &egui::Context, dt_sec: f32) {
        if !self.theme_applied {
            apply_cockpit_theme(ctx);
            self.theme_applied = true;
        }
        if self.textures.is_none() {
            self.textures = Some(DotMatrixTextures::load(ctx));
        }
        if self.app_icon_tex.is_none() {
            self.app_icon_tex = load_toolbar_icon_texture(ctx);
        }

        self.handle_dropped_files(ctx);
        self.handle_shortcuts(ctx);
        if let Some(path) = self.top_bar.poll_file_dialog() {
            self.open_audio_path(&path);
        }
        if self.autoeq_win.poll_events() {
            self.apply_autoeq_to_engine();
        }

        self.engine.pump_and_snapshot_into(&mut self.last_snapshot);
        self.matrix_bar.advance(dt_sec, &self.last_snapshot);

        let Some(textures) = self.textures.as_ref() else {
            return;
        };

        let top_actions = egui::TopBottomPanel::top("ear_top_bar")
            .frame(
                egui::Frame::none()
                    .fill(SURFACE_1)
                    .stroke(egui::Stroke::new(1.0_f32, EDGE_LINE))
                    .inner_margin(egui::Margin::symmetric(12.0, 8.0)),
            )
            .show(ctx, |ui| {
                render_top_bar(
                    ui,
                    &mut self.engine,
                    &mut self.top_bar,
                    self.app_icon_tex.as_ref(),
                    self.autoeq_win.open,
                    self.settings_win.open,
                    self.matrix_bar.eq_enabled,
                    self.settings.audio_io.passthrough_safety_lock,
                )
            })
            .inner;

        if top_actions.toggle_autoeq {
            self.autoeq_win.open = !self.autoeq_win.open;
        }
        if top_actions.toggle_settings {
            self.settings_win.open = !self.settings_win.open;
        }
        if top_actions.device_switched && !self.capture.is_active() {
            self.settings.audio_io.preferred_input = Some(self.top_bar.selected_input.clone());
            self.settings.audio_io.preferred_output = Some(self.top_bar.selected_output.clone());
            let _ = save_settings(&self.settings);
        }

        let matrix_filters_changed = egui::TopBottomPanel::bottom("ear_matrix_bar")
            .frame(
                egui::Frame::none()
                    .fill(SURFACE_1)
                    .stroke(egui::Stroke::new(1.0_f32, EDGE_LINE))
                    .inner_margin(egui::Margin::symmetric(12.0, 9.0)),
            )
            .show(ctx, |ui| {
                let top_rect = ui.max_rect();
                paint_specular_top(ui.painter(), top_rect, 0.0);
                let changed = render_matrix_bar(
                    ui,
                    &mut self.engine,
                    &mut self.matrix_bar,
                    &self.last_snapshot,
                    textures,
                );
                if let Some(err) = self.matrix_bar.eq_error.take() {
                    self.top_bar.error_banner = Some(err);
                }
                changed
            })
            .inner;

        if self.matrix_bar.open_autoeq_requested {
            self.matrix_bar.open_autoeq_requested = false;
            self.autoeq_win.open = true;
        }
        if matrix_filters_changed {
            sync_settings_from_matrix(&mut self.settings, &self.matrix_bar);
            if !self.capture.is_active() {
                let _ = save_settings(&self.settings);
            }
        }

        egui::SidePanel::right("ear_level_meter_panel")
            .resizable(false)
            .exact_width(136.0)
            .frame(
                egui::Frame::none()
                    .fill(SURFACE_1)
                    .stroke(egui::Stroke::new(1.0_f32, EDGE_LINE))
                    .inner_margin(egui::Margin::symmetric(9.0, 8.0)),
            )
            .show(ctx, |ui| {
                let prev_mode = self.settings.levels.channel_mode;
                if render_level_meter(
                    ui,
                    &self.last_snapshot,
                    &mut self.settings.levels.channel_mode,
                    textures,
                ) {
                    self.engine.clear_clips();
                }
                if self.settings.levels.channel_mode != prev_mode && !self.capture.is_active() {
                    let _ = save_settings(&self.settings);
                }
            });

        let mut spectrum_ui_changed = false;
        let mut goniometer_ui_changed = false;
        egui::CentralPanel::default()
            .frame(
                egui::Frame::none()
                    .fill(SURFACE_0)
                    .inner_margin(egui::Margin::same(10.0)),
            )
            .show(ctx, |ui| {
                let avail_w = ui.available_width().max(240.0);
                let avail_h = ui.available_height().max(220.0);
                let gap = 10.0_f32;
                let inner_w = (avail_w - gap).max(200.0);
                let left_w = (inner_w * 0.62).clamp(120.0, (inner_w - 120.0).max(120.0));
                let right_w = (inner_w - left_w).max(80.0);
                ui.horizontal_top(|ui| {
                    ui.spacing_mut().item_spacing.x = gap;
                    ui.allocate_ui_with_layout(
                        egui::Vec2::new(left_w, avail_h),
                        egui::Layout::top_down(egui::Align::LEFT),
                        |ui| {
                            ui.spacing_mut().item_spacing.y = 8.0;
                            let spec_h = (avail_h * 0.59).max(176.0);
                            ui.allocate_ui_with_layout(
                                egui::Vec2::new(left_w, spec_h),
                                egui::Layout::top_down(egui::Align::LEFT),
                                |ui| {
                                    module_frame().show(ui, |ui| {
                                        ui.set_min_size(egui::Vec2::new(
                                            (left_w - 22.0).max(120.0),
                                            (spec_h - 18.0).max(120.0),
                                        ));
                                        if render_spectrum_view(
                                            ui,
                                            &mut self.engine,
                                            &self.last_snapshot,
                                            textures,
                                            &mut self.scratch,
                                        ) {
                                            spectrum_ui_changed = true;
                                        }
                                    });
                                },
                            );
                            let loud_h = (avail_h - spec_h - 8.0).max(128.0);
                            ui.allocate_ui_with_layout(
                                egui::Vec2::new(left_w, loud_h),
                                egui::Layout::top_down(egui::Align::LEFT),
                                |ui| {
                                    module_frame().show(ui, |ui| {
                                        ui.set_min_size(egui::Vec2::new(
                                            (left_w - 22.0).max(120.0),
                                            (loud_h - 18.0).max(100.0),
                                        ));
                                        if render_loudness_view(
                                            ui,
                                            &self.last_snapshot,
                                            self.settings.loudness.target_lufs,
                                            textures,
                                            &mut self.scratch,
                                        ) {
                                            self.engine.reset_loudness();
                                        }
                                    });
                                },
                            );
                        },
                    );

                    ui.allocate_ui_with_layout(
                        egui::Vec2::new(right_w, avail_h),
                        egui::Layout::top_down(egui::Align::LEFT),
                        |ui| {
                            module_frame().show(ui, |ui| {
                                ui.set_min_size(egui::Vec2::new(
                                    (right_w - 22.0).max(160.0),
                                    (avail_h - 18.0).max(200.0),
                                ));
                                if render_goniometer_view(
                                    ui,
                                    &self.last_snapshot,
                                    &mut self.settings.goniometer,
                                    textures,
                                    &mut self.scratch,
                                ) {
                                    goniometer_ui_changed = true;
                                }
                            });
                        },
                    );
                });
            });

        if spectrum_ui_changed {
            self.settings.spectrum.tilt_db_per_oct = self.engine.spectrum_tilt();
            self.settings.spectrum.weighting = self.engine.spectrum_weighting();
            if !self.capture.is_active() {
                let _ = save_settings(&self.settings);
            }
        }
        if goniometer_ui_changed && !self.capture.is_active() {
            let _ = save_settings(&self.settings);
        }

        let settings_flags = render_settings_window(
            ctx,
            &mut self.settings_win,
            &mut self.settings,
            &self.top_bar.cached_inputs,
            &self.top_bar.cached_outputs,
        );
        if settings_flags.settings_changed {
            sync_matrix_from_settings(&mut self.matrix_bar, &self.settings);
            let _ = self.engine.apply_app_settings(&self.settings);
        }
        if settings_flags.rescan_devices {
            self.engine.refresh_devices();
            self.top_bar.sync_from_engine(&self.engine);
        }
        if settings_flags.audio_io_changed {
            let _ = self.engine.switch_devices(
                self.settings.audio_io.preferred_input.clone(),
                self.settings.audio_io.preferred_output.clone(),
            );
            self.top_bar.sync_from_engine(&self.engine);
        }

        if render_autoeq_window(
            ctx,
            &mut self.autoeq_win,
            self.engine.sample_rate_hz(),
            textures,
            &mut self.scratch,
        ) {
            self.apply_autoeq_to_engine();
        }
    }
}

impl eframe::App for EarMonitorApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        let now = Instant::now();
        let dt_sec = now
            .saturating_duration_since(self.last_frame_at)
            .as_secs_f32()
            .clamp(0.001, 0.05);
        self.last_frame_at = now;

        let is_minimized = ctx.input(|i| i.viewport().minimized.unwrap_or(false));
        let repaint_interval = if is_minimized && !self.capture.is_active() {
            Duration::from_millis(250)
        } else {
            FRAME_INTERVAL_60HZ
        };
        ctx.request_repaint_after(repaint_interval);

        self.render_ui_frame(ctx, dt_sec);
        self.capture.step(ctx);
    }
}

fn sync_matrix_from_settings(matrix_bar: &mut MatrixBarState, settings: &AppSettings) {
    matrix_bar.band_edges_hz = settings.filters.band_edges_hz;
    matrix_bar.hpf_enabled = settings.filters.hpf_enabled;
    matrix_bar.hpf_freq_hz = settings.filters.hpf_freq_hz;
    matrix_bar.lpf_enabled = settings.filters.lpf_enabled;
    matrix_bar.lpf_freq_hz = settings.filters.lpf_freq_hz;
    matrix_bar.limiter_enabled = settings.filters.limiter_enabled;
    matrix_bar.limiter_ceiling_db = settings.filters.limiter_ceiling_db;
}

fn sync_settings_from_matrix(settings: &mut AppSettings, matrix_bar: &MatrixBarState) {
    settings.filters.hpf_enabled = matrix_bar.hpf_enabled;
    settings.filters.hpf_freq_hz = matrix_bar.hpf_freq_hz;
    settings.filters.lpf_enabled = matrix_bar.lpf_enabled;
    settings.filters.lpf_freq_hz = matrix_bar.lpf_freq_hz;
    settings.filters.limiter_enabled = matrix_bar.limiter_enabled;
    settings.filters.limiter_ceiling_db = matrix_bar.limiter_ceiling_db;
}

fn sync_matrix_from_autoeq(matrix_bar: &mut MatrixBarState, autoeq: &AutoEqWindowState) {
    matrix_bar.eq_enabled = !autoeq.persisted.bypassed;
    matrix_bar.eq_listen_match = autoeq.persisted.listen_match;
    if let Some(p) = autoeq.persisted.profile.as_ref() {
        matrix_bar.eq_profile_name = p.display_name.clone();
        matrix_bar.eq_preset_text = Some(p.to_equalizer_apo_text());
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_capture_demo_preset(
    preset: &str,
    engine: &mut AudioMonitorEngine,
    settings: &mut AppSettings,
    top_bar: &mut TopBarState,
    matrix_bar: &mut MatrixBarState,
    settings_win: &mut SettingsWindowState,
    autoeq_win: &mut AutoEqWindowState,
) {
    let pink = GeneratorConfig {
        waveform: GeneratorWaveform::PinkNoise,
        level_db: -12.0,
    };
    top_bar.generator_config = pink;
    engine.send_command(RtCommand::SetGeneratorConfig(pink));
    match preset {
        "stage_mono" => {
            let mono = GeneratorConfig {
                waveform: GeneratorWaveform::Sine1kHz,
                level_db: -12.0,
            };
            top_bar.generator_config = mono;
            engine.send_command(RtCommand::SetGeneratorConfig(mono));
            matrix_bar.mode = MonitorMode::Lr;
            matrix_bar.polar_stage.sync_mode(MonitorMode::Lr);
            engine.send_command(RtCommand::SetMode(MonitorMode::Lr));
            settings.goniometer.mode = GoniometerMode::PolarSample;
        }
        "stage_stereo" => {
            matrix_bar.mode = MonitorMode::Lr;
            matrix_bar.polar_stage.sync_mode(MonitorMode::Lr);
            engine.send_command(RtCommand::SetMode(MonitorMode::Lr));
            settings.goniometer.mode = GoniometerMode::PolarSample;
        }
        "stage_antiphase" => {
            let inv = GeneratorConfig {
                waveform: GeneratorWaveform::PhaseInverted1kHz,
                level_db: -12.0,
            };
            top_bar.generator_config = inv;
            engine.send_command(RtCommand::SetGeneratorConfig(inv));
            matrix_bar.mode = MonitorMode::Lr;
            matrix_bar.polar_stage.sync_mode(MonitorMode::Lr);
            engine.send_command(RtCommand::SetMode(MonitorMode::Lr));
            settings.goniometer.mode = GoniometerMode::PolarSample;
        }
        "clicked_state" => {
            matrix_bar.mode = MonitorMode::Mid;
            matrix_bar.polar_stage.sync_mode(MonitorMode::Mid);
            matrix_bar.solo_mask = 0b0000_1100;
            matrix_bar.hpf_enabled = true;
            matrix_bar.hpf_freq_hz = 120.0;
            matrix_bar.lpf_enabled = true;
            matrix_bar.lpf_freq_hz = 14_000.0;
            let _ = matrix_bar.load_eq_preset_text(
                engine,
                builtin_harman_preset_text(),
                Some("Harman-Ref.txt"),
            );
            engine.send_command(RtCommand::SetMode(MonitorMode::Mid));
            engine.send_command(RtCommand::SetBandMasks {
                solo_mask: matrix_bar.solo_mask,
                mute_mask: 0,
            });
            engine.send_command(RtCommand::SetHpf {
                enabled: true,
                freq_hz: 120.0,
            });
            engine.send_command(RtCommand::SetLpf {
                enabled: true,
                freq_hz: 14_000.0,
            });
            settings.goniometer.mode = GoniometerMode::PolarLevel;
        }
        "settings" => {
            settings_win.open = true;
            settings.filters.hpf_enabled = true;
            settings.filters.hpf_freq_hz = 90.0;
        }
        "autoeq" => {
            autoeq_win.open = true;
            autoeq_win.catalog_requested = true;
            autoeq_win.persisted.bypassed = false;
            autoeq_win.entries.insert(
                "Sennheiser HD 650".to_string(),
                vec![crate::autoeq::AutoEqEntryVariant {
                    source: "oratory1990".to_string(),
                    rig: "GRAS 43AG-7".to_string(),
                    form: "over-ear".to_string(),
                }],
            );
            autoeq_win.entries.insert(
                "Sony MDR-7506".to_string(),
                vec![crate::autoeq::AutoEqEntryVariant {
                    source: "oratory1990".to_string(),
                    rig: "GRAS 43AG-7".to_string(),
                    form: "over-ear".to_string(),
                }],
            );
            autoeq_win.targets.push(crate::autoeq::AutoEqTarget {
                label: "Harman over-ear 2018".to_string(),
                compatible: vec![crate::autoeq::AutoEqTargetCompat {
                    source: "oratory1990".to_string(),
                    form: "over-ear".to_string(),
                    rig: None,
                }],
                recommended: Vec::new(),
            });
            autoeq_win.selected_entry = "Sennheiser HD 650".to_string();
            autoeq_win.selected_target = "Harman over-ear 2018".to_string();
            if let Ok(p) = parse_preset_file(builtin_harman_preset_text(), Some("Harman-Ref.txt")) {
                autoeq_win.persisted.profile = Some(p);
                let _ = engine.apply_headphone_eq_state(&autoeq_win.persisted);
                sync_matrix_from_autoeq(matrix_bar, autoeq_win);
            }
            autoeq_win.status_text =
                "AutoEq ready · Sennheiser HD 650 (oratory1990) -> Harman over-ear 2018"
                    .to_string();
        }
        _ => {
            settings.goniometer.mode = GoniometerMode::PolarSample;
        }
    }
}

pub fn launch_gui(initial_file: Option<PathBuf>) -> Result<(), String> {
    let mut viewport = egui::ViewportBuilder::default()
        .with_title("EAR Monitor")
        .with_inner_size([1240.0, 800.0])
        .with_min_inner_size([960.0, 640.0])
        .with_drag_and_drop(true);
    if let Some(icon) = viewport_icon_data() {
        viewport = viewport.with_icon(icon);
    }
    let options = eframe::NativeOptions {
        viewport,
        vsync: true,
        ..Default::default()
    };
    let app = EarMonitorApp::new(initial_file)?;
    eframe::run_native(
        "EAR Monitor",
        options,
        Box::new(move |_cc| Ok(Box::new(app))),
    )
    .map_err(|err| format!("failed to launch native GUI: {err}"))
}
