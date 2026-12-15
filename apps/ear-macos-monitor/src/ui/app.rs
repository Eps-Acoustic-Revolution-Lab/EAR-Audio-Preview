use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use eframe::egui;

use crate::audio_engine::{AudioMonitorEngine, RtCommand};
use crate::metering::{GoniometerMode, MeterChannelMode, TelemetrySnapshot};
use crate::monitor_dsp::{builtin_harman_preset_text, MonitorMode};
use crate::signal_source::{ActiveSourceKind, GeneratorConfig, GeneratorWaveform};
use crate::ui::goniometer_view::render_goniometer_view;
use crate::ui::level_meter::render_level_meter;
use crate::ui::loudness_view::render_loudness_view;
use crate::ui::matrix_bar::{render_matrix_bar, MatrixBarState};
use crate::ui::pixel_canvas::{DotMatrixTextures, UiScratchBuffers};
use crate::ui::pixel_theme::{
    apply_cockpit_theme, module_frame, paint_specular_top, EDGE_LINE, SURFACE_0, SURFACE_1,
};
use crate::ui::preview_capture::PreviewCaptureState;
use crate::ui::spectrum_view::render_spectrum_view;
use crate::ui::top_bar::{render_top_bar, TopBarState};

const MAX_PRESET_BYTES: u64 = 512 * 1024;

pub struct EarMonitorApp {
    engine: AudioMonitorEngine,
    top_bar: TopBarState,
    matrix_bar: MatrixBarState,
    meter_mode: MeterChannelMode,
    goniometer_mode: GoniometerMode,
    last_snapshot: TelemetrySnapshot,
    theme_applied: bool,
    textures: Option<DotMatrixTextures>,
    scratch: UiScratchBuffers,
    last_frame_at: Instant,
    capture: PreviewCaptureState,
}

impl EarMonitorApp {
    pub fn new(initial_file: Option<PathBuf>) -> Result<Self, String> {
        let mut engine = AudioMonitorEngine::new().map_err(|err| err.to_string())?;
        let mut top_bar = TopBarState::from_engine(&engine);
        let mut matrix_bar = MatrixBarState::default();
        let mut goniometer_mode = GoniometerMode::PolarSample;
        let capture = PreviewCaptureState::from_env();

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
                &mut top_bar,
                &mut matrix_bar,
                &mut goniometer_mode,
            );
        }

        let last_snapshot = engine.pump_and_snapshot();
        Ok(Self {
            engine,
            top_bar,
            matrix_bar,
            meter_mode: MeterChannelMode::Lr,
            goniometer_mode,
            last_snapshot,
            theme_applied: false,
            textures: None,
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
                    if let Err(err) =
                        self.matrix_bar
                            .load_eq_preset_text(&mut self.engine, &text, name)
                    {
                        self.top_bar.error_banner = Some(err);
                    } else {
                        self.top_bar.error_banner = None;
                    }
                }
                Err(err) => {
                    self.top_bar.error_banner = Some(format!("EQ preset read failed: {err}"));
                }
            }
            return;
        }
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

    fn handle_shortcuts(&mut self, ctx: &egui::Context) {
        if ctx.wants_keyboard_input() {
            return;
        }
        ctx.input(|i| {
            if i.modifiers.any() {
                return;
            }
            if i.key_pressed(egui::Key::Space)
                && self.top_bar.active_source == ActiveSourceKind::LocalFile
                && self.engine.file_info().is_some()
            {
                let next = !self.engine.is_file_playing();
                self.engine.set_file_playing(next);
            }
            if i.key_pressed(egui::Key::Num1) {
                self.set_mode(MonitorMode::Lr);
            }
            if i.key_pressed(egui::Key::Num2) {
                self.set_mode(MonitorMode::Swap);
            }
            if i.key_pressed(egui::Key::Num3) {
                self.set_mode(MonitorMode::Left);
            }
            if i.key_pressed(egui::Key::Num4) {
                self.set_mode(MonitorMode::Right);
            }
            if i.key_pressed(egui::Key::Num5) {
                self.set_mode(MonitorMode::Mid);
            }
            if i.key_pressed(egui::Key::Num6) {
                self.set_mode(MonitorMode::Side);
            }
        });
    }

    fn set_mode(&mut self, mode: MonitorMode) {
        self.matrix_bar.mode = mode;
        self.matrix_bar.polar_stage.sync_mode(mode);
        self.engine.send_command(RtCommand::SetMode(mode));
    }
}

impl eframe::App for EarMonitorApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        if !self.theme_applied {
            apply_cockpit_theme(ctx);
            self.theme_applied = true;
        }
        if self.textures.is_none() {
            self.textures = Some(DotMatrixTextures::load(ctx));
        }

        let now = Instant::now();
        let dt_sec = now
            .saturating_duration_since(self.last_frame_at)
            .as_secs_f32()
            .clamp(0.001, 0.05);
        self.last_frame_at = now;

        self.handle_dropped_files(ctx);
        self.handle_shortcuts(ctx);
        self.engine.pump_and_snapshot_into(&mut self.last_snapshot);
        self.matrix_bar.advance(dt_sec, &self.last_snapshot);

        let is_minimized = ctx.input(|i| i.viewport().minimized.unwrap_or(false));
        let is_unfocused = ctx.input(|i| !i.viewport().focused.unwrap_or(true));
        let is_paused_file = self.top_bar.active_source == ActiveSourceKind::LocalFile
            && !self.engine.is_file_playing()
            && !self.capture.is_active();
        let repaint_interval = if is_minimized {
            Duration::from_millis(250)
        } else if is_paused_file {
            Duration::from_millis(120)
        } else if is_unfocused && !self.capture.is_active() {
            Duration::from_millis(33)
        } else {
            Duration::from_millis(16)
        };
        ctx.request_repaint_after(repaint_interval);

        let Some(textures) = self.textures.as_ref() else {
            return;
        };

        egui::TopBottomPanel::top("ear_top_bar")
            .frame(
                egui::Frame::none()
                    .fill(SURFACE_1)
                    .stroke(egui::Stroke::new(1.0_f32, EDGE_LINE))
                    .inner_margin(egui::Margin::symmetric(12.0, 8.0)),
            )
            .show(ctx, |ui| {
                render_top_bar(ui, &mut self.engine, &mut self.top_bar);
            });

        egui::TopBottomPanel::bottom("ear_matrix_bar")
            .frame(
                egui::Frame::none()
                    .fill(SURFACE_1)
                    .stroke(egui::Stroke::new(1.0_f32, EDGE_LINE))
                    .inner_margin(egui::Margin::symmetric(12.0, 9.0)),
            )
            .show(ctx, |ui| {
                let top_rect = ui.max_rect();
                paint_specular_top(ui.painter(), top_rect, 0.0);
                render_matrix_bar(
                    ui,
                    &mut self.engine,
                    &mut self.matrix_bar,
                    &self.last_snapshot,
                );
                if let Some(err) = self.matrix_bar.eq_error.take() {
                    self.top_bar.error_banner = Some(err);
                }
            });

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
                if render_level_meter(ui, &self.last_snapshot, &mut self.meter_mode, textures) {
                    self.engine.clear_clips();
                }
            });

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
                let left_w = (inner_w * 0.63).clamp(120.0, (inner_w - 120.0).max(120.0));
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
                                        render_spectrum_view(
                                            ui,
                                            &mut self.engine,
                                            &self.last_snapshot,
                                            textures,
                                            &mut self.scratch,
                                        );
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
                                render_goniometer_view(
                                    ui,
                                    &self.last_snapshot,
                                    &mut self.goniometer_mode,
                                    textures,
                                );
                            });
                        },
                    );
                });
            });

        self.capture.step(ctx);
    }
}

fn apply_capture_demo_preset(
    preset: &str,
    engine: &mut AudioMonitorEngine,
    top_bar: &mut TopBarState,
    matrix_bar: &mut MatrixBarState,
    goniometer_mode: &mut GoniometerMode,
) {
    let pink = GeneratorConfig {
        waveform: GeneratorWaveform::PinkNoise,
        level_db: -12.0,
    };
    top_bar.generator_config = pink;
    engine.send_command(RtCommand::SetGeneratorConfig(pink));
    match preset {
        "mid_band" => {
            matrix_bar.mode = MonitorMode::Mid;
            matrix_bar.polar_stage.sync_mode(MonitorMode::Mid);
            matrix_bar.solo_mask = 0b0000_1100;
            matrix_bar.hpf_enabled = true;
            matrix_bar.hpf_freq_hz = 120.0;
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
            *goniometer_mode = GoniometerMode::Lissajous;
        }
        "swap_side" => {
            matrix_bar.mode = MonitorMode::Swap;
            matrix_bar.polar_stage.sync_mode(MonitorMode::Swap);
            matrix_bar.mute_mask = 0b0000_0001;
            engine.send_command(RtCommand::SetMode(MonitorMode::Swap));
            engine.send_command(RtCommand::SetBandMasks {
                solo_mask: 0,
                mute_mask: matrix_bar.mute_mask,
            });
        }
        _ => {}
    }
}

pub fn launch_gui(initial_file: Option<PathBuf>) -> Result<(), String> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("EAR Monitor")
            .with_inner_size([1200.0, 780.0])
            .with_min_inner_size([940.0, 620.0])
            .with_drag_and_drop(true),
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
