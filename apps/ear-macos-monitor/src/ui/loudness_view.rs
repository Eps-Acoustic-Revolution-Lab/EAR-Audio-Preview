use egui::{
    Align2, Color32, FontId, Pos2, Rect, RichText, Rounding, Sense, Shape, Stroke, Ui, Vec2,
};

use crate::metering::TelemetrySnapshot;
use crate::ui::theme::{
    toggle_pill, ACCENT_CYAN, BG_CARD, BG_WELL, BORDER_SUBTLE, GRID_LINE, SIGNAL_AMBER,
    SIGNAL_GREEN, SIGNAL_PURPLE, SIGNAL_RED, TEXT_MUTED, TEXT_PRIMARY, TEXT_SECONDARY,
};

const LUFS_MIN: f32 = -54.0;
const LUFS_MAX: f32 = -3.0;

pub fn render_loudness_view(ui: &mut Ui, snapshot: &TelemetrySnapshot) -> bool {
    let mut reset_clicked = false;
    ui.horizontal(|ui| {
        ui.label(
            RichText::new("LIVE EBU R128 LOUDNESS")
                .monospace()
                .strong()
                .size(11.0)
                .color(TEXT_SECONDARY),
        );
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if toggle_pill(ui, "RESET R128", false, SIGNAL_AMBER).clicked() {
                reset_clicked = true;
            }
        });
    });

    ui.add_space(4.0);
    let l = &snapshot.loudness;
    ui.horizontal_wrapped(|ui| {
        metric_card(ui, "LUFS-M", &format_lufs(l.momentary_lufs), ACCENT_CYAN);
        metric_card(ui, "LUFS-S", &format_lufs(l.short_term_lufs), SIGNAL_GREEN);
        metric_card(ui, "LUFS-I", &format_lufs(l.integrated_lufs), TEXT_PRIMARY);
        metric_card(ui, "LRA", &format!("{:.1} LU", l.lra_lu), SIGNAL_PURPLE);
        let tp_color = if l.true_peak_max_dbtp >= -1.0 {
            SIGNAL_RED
        } else if l.true_peak_max_dbtp >= -3.0 {
            SIGNAL_AMBER
        } else {
            SIGNAL_GREEN
        };
        metric_card(ui, "TRUE PEAK", &format_tp(l.true_peak_max_dbtp), tp_color);
        metric_card(ui, "PLR", &format!("{:.1} LU", l.plr_lu), TEXT_SECONDARY);
    });

    ui.add_space(5.0);
    let avail = ui.available_size();
    let desired = Vec2::new(avail.x.max(200.0), avail.y.max(92.0));
    let (rect, _) = ui.allocate_exact_size(desired, Sense::hover());
    paint_loudness_history(&ui.painter_at(rect), rect, snapshot);

    reset_clicked
}

fn metric_card(ui: &mut Ui, title: &str, value: &str, accent: Color32) {
    egui::Frame::none()
        .fill(BG_CARD)
        .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE))
        .rounding(Rounding::same(3.0))
        .inner_margin(egui::Margin::symmetric(8.0, 5.0))
        .show(ui, |ui| {
            ui.vertical(|ui| {
                ui.label(RichText::new(title).monospace().size(9.5).color(TEXT_MUTED));
                ui.label(
                    RichText::new(value)
                        .monospace()
                        .strong()
                        .size(13.5)
                        .color(accent),
                );
            });
        });
}

fn paint_loudness_history(painter: &egui::Painter, rect: Rect, snapshot: &TelemetrySnapshot) {
    painter.rect(
        rect,
        Rounding::same(4.0),
        BG_WELL,
        Stroke::new(1.0_f32, BORDER_SUBTLE),
    );
    let plot = Rect::from_min_max(
        Pos2::new(rect.left() + 34.0, rect.top() + 8.0),
        Pos2::new(rect.right() - 8.0, rect.bottom() - 8.0),
    );
    if plot.width() < 20.0 || plot.height() < 20.0 {
        return;
    }

    let targets = [
        (-14.0_f32, "-14", SIGNAL_AMBER),
        (-23.0_f32, "-23", SIGNAL_GREEN),
        (-36.0_f32, "-36", GRID_LINE),
    ];
    for (db, label, color) in targets {
        let y = lufs_to_y(db, plot);
        let stroke_color = if db > -30.0 {
            Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 90)
        } else {
            GRID_LINE
        };
        painter.line_segment(
            [Pos2::new(plot.left(), y), Pos2::new(plot.right(), y)],
            Stroke::new(1.0_f32, stroke_color),
        );
        painter.text(
            Pos2::new(plot.left() - 4.0, y),
            Align2::RIGHT_CENTER,
            label,
            FontId::monospace(9.0),
            TEXT_MUTED,
        );
    }

    paint_trace(
        painter,
        plot,
        &snapshot.loudness_history_m,
        ACCENT_CYAN,
        1.3,
    );
    paint_trace(
        painter,
        plot,
        &snapshot.loudness_history_s,
        SIGNAL_GREEN,
        2.0,
    );
}

fn paint_trace(painter: &egui::Painter, plot: Rect, history: &[f32], color: Color32, width: f32) {
    if history.len() < 2 {
        return;
    }
    let denom = (history.len() - 1) as f32;
    let pts: Vec<Pos2> = history
        .iter()
        .enumerate()
        .map(|(i, &val)| {
            let x = plot.left() + ((i as f32) / denom) * plot.width();
            let y = lufs_to_y(val, plot);
            Pos2::new(x, y)
        })
        .collect();
    painter.add(Shape::line(pts, Stroke::new(width, color)));
}

fn lufs_to_y(val: f32, plot: Rect) -> f32 {
    let norm = ((val.clamp(LUFS_MIN, LUFS_MAX) - LUFS_MIN) / (LUFS_MAX - LUFS_MIN)).clamp(0.0, 1.0);
    plot.bottom() - norm * plot.height()
}

fn format_lufs(val: f32) -> String {
    if val <= -69.5 {
        "-inf".to_string()
    } else {
        format!("{val:.1}")
    }
}

fn format_tp(val: f32) -> String {
    if val <= -90.0 {
        "-inf dBTP".to_string()
    } else {
        format!("{val:+.1} dBTP")
    }
}
