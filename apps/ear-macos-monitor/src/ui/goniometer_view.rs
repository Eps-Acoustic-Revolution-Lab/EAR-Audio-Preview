use egui::{Align2, Color32, FontId, Pos2, Rect, RichText, Rounding, Sense, Stroke, Ui, Vec2};

use crate::metering::{GoniometerMode, TelemetrySnapshot, PHASE_BANDS};
use crate::ui::theme::{
    toggle_pill, ACCENT_CYAN, BG_WELL, BORDER_SUBTLE, GRID_LINE, SIGNAL_AMBER, SIGNAL_GREEN,
    SIGNAL_RED, TEXT_MUTED, TEXT_PRIMARY, TEXT_SECONDARY,
};

pub fn render_goniometer_view(
    ui: &mut Ui,
    snapshot: &TelemetrySnapshot,
    mode: &mut GoniometerMode,
) {
    ui.horizontal(|ui| {
        ui.label(
            RichText::new("GONIOMETER & PHASE")
                .monospace()
                .strong()
                .size(11.0)
                .color(TEXT_SECONDARY),
        );
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if toggle_pill(
                ui,
                "LISSAJOUS",
                *mode == GoniometerMode::Lissajous,
                ACCENT_CYAN,
            )
            .clicked()
            {
                *mode = GoniometerMode::Lissajous;
            }
            if toggle_pill(
                ui,
                "POLAR",
                *mode == GoniometerMode::PolarSample,
                ACCENT_CYAN,
            )
            .clicked()
            {
                *mode = GoniometerMode::PolarSample;
            }
        });
    });

    ui.add_space(4.0);
    let avail = ui.available_size();
    let scope_h = (avail.y * 0.62).max(130.0);
    let (scope_rect, _) =
        ui.allocate_exact_size(Vec2::new(avail.x.max(160.0), scope_h), Sense::hover());
    paint_goniometer_scope(&ui.painter_at(scope_rect), scope_rect, snapshot, *mode);

    ui.add_space(5.0);
    paint_broadband_corr_bar(ui, snapshot.broadband_correlation);

    ui.add_space(5.0);
    let band_h = (ui.available_height()).max(46.0);
    let (band_rect, _) =
        ui.allocate_exact_size(Vec2::new(avail.x.max(160.0), band_h), Sense::hover());
    paint_phase_band_spectrum(&ui.painter_at(band_rect), band_rect, snapshot);
}

fn paint_goniometer_scope(
    painter: &egui::Painter,
    rect: Rect,
    snapshot: &TelemetrySnapshot,
    mode: GoniometerMode,
) {
    painter.rect(
        rect,
        Rounding::same(4.0),
        BG_WELL,
        Stroke::new(1.0_f32, BORDER_SUBTLE),
    );
    let center = rect.center();
    let radius = (rect.width().min(rect.height()) * 0.43).max(20.0);

    painter.circle_stroke(center, radius, Stroke::new(1.0_f32, GRID_LINE));
    painter.circle_stroke(center, radius * 0.5, Stroke::new(1.0_f32, GRID_LINE));

    let diag = radius * std::f32::consts::FRAC_1_SQRT_2;
    painter.line_segment(
        [
            Pos2::new(center.x, center.y - radius),
            Pos2::new(center.x, center.y + radius),
        ],
        Stroke::new(1.0_f32, GRID_LINE),
    );
    painter.line_segment(
        [
            Pos2::new(center.x - radius, center.y),
            Pos2::new(center.x + radius, center.y),
        ],
        Stroke::new(1.0_f32, GRID_LINE),
    );
    painter.line_segment(
        [
            Pos2::new(center.x - diag, center.y - diag),
            Pos2::new(center.x + diag, center.y + diag),
        ],
        Stroke::new(1.0_f32, GRID_LINE),
    );
    painter.line_segment(
        [
            Pos2::new(center.x + diag, center.y - diag),
            Pos2::new(center.x - diag, center.y + diag),
        ],
        Stroke::new(1.0_f32, GRID_LINE),
    );

    painter.text(
        Pos2::new(center.x, center.y - radius - 2.0),
        Align2::CENTER_BOTTOM,
        "+M",
        FontId::monospace(9.5),
        TEXT_MUTED,
    );
    painter.text(
        Pos2::new(center.x - diag - 3.0, center.y - diag),
        Align2::RIGHT_CENTER,
        "L",
        FontId::monospace(9.5),
        TEXT_MUTED,
    );
    painter.text(
        Pos2::new(center.x + diag + 3.0, center.y - diag),
        Align2::LEFT_CENTER,
        "R",
        FontId::monospace(9.5),
        TEXT_MUTED,
    );

    let pts = &snapshot.goniometer_points;
    let total = pts.len().max(1) as f32;
    for (idx, &(l, r)) in pts.iter().enumerate() {
        let age = (idx as f32) / total;
        let alpha = (35.0 + age * 195.0) as u8;
        let (px, py) = match mode {
            GoniometerMode::Lissajous => {
                let side = (r - l) * std::f32::consts::FRAC_1_SQRT_2;
                let mid = (l + r) * std::f32::consts::FRAC_1_SQRT_2;
                (
                    center.x + side.clamp(-1.0, 1.0) * radius,
                    center.y - mid.clamp(-1.0, 1.0) * radius,
                )
            }
            GoniometerMode::PolarSample => {
                let mag = (l * l + r * r).sqrt().clamp(0.0, 1.0).powf(0.6);
                let angle = (r - l).atan2(l + r);
                (
                    center.x + angle.sin() * mag * radius,
                    center.y - angle.cos() * mag * radius,
                )
            }
        };
        let color = Color32::from_rgba_unmultiplied(56, 189, 248, alpha);
        painter.circle_filled(Pos2::new(px, py), 1.4, color);
    }
}

fn paint_broadband_corr_bar(ui: &mut Ui, corr: f32) {
    let avail_w = ui.available_width().max(120.0);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(avail_w, 18.0), Sense::hover());
    let painter = ui.painter_at(rect);
    painter.rect(
        rect,
        Rounding::same(3.0),
        BG_WELL,
        Stroke::new(1.0_f32, BORDER_SUBTLE),
    );

    let mid_x = rect.center().x;
    let norm = corr.clamp(-1.0, 1.0);
    let target_x = mid_x + norm * (rect.width() * 0.48);
    let fill_rect = Rect::from_min_max(
        Pos2::new(mid_x.min(target_x), rect.top() + 2.0),
        Pos2::new(mid_x.max(target_x), rect.bottom() - 2.0),
    );
    let color = corr_color(norm);
    painter.rect_filled(fill_rect, Rounding::same(2.0), color);
    painter.line_segment(
        [
            Pos2::new(mid_x, rect.top()),
            Pos2::new(mid_x, rect.bottom()),
        ],
        Stroke::new(1.0_f32, TEXT_MUTED),
    );
    painter.text(
        Pos2::new(rect.left() + 6.0, rect.center().y),
        Align2::LEFT_CENTER,
        "-1",
        FontId::monospace(9.5),
        TEXT_MUTED,
    );
    painter.text(
        Pos2::new(rect.right() - 6.0, rect.center().y),
        Align2::RIGHT_CENTER,
        "+1",
        FontId::monospace(9.5),
        TEXT_MUTED,
    );
    painter.text(
        rect.center(),
        Align2::CENTER_CENTER,
        format!("CORR {norm:+.2}"),
        FontId::monospace(10.0),
        TEXT_PRIMARY,
    );
}

fn paint_phase_band_spectrum(painter: &egui::Painter, rect: Rect, snapshot: &TelemetrySnapshot) {
    painter.rect(
        rect,
        Rounding::same(4.0),
        BG_WELL,
        Stroke::new(1.0_f32, BORDER_SUBTLE),
    );
    let mid_y = rect.center().y;
    painter.line_segment(
        [
            Pos2::new(rect.left() + 4.0, mid_y),
            Pos2::new(rect.right() - 4.0, mid_y),
        ],
        Stroke::new(1.0_f32, GRID_LINE),
    );
    let inner_w = (rect.width() - 8.0).max(16.0);
    let step = inner_w / (PHASE_BANDS as f32);
    let half_h = (rect.height() * 0.44).max(8.0);

    for (idx, &raw_corr) in snapshot.phase_band_corr.iter().enumerate() {
        let corr = raw_corr.clamp(-1.0, 1.0);
        let x0 = rect.left() + 4.0 + (idx as f32) * step + 1.0;
        let x1 = (x0 + step - 2.0).max(x0 + 1.0);
        let y_end = mid_y - corr * half_h;
        let bar = Rect::from_min_max(
            Pos2::new(x0, mid_y.min(y_end)),
            Pos2::new(x1, mid_y.max(y_end)),
        );
        painter.rect_filled(bar, Rounding::same(1.0), corr_color(corr));
    }
}

fn corr_color(corr: f32) -> Color32 {
    if corr >= 0.25 {
        SIGNAL_GREEN
    } else if corr >= -0.15 {
        SIGNAL_AMBER
    } else {
        SIGNAL_RED
    }
}
