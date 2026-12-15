use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use eframe::egui;

use crate::audio_engine::{AudioMonitorEngine, RtCommand};
use crate::metering::{GoniometerMode, MeterChannelMode, TelemetrySnapshot};
use crate::monitor_dsp::MonitorMode;
use crate::signal_source::ActiveSourceKind;
use crate::ui::goniometer_view::render_goniometer_view;
use crate::ui::level_meter::render_level_meter;
use crate::ui::loudness_view::render_loudness_view;
use crate::ui::matrix_bar::{render_matrix_bar, MatrixBarState};
use crate::ui::spectrum_view::render_spectrum_view;
use crate::ui::theme::{apply_cockpit_theme, BG_DEEP, BG_PANEL, BORDER_SUBTLE};
use crate::ui::top_bar::{render_top_bar, TopBarState};

pub struct EarMonitorApp {
    engine: AudioMonitorEngine,
    top_bar: TopBarState,
    matrix_bar: MatrixBarState,
    meter_mode: MeterChannelMode,
    goniometer_mode: GoniometerMode,
    last_snapshot: TelemetrySnapshot,
    theme_applied: bool,
}

impl EarMonitorApp {
    pub fn new(initial_file: Option<PathBuf>) -> Result<Self, String> {
        let mut engine = AudioMonitorEngine::new().map_err(|err| err.to_string())?;
        let mut top_bar = TopBarState::from_engine(&engine);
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
        }
        let last_snapshot = engine.pump_and_snapshot();
        Ok(Self {
            engine,
            top_bar,
            matrix_bar: MatrixBarState::default(),
            meter_mode: MeterChannelMode::Lr,
            goniometer_mode: GoniometerMode::PolarSample,
            last_snapshot,
            theme_applied: false,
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
            if i.key_pressed(egui::Key::Space)
                && self.top_bar.active_source == ActiveSourceKind::LocalFile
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
        self.engine.send_command(RtCommand::SetMode(mode));
    }
}

impl eframe::App for EarMonitorApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        if !self.theme_applied {
            apply_cockpit_theme(ctx);
            self.theme_applied = true;
        }

        self.handle_dropped_files(ctx);
        self.handle_shortcuts(ctx);
        self.last_snapshot = self.engine.pump_and_snapshot();
        ctx.request_repaint_after(Duration::from_millis(16));

        egui::TopBottomPanel::top("ear_top_bar")
            .frame(
                egui::Frame::none()
                    .fill(BG_PANEL)
                    .stroke(egui::Stroke::new(1.0_f32, BORDER_SUBTLE))
                    .inner_margin(egui::Margin::symmetric(10.0, 8.0)),
            )
            .show(ctx, |ui| {
                render_top_bar(ui, &mut self.engine, &mut self.top_bar);
            });

        egui::TopBottomPanel::bottom("ear_matrix_bar")
            .frame(
                egui::Frame::none()
                    .fill(BG_PANEL)
                    .stroke(egui::Stroke::new(1.0_f32, BORDER_SUBTLE))
                    .inner_margin(egui::Margin::symmetric(10.0, 8.0)),
            )
            .show(ctx, |ui| {
                render_matrix_bar(
                    ui,
                    &mut self.engine,
                    &mut self.matrix_bar,
                    self.last_snapshot.limiter_gr_db,
                );
            });

        egui::SidePanel::right("ear_level_meter_panel")
            .resizable(false)
            .exact_width(126.0)
            .frame(
                egui::Frame::none()
                    .fill(BG_PANEL)
                    .stroke(egui::Stroke::new(1.0_f32, BORDER_SUBTLE))
                    .inner_margin(egui::Margin::symmetric(8.0, 8.0)),
            )
            .show(ctx, |ui| {
                if render_level_meter(ui, &self.last_snapshot, &mut self.meter_mode) {
                    self.engine.clear_clips();
                }
            });

        egui::CentralPanel::default()
            .frame(
                egui::Frame::none()
                    .fill(BG_DEEP)
                    .inner_margin(egui::Margin::same(10.0)),
            )
            .show(ctx, |ui| {
                let avail_w = ui.available_width();
                let avail_h = ui.available_height();
                let left_w = (avail_w * 0.64).max(320.0);
                let right_w = (avail_w - left_w - 10.0).max(200.0);
                ui.horizontal(|ui| {
                    ui.allocate_ui(egui::Vec2::new(left_w, avail_h), |ui| {
                        ui.vertical(|ui| {
                            let spec_h = (avail_h * 0.58).max(180.0);
                            ui.allocate_ui(egui::Vec2::new(left_w, spec_h), |ui| {
                                render_spectrum_view(ui, &mut self.engine, &self.last_snapshot);
                            });
                            ui.add_space(8.0);
                            let loud_h = (avail_h - spec_h - 8.0).max(140.0);
                            ui.allocate_ui(egui::Vec2::new(left_w, loud_h), |ui| {
                                if render_loudness_view(ui, &self.last_snapshot) {
                                    self.engine.reset_loudness();
                                }
                            });
                        });
                    });
                    ui.add_space(10.0);
                    ui.allocate_ui(egui::Vec2::new(right_w, avail_h), |ui| {
                        render_goniometer_view(ui, &self.last_snapshot, &mut self.goniometer_mode);
                    });
                });
            });
    }
}

pub fn launch_gui(initial_file: Option<PathBuf>) -> Result<(), String> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("EAR Monitor — Native macOS Audio Cockpit")
            .with_inner_size([1180.0, 740.0])
            .with_min_inner_size([880.0, 560.0])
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
