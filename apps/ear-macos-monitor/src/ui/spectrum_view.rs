use ear_dsp::weighting::WeightingKind;
use egui::{
    Align2, Color32, FontId, Pos2, Rect, RichText, Rounding, Sense, Shape, Stroke, Ui, Vec2,
};

use crate::audio_engine::AudioMonitorEngine;
use crate::metering::{TelemetrySnapshot, SPECTRUM_BANDS};
use crate::ui::theme::{
    toggle_pill, ACCENT_CYAN, ACCENT_CYAN_DIM, BG_WELL, BORDER_SUBTLE, GRID_LINE, SIGNAL_AMBER,
    SIGNAL_PURPLE, TEXT_MUTED, TEXT_PRIMARY, TEXT_SECONDARY,
};

const SPEC_MIN_DB: f32 = -96.0;
const SPEC_MAX_DB: f32 = 6.0;
const SPEC_MIN_HZ: f32 = 20.0;
const SPEC_MAX_HZ: f32 = 20_000.0;
const FREQ_GRID: [f32; 9] = [
    30.0, 60.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 10000.0,
];
const DB_GRID: [f32; 6] = [0.0, -12.0, -24.0, -48.0, -72.0, -90.0];
const TILT_PRESETS: [f32; 5] = [0.0, 1.5, 3.0, 4.5, 6.0];

pub fn render_spectrum_view(
    ui: &mut Ui,
    engine: &mut AudioMonitorEngine,
    snapshot: &TelemetrySnapshot,
) {
    ui.horizontal_wrapped(|ui| {
        ui.label(
            RichText::new("LOG SPECTRAL ANALYZER")
                .monospace()
                .strong()
                .size(11.0)
                .color(TEXT_SECONDARY),
        );
        ui.separator();
        ui.label(
            RichText::new("TILT")
                .size(10.0)
                .monospace()
                .color(TEXT_MUTED),
        );
        let cur_tilt = engine.spectrum_tilt();
        for tilt in TILT_PRESETS {
            let active = (cur_tilt - tilt).abs() < 0.05;
            if toggle_pill(ui, &format!("{tilt:.1}"), active, ACCENT_CYAN).clicked() {
                engine.set_spectrum_tilt(tilt);
            }
        }
        ui.separator();
        let cur_weight = engine.spectrum_weighting();
        if toggle_pill(ui, "Z-WT", cur_weight == WeightingKind::Z, SIGNAL_PURPLE).clicked() {
            engine.set_spectrum_weighting(WeightingKind::Z);
        }
        if toggle_pill(ui, "A-WT", cur_weight == WeightingKind::A, SIGNAL_PURPLE).clicked() {
            engine.set_spectrum_weighting(WeightingKind::A);
        }
    });

    ui.add_space(4.0);
    let avail = ui.available_size();
    let desired = Vec2::new(avail.x.max(220.0), avail.y.max(150.0));
    let (rect, response) = ui.allocate_exact_size(desired, Sense::hover());
    let painter = ui.painter_at(rect);
    painter.rect(
        rect,
        Rounding::same(4.0),
        BG_WELL,
        Stroke::new(1.0_f32, BORDER_SUBTLE),
    );

    let plot = Rect::from_min_max(
        Pos2::new(rect.left() + 34.0, rect.top() + 10.0),
        Pos2::new(rect.right() - 10.0, rect.bottom() - 20.0),
    );
    if plot.width() < 20.0 || plot.height() < 20.0 {
        return;
    }

    paint_grid(&painter, plot);
    paint_spectrum_curves(&painter, plot, snapshot);

    if let Some(pos) = response.hover_pos() {
        if plot.contains(pos) {
            paint_hover_crosshair(&painter, plot, pos);
        }
    }
}

fn paint_grid(painter: &egui::Painter, plot: Rect) {
    for hz in FREQ_GRID {
        let x = freq_to_x(hz, plot);
        painter.line_segment(
            [Pos2::new(x, plot.top()), Pos2::new(x, plot.bottom())],
            Stroke::new(1.0_f32, GRID_LINE),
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
            TEXT_MUTED,
        );
    }

    for db in DB_GRID {
        let y = db_to_y(db, plot);
        painter.line_segment(
            [Pos2::new(plot.left(), y), Pos2::new(plot.right(), y)],
            Stroke::new(1.0_f32, GRID_LINE),
        );
        painter.text(
            Pos2::new(plot.left() - 4.0, y),
            Align2::RIGHT_CENTER,
            format!("{db:.0}"),
            FontId::monospace(9.5),
            TEXT_MUTED,
        );
    }
}

fn paint_spectrum_curves(painter: &egui::Painter, plot: Rect, snapshot: &TelemetrySnapshot) {
    let mut main_pts = Vec::with_capacity(SPECTRUM_BANDS);
    let mut peak_pts = Vec::with_capacity(SPECTRUM_BANDS);
    for idx in 0..SPECTRUM_BANDS {
        let x = freq_to_x(snapshot.spectrum_freqs_hz[idx], plot);
        let y = db_to_y(snapshot.spectrum_db[idx], plot);
        let yp = db_to_y(snapshot.spectrum_peak_db[idx], plot);
        main_pts.push(Pos2::new(x, y));
        peak_pts.push(Pos2::new(x, yp));
    }

    for seg in main_pts.windows(2) {
        let p0 = seg[0];
        let p1 = seg[1];
        let poly = vec![
            p0,
            p1,
            Pos2::new(p1.x, plot.bottom()),
            Pos2::new(p0.x, plot.bottom()),
        ];
        painter.add(Shape::convex_polygon(poly, ACCENT_CYAN_DIM, Stroke::NONE));
    }

    painter.add(Shape::line(peak_pts, Stroke::new(1.0_f32, SIGNAL_AMBER)));
    painter.add(Shape::line(main_pts, Stroke::new(1.8_f32, ACCENT_CYAN)));
}

fn paint_hover_crosshair(painter: &egui::Painter, plot: Rect, pos: Pos2) {
    let hair = Stroke::new(1.0_f32, Color32::from_rgba_unmultiplied(152, 169, 194, 90));
    painter.line_segment(
        [
            Pos2::new(pos.x, plot.top()),
            Pos2::new(pos.x, plot.bottom()),
        ],
        hair,
    );
    painter.line_segment(
        [
            Pos2::new(plot.left(), pos.y),
            Pos2::new(plot.right(), pos.y),
        ],
        hair,
    );
    let t_x = ((pos.x - plot.left()) / plot.width()).clamp(0.0, 1.0);
    let freq_hz = SPEC_MIN_HZ * (SPEC_MAX_HZ / SPEC_MIN_HZ).powf(t_x);
    let t_y = 1.0 - ((pos.y - plot.top()) / plot.height()).clamp(0.0, 1.0);
    let db = SPEC_MIN_DB + t_y * (SPEC_MAX_DB - SPEC_MIN_DB);
    let text = if freq_hz >= 1000.0 {
        format!("{:.2} kHz | {db:+.1} dB", freq_hz / 1000.0)
    } else {
        format!("{freq_hz:.0} Hz | {db:+.1} dB")
    };
    painter.text(
        Pos2::new(plot.right() - 6.0, plot.top() + 8.0),
        Align2::RIGHT_TOP,
        text,
        FontId::monospace(10.5),
        TEXT_PRIMARY,
    );
}

fn freq_to_x(hz: f32, plot: Rect) -> f32 {
    let clamped = hz.clamp(SPEC_MIN_HZ, SPEC_MAX_HZ);
    let t = (clamped / SPEC_MIN_HZ).ln() / (SPEC_MAX_HZ / SPEC_MIN_HZ).ln();
    plot.left() + t * plot.width()
}

fn db_to_y(db: f32, plot: Rect) -> f32 {
    let norm = ((db.clamp(SPEC_MIN_DB, SPEC_MAX_DB) - SPEC_MIN_DB) / (SPEC_MAX_DB - SPEC_MIN_DB))
        .clamp(0.0, 1.0);
    plot.bottom() - norm * plot.height()
}
