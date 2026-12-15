use ear_dsp::weighting::WeightingKind;
use egui::{Align, Align2, FontId, Layout, Painter, Pos2, Rect, RichText, Sense, Stroke, Ui, Vec2};

use crate::audio_engine::AudioMonitorEngine;
use crate::metering::{TelemetrySnapshot, SPECTRUM_BANDS};
use crate::ui::pixel_canvas::{
    paint_dashed_segment, paint_label_plate, paint_polyline_mesh, DotMatrixTextures,
    UiScratchBuffers,
};
use crate::ui::pixel_theme::{
    paint_hardware_well, segmented_pill, segmented_track_frame, with_alpha, FONT_BODY, FONT_MICRO,
    GRID_LINE, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, PHOSPHOR_MID, RADIUS_MD, TEXT_FAINT,
    TEXT_SECONDARY,
};

const SPEC_MIN_DB: f32 = -96.0;
const SPEC_MAX_DB: f32 = 6.0;
const SPEC_MIN_HZ: f32 = 20.0;
const SPEC_MAX_HZ: f32 = 20_000.0;
const INV_LOG_FREQ_SPAN: f32 = 1.0 / (std::f32::consts::LN_10 * 3.0);
const FREQ_GRID: [f32; 9] = [
    30.0, 60.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 10000.0,
];
const DB_GRID: [f32; 6] = [0.0, -12.0, -24.0, -48.0, -72.0, -90.0];
const TILT_PRESETS: [f32; 5] = [0.0, 1.5, 3.0, 4.5, 6.0];

pub fn render_spectrum_view(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) -> bool {
    let mut changed = false;
    ui.horizontal(|ui| {
        ui.label(
            RichText::new("Spectrum")
                .size(FONT_BODY)
                .color(TEXT_SECONDARY),
        );

        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            segmented_track_frame().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 1.0;
                    let cur_weight = engine.spectrum_weighting();
                    if segmented_pill(ui, "C", cur_weight == WeightingKind::C).clicked() {
                        engine.set_spectrum_weighting(WeightingKind::C);
                        changed = true;
                    }
                    if segmented_pill(ui, "A", cur_weight == WeightingKind::A).clicked() {
                        engine.set_spectrum_weighting(WeightingKind::A);
                        changed = true;
                    }
                    if segmented_pill(ui, "Z", cur_weight == WeightingKind::Z).clicked() {
                        engine.set_spectrum_weighting(WeightingKind::Z);
                        changed = true;
                    }
                });
            });
            ui.label(RichText::new("Wt").size(FONT_MICRO).color(TEXT_FAINT));

            ui.add_space(6.0);
            segmented_track_frame().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 1.0;
                    let cur_tilt = engine.spectrum_tilt();
                    for tilt in TILT_PRESETS.iter().rev() {
                        let active = (cur_tilt - *tilt).abs() < 0.05;
                        let lbl = if (*tilt - tilt.round()).abs() < 0.01 {
                            format!("{tilt:.0}")
                        } else {
                            format!("{tilt:.1}")
                        };
                        if segmented_pill(ui, &lbl, active).clicked() {
                            engine.set_spectrum_tilt(*tilt);
                            changed = true;
                        }
                    }
                });
            });
            ui.label(
                RichText::new("Tilt dB/oct")
                    .size(FONT_MICRO)
                    .color(TEXT_FAINT),
            );
        });
    });

    ui.add_space(5.0);
    let avail = ui.available_size();
    let desired = Vec2::new(avail.x.max(220.0), avail.y.max(140.0));
    let (rect, response) = ui.allocate_exact_size(desired, Sense::hover());
    let painter = ui.painter();
    paint_hardware_well(painter, rect, RADIUS_MD);
    let well_clipped = painter.with_clip_rect(rect.shrink(1.5));

    let plot = Rect::from_min_max(
        Pos2::new(rect.left() + 34.0, rect.top() + 10.0),
        Pos2::new(rect.right() - 10.0, rect.bottom() - 20.0),
    );
    if plot.width() < 24.0 || plot.height() < 24.0 {
        return changed;
    }

    textures.paint_backdrop(&well_clipped, plot);
    paint_grid(&well_clipped, plot);
    let plot_clipped = painter.with_clip_rect(plot);
    paint_spectrum_curves(&plot_clipped, plot, snapshot, textures, scratch);

    if let Some(pos) = response.hover_pos() {
        if plot.contains(pos) {
            paint_hover_crosshair(&plot_clipped, plot, pos);
        }
    }
    changed
}

fn paint_grid(painter: &Painter, plot: Rect) {
    let grid_stroke = Stroke::new(1.0_f32, GRID_LINE);
    for hz in FREQ_GRID {
        let x = freq_to_x(hz, plot).round();
        paint_dashed_segment(
            painter,
            Pos2::new(x, plot.top()),
            Pos2::new(x, plot.bottom()),
            2.0,
            4.0,
            grid_stroke,
        );
        let label = if hz >= 1000.0 {
            format!("{}k", (hz / 1000.0) as u32)
        } else {
            format!("{hz:.0}")
        };
        painter.text(
            Pos2::new(x, plot.bottom() + 9.0),
            Align2::CENTER_CENTER,
            label,
            FontId::monospace(9.5),
            TEXT_FAINT,
        );
    }

    for db in DB_GRID {
        let y = db_to_y(db, plot).round();
        paint_dashed_segment(
            painter,
            Pos2::new(plot.left(), y),
            Pos2::new(plot.right(), y),
            2.0,
            4.0,
            grid_stroke,
        );
        painter.text(
            Pos2::new(plot.left() - 5.0, y),
            Align2::RIGHT_CENTER,
            format!("{db:.0}"),
            FontId::monospace(9.5),
            TEXT_FAINT,
        );
    }
}

fn paint_spectrum_curves(
    painter: &Painter,
    plot: Rect,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) {
    scratch.spectrum_main.clear();
    scratch.spectrum_peak.clear();
    for idx in 0..SPECTRUM_BANDS {
        let x = freq_to_x(snapshot.spectrum_freqs_hz[idx], plot);
        let y = db_to_y(snapshot.spectrum_db[idx], plot);
        let yp = db_to_y(snapshot.spectrum_peak_display_db[idx], plot);
        scratch.spectrum_main.push(Pos2::new(x, y));
        scratch.spectrum_peak.push(Pos2::new(x, yp));
    }

    let main_pts = std::mem::take(&mut scratch.spectrum_main);
    let peak_pts = std::mem::take(&mut scratch.spectrum_peak);

    scratch.paint_area_mesh(
        painter,
        &main_pts,
        plot.bottom(),
        with_alpha(PHOSPHOR_ACCENT, 58),
        with_alpha(PHOSPHOR_ACCENT, 8),
    );
    scratch.paint_hatched_area_mesh(
        painter,
        &main_pts,
        plot,
        textures.hatch_texture_id(),
        with_alpha(PHOSPHOR_ACCENT, 62),
    );

    paint_polyline_mesh(painter, &peak_pts, 1.05_f32, with_alpha(PHOSPHOR_MID, 175));
    paint_polyline_mesh(
        painter,
        &main_pts,
        1.6_f32,
        with_alpha(PHOSPHOR_BRIGHT, 240),
    );

    scratch.spectrum_main = main_pts;
    scratch.spectrum_peak = peak_pts;
}

fn paint_hover_crosshair(painter: &Painter, plot: Rect, pos: Pos2) {
    let hair = Stroke::new(1.0_f32, with_alpha(PHOSPHOR_ACCENT, 92));
    paint_dashed_segment(
        painter,
        Pos2::new(pos.x, plot.top()),
        Pos2::new(pos.x, plot.bottom()),
        3.0,
        3.0,
        hair,
    );
    paint_dashed_segment(
        painter,
        Pos2::new(plot.left(), pos.y),
        Pos2::new(plot.right(), pos.y),
        3.0,
        3.0,
        hair,
    );
    let t_x = ((pos.x - plot.left()) / plot.width()).clamp(0.0, 1.0);
    let freq_hz = SPEC_MIN_HZ * (SPEC_MAX_HZ / SPEC_MIN_HZ).powf(t_x);
    let t_y = 1.0 - ((pos.y - plot.top()) / plot.height()).clamp(0.0, 1.0);
    let db = SPEC_MIN_DB + t_y * (SPEC_MAX_DB - SPEC_MIN_DB);
    let text = if freq_hz >= 1000.0 {
        format!("{:.2} kHz  {db:+.1} dB", freq_hz / 1000.0)
    } else {
        format!("{freq_hz:.0} Hz  {db:+.1} dB")
    };
    paint_label_plate(
        painter,
        Pos2::new(plot.right() - 8.0, plot.top() + 8.0),
        Align2::RIGHT_TOP,
        &text,
        FONT_MICRO,
        PHOSPHOR_BRIGHT,
    );
}

fn freq_to_x(hz: f32, plot: Rect) -> f32 {
    let clamped = hz.clamp(SPEC_MIN_HZ, SPEC_MAX_HZ);
    let t = (clamped / SPEC_MIN_HZ).ln() * INV_LOG_FREQ_SPAN;
    plot.left() + t * plot.width()
}

fn db_to_y(db: f32, plot: Rect) -> f32 {
    let norm = ((db.clamp(SPEC_MIN_DB, SPEC_MAX_DB) - SPEC_MIN_DB) / (SPEC_MAX_DB - SPEC_MIN_DB))
        .clamp(0.0, 1.0);
    plot.bottom() - norm * plot.height()
}
