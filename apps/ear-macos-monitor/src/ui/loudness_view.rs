use egui::{
    Align, Align2, Color32, FontId, Layout, Painter, Pos2, Rect, RichText, Rounding, Sense, Shape,
    Stroke, Ui, Vec2,
};

use crate::metering::TelemetrySnapshot;
use crate::ui::pixel_canvas::{
    paint_dashed_segment, paint_label_plate, DotMatrixTextures, UiScratchBuffers,
};
use crate::ui::pixel_icons::{icon_label_pill, PixelIcon};
use crate::ui::pixel_theme::{
    paint_hardware_well, with_alpha, EDGE_LINE, FONT_BODY, FONT_MICRO, GRID_LINE, PHOSPHOR_ACCENT,
    PHOSPHOR_BRIGHT, RADIUS_MD, RADIUS_SM, SIGNAL_AMBER, SIGNAL_OK, SIGNAL_RED, SIGNAL_TEAL,
    SURFACE_0, TEXT_FAINT, TEXT_PRIMARY, TEXT_SECONDARY,
};

const LUFS_MIN: f32 = -54.0;
const LUFS_MAX: f32 = -3.0;

pub fn render_loudness_view(
    ui: &mut Ui,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) -> bool {
    let mut reset_clicked = false;
    let l = &snapshot.loudness;

    ui.horizontal(|ui| {
        ui.label(
            RichText::new("Loudness")
                .size(FONT_BODY)
                .color(TEXT_SECONDARY),
        );
        ui.add_space(6.0);

        let tp_col = if l.true_peak_max_dbtp >= -1.0 {
            SIGNAL_RED
        } else if l.true_peak_max_dbtp >= -3.0 {
            SIGNAL_AMBER
        } else {
            TEXT_PRIMARY
        };
        let strip_items = [
            ("M", format_lufs(l.momentary_lufs), SIGNAL_AMBER),
            ("S", format_lufs(l.short_term_lufs), SIGNAL_TEAL),
            ("I", format_lufs(l.integrated_lufs), PHOSPHOR_BRIGHT),
            ("LRA", format!("{:.1} LU", l.lra_lu), TEXT_PRIMARY),
            ("TP", format_tp(l.true_peak_max_dbtp), tp_col),
            ("PLR", format!("{:.1}", l.plr_lu), TEXT_SECONDARY),
        ];
        paint_compact_r128_strip(ui, &strip_items);

        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if icon_label_pill(ui, PixelIcon::Reset, "Reset", false, PHOSPHOR_ACCENT).clicked() {
                reset_clicked = true;
            }
        });
    });

    ui.add_space(5.0);
    let avail = ui.available_size();
    let desired = Vec2::new(avail.x.max(200.0), avail.y.max(88.0));
    let (rect, _) = ui.allocate_exact_size(desired, Sense::hover());
    paint_loudness_history(&ui.painter_at(rect), rect, snapshot, textures, scratch);

    reset_clicked
}

fn paint_compact_r128_strip(ui: &mut Ui, items: &[(&str, String, Color32)]) {
    let total_w = (ui.available_width() - 78.0).clamp(260.0, 560.0);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(total_w, 22.0), Sense::hover());
    let painter = ui.painter_at(rect);
    painter.rect(
        rect,
        Rounding::same(RADIUS_SM),
        SURFACE_0,
        Stroke::new(1.0_f32, EDGE_LINE),
    );
    let cell_w = rect.width() / (items.len().max(1) as f32);
    for (idx, (label, val, color)) in items.iter().enumerate() {
        let x0 = rect.left() + (idx as f32) * cell_w;
        if idx > 0 {
            painter.line_segment(
                [
                    Pos2::new(x0, rect.top() + 4.0),
                    Pos2::new(x0, rect.bottom() - 4.0),
                ],
                Stroke::new(1.0_f32, EDGE_LINE),
            );
        }
        let lbl_galley =
            painter.layout_no_wrap((*label).to_string(), FontId::monospace(9.0), TEXT_FAINT);
        let val_galley = painter.layout_no_wrap(val.clone(), FontId::monospace(FONT_MICRO), *color);
        let total_text_w = lbl_galley.size().x + 4.0 + val_galley.size().x;
        let start_x = (x0 + (cell_w - total_text_w) * 0.5).max(x0 + 4.0);
        painter.galley(
            Pos2::new(start_x, rect.center().y - lbl_galley.size().y * 0.5),
            lbl_galley,
            TEXT_FAINT,
        );
        painter.galley(
            Pos2::new(
                start_x
                    + 4.0
                    + painter
                        .layout_no_wrap((*label).to_string(), FontId::monospace(9.0), TEXT_FAINT)
                        .size()
                        .x,
                rect.center().y - val_galley.size().y * 0.5,
            ),
            val_galley,
            *color,
        );
    }
}

fn paint_loudness_history(
    painter: &Painter,
    rect: Rect,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) {
    paint_hardware_well(painter, rect, RADIUS_MD);
    let plot = Rect::from_min_max(
        Pos2::new(rect.left() + 34.0, rect.top() + 8.0),
        Pos2::new(rect.right() - 10.0, rect.bottom() - 8.0),
    );
    if plot.width() < 24.0 || plot.height() < 24.0 {
        return;
    }

    textures.paint_backdrop(painter, plot);

    let targets = [
        (-14.0_f32, "-14", SIGNAL_AMBER),
        (-23.0_f32, "-23", SIGNAL_OK),
        (-36.0_f32, "-36", GRID_LINE),
    ];
    for (db, label, color) in targets {
        let y = lufs_to_y(db, plot).round();
        let stroke_col = if db > -30.0 {
            with_alpha(color, 84)
        } else {
            GRID_LINE
        };
        paint_dashed_segment(
            painter,
            Pos2::new(plot.left(), y),
            Pos2::new(plot.right(), y),
            2.0,
            4.0,
            Stroke::new(1.0_f32, stroke_col),
        );
        painter.text(
            Pos2::new(plot.left() - 5.0, y),
            Align2::RIGHT_CENTER,
            label,
            FontId::monospace(9.0),
            TEXT_FAINT,
        );
    }

    fill_trace_points(&mut scratch.loudness_m, plot, &snapshot.loudness_history_m);
    fill_trace_points(&mut scratch.loudness_s, plot, &snapshot.loudness_history_s);

    if scratch.loudness_m.len() >= 2 {
        painter.add(Shape::line(
            scratch.loudness_m.clone(),
            Stroke::new(1.3_f32, with_alpha(SIGNAL_AMBER, 225)),
        ));
    }
    if scratch.loudness_s.len() >= 2 {
        painter.add(Shape::line(
            scratch.loudness_s.clone(),
            Stroke::new(1.8_f32, with_alpha(SIGNAL_TEAL, 235)),
        ));
    }

    paint_label_plate(
        painter,
        Pos2::new(plot.right() - 6.0, plot.top() + 6.0),
        Align2::RIGHT_TOP,
        "S",
        9.0,
        SIGNAL_TEAL,
    );
    paint_label_plate(
        painter,
        Pos2::new(plot.right() - 24.0, plot.top() + 6.0),
        Align2::RIGHT_TOP,
        "M",
        9.0,
        SIGNAL_AMBER,
    );
}

fn fill_trace_points(buf: &mut Vec<Pos2>, plot: Rect, history: &[f32]) {
    buf.clear();
    if history.len() < 2 {
        return;
    }
    let denom = (history.len() - 1) as f32;
    for (idx, &val) in history.iter().enumerate() {
        let x = plot.left() + ((idx as f32) / denom) * plot.width();
        let y = lufs_to_y(val, plot);
        buf.push(Pos2::new(x, y));
    }
}

fn lufs_to_y(val: f32, plot: Rect) -> f32 {
    let norm = ((val.clamp(LUFS_MIN, LUFS_MAX) - LUFS_MIN) / (LUFS_MAX - LUFS_MIN)).clamp(0.0, 1.0);
    plot.bottom() - norm * plot.height()
}

fn format_lufs(val: f32) -> String {
    if val <= -69.5 {
        "--.-".to_string()
    } else {
        format!("{val:.1}")
    }
}

fn format_tp(val: f32) -> String {
    if val <= -90.0 {
        "--.-".to_string()
    } else {
        format!("{val:+.1}")
    }
}
