use egui::epaint::Mesh;
use egui::{
    Align, Align2, Color32, FontId, Layout, Painter, Pos2, Rect, RichText, Rounding, Sense, Shape,
    Stroke, Ui, Vec2,
};

use crate::metering::{GoniometerMode, TelemetrySnapshot, PHASE_BANDS};
use crate::ui::pixel_canvas::{
    paint_dashed_segment, paint_label_plate, push_solid_quad, DotMatrixTextures,
};
use crate::ui::pixel_theme::{
    paint_hardware_well, segmented_pill, segmented_track_frame, with_alpha, FONT_BODY, FONT_MICRO,
    GRID_LINE, GRID_MAJOR, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_MD, RADIUS_SM, SIGNAL_AMBER,
    SIGNAL_OK, SIGNAL_RED, TEXT_FAINT, TEXT_SECONDARY, ZERO_LINE,
};

pub fn render_goniometer_view(
    ui: &mut Ui,
    snapshot: &TelemetrySnapshot,
    mode: &mut GoniometerMode,
    textures: &DotMatrixTextures,
) {
    ui.vertical(|ui| {
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("Sound Field")
                    .size(FONT_BODY)
                    .color(TEXT_SECONDARY),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                segmented_track_frame().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 1.0;
                        if segmented_pill(ui, "Lissajous", *mode == GoniometerMode::Lissajous)
                            .clicked()
                        {
                            *mode = GoniometerMode::Lissajous;
                        }
                        if segmented_pill(ui, "Polar", *mode == GoniometerMode::PolarSample)
                            .clicked()
                        {
                            *mode = GoniometerMode::PolarSample;
                        }
                    });
                });
            });
        });

        ui.add_space(5.0);
        let avail = ui.available_size();
        let scope_h = (avail.y * 0.62).max(150.0);
        let (scope_rect, _) =
            ui.allocate_exact_size(Vec2::new(avail.x.max(180.0), scope_h), Sense::hover());
        paint_goniometer_scope(
            &ui.painter_at(scope_rect),
            scope_rect,
            snapshot,
            *mode,
            textures,
        );

        ui.add_space(6.0);
        paint_broadband_corr_bar(ui, snapshot.broadband_correlation);

        ui.add_space(6.0);
        let band_h = ui.available_height().max(54.0);
        let (band_rect, _) =
            ui.allocate_exact_size(Vec2::new(avail.x.max(180.0), band_h), Sense::hover());
        paint_phase_band_spectrum(&ui.painter_at(band_rect), band_rect, snapshot, textures);
    });
}

fn paint_goniometer_scope(
    painter: &Painter,
    rect: Rect,
    snapshot: &TelemetrySnapshot,
    mode: GoniometerMode,
    textures: &DotMatrixTextures,
) {
    paint_hardware_well(painter, rect, RADIUS_MD);
    textures.paint_backdrop(painter, rect.shrink(6.0));

    match mode {
        GoniometerMode::PolarSample => paint_polar_dome(painter, rect, snapshot),
        GoniometerMode::Lissajous => paint_lissajous_circle(painter, rect, snapshot),
    }
}

fn paint_polar_dome(painter: &Painter, rect: Rect, snapshot: &TelemetrySnapshot) {
    let pad = 18.0_f32;
    let cx = rect.center().x;
    let radius = ((rect.width() * 0.5 - pad).min(rect.height() - pad * 2.0)).max(36.0) * 0.92;
    let cy = (rect.center().y + radius * 0.48).min(rect.bottom() - 22.0);
    let center = Pos2::new(cx, cy);

    for frac in [0.25_f32, 0.5, 0.75, 1.0] {
        paint_upper_arc(
            painter,
            center,
            radius * frac,
            Stroke::new(1.0_f32, GRID_LINE),
        );
    }

    let diag = radius * std::f32::consts::FRAC_1_SQRT_2;
    paint_dashed_segment(
        painter,
        center,
        Pos2::new(cx - diag, cy - diag),
        3.0,
        4.0,
        Stroke::new(1.0_f32, GRID_MAJOR),
    );
    paint_dashed_segment(
        painter,
        center,
        Pos2::new(cx + diag, cy - diag),
        3.0,
        4.0,
        Stroke::new(1.0_f32, GRID_MAJOR),
    );
    paint_dashed_segment(
        painter,
        center,
        Pos2::new(cx, cy - radius),
        2.0,
        4.0,
        Stroke::new(1.0_f32, GRID_LINE),
    );
    painter.line_segment(
        [Pos2::new(cx - radius, cy), Pos2::new(cx + radius, cy)],
        Stroke::new(1.0_f32, ZERO_LINE),
    );

    let pts = &snapshot.goniometer_points;
    let total = pts.len().max(1) as f32;
    let mut dot_mesh = Mesh::default();
    dot_mesh.vertices.reserve(pts.len() * 2);
    dot_mesh.indices.reserve(pts.len() * 3);
    for (idx, &(l, r)) in pts.iter().enumerate().step_by(2) {
        let side = r - l;
        let mid = l + r;
        let hypot = (side * side + mid * mid).sqrt();
        if hypot < 1.4e-4 {
            continue;
        }
        let mag = (hypot * 0.5).clamp(0.0, 1.0);
        let disp_r = mag.powf(0.6) * radius;
        let inv_h = 1.0 / hypot;
        let px = cx + (side * inv_h) * disp_r;
        let py = cy - (mid.abs() * inv_h) * disp_r;
        let age = (idx as f32) / total;
        let alpha = (34.0 + age * 205.0) as u8;
        let in_phase = (l * r) >= -1e-4;
        let base = if in_phase {
            PHOSPHOR_BRIGHT
        } else {
            SIGNAL_RED
        };
        let cell = Rect::from_center_size(Pos2::new(px.round(), py.round()), Vec2::splat(2.8));
        push_solid_quad(&mut dot_mesh, cell, with_alpha(base, alpha));
    }
    if !dot_mesh.indices.is_empty() {
        painter.add(Shape::mesh(dot_mesh));
    }

    paint_label_plate(
        painter,
        Pos2::new(cx, cy - radius - 8.0),
        Align2::CENTER_CENTER,
        "M",
        FONT_MICRO,
        TEXT_SECONDARY,
    );
    paint_label_plate(
        painter,
        Pos2::new(cx - diag - 10.0, cy - diag - 4.0),
        Align2::CENTER_CENTER,
        "L",
        FONT_MICRO,
        TEXT_SECONDARY,
    );
    paint_label_plate(
        painter,
        Pos2::new(cx + diag + 10.0, cy - diag - 4.0),
        Align2::CENTER_CENTER,
        "R",
        FONT_MICRO,
        TEXT_SECONDARY,
    );
    paint_label_plate(
        painter,
        Pos2::new(cx - radius + 2.0, cy + 10.0),
        Align2::LEFT_CENTER,
        "-OOP",
        9.0,
        TEXT_FAINT,
    );
    paint_label_plate(
        painter,
        Pos2::new(cx + radius - 2.0, cy + 10.0),
        Align2::RIGHT_CENTER,
        "+OOP",
        9.0,
        TEXT_FAINT,
    );
}

fn paint_lissajous_circle(painter: &Painter, rect: Rect, snapshot: &TelemetrySnapshot) {
    let center = rect.center();
    let radius = (rect.width().min(rect.height()) * 0.41).max(28.0);
    let diag = radius * std::f32::consts::FRAC_1_SQRT_2;

    for frac in [0.33_f32, 0.66, 1.0] {
        painter.circle_stroke(center, radius * frac, Stroke::new(1.0_f32, GRID_LINE));
    }
    painter.line_segment(
        [
            Pos2::new(center.x, center.y - radius),
            Pos2::new(center.x, center.y + radius),
        ],
        Stroke::new(1.0_f32, GRID_MAJOR),
    );
    painter.line_segment(
        [
            Pos2::new(center.x - radius, center.y),
            Pos2::new(center.x + radius, center.y),
        ],
        Stroke::new(1.0_f32, GRID_MAJOR),
    );
    paint_dashed_segment(
        painter,
        Pos2::new(center.x - diag, center.y - diag),
        Pos2::new(center.x + diag, center.y + diag),
        3.0,
        4.0,
        Stroke::new(1.0_f32, GRID_MAJOR),
    );
    paint_dashed_segment(
        painter,
        Pos2::new(center.x + diag, center.y - diag),
        Pos2::new(center.x - diag, center.y + diag),
        3.0,
        4.0,
        Stroke::new(1.0_f32, GRID_MAJOR),
    );

    let pts = &snapshot.goniometer_points;
    let total = pts.len().max(1) as f32;
    let mut dot_mesh = Mesh::default();
    dot_mesh.vertices.reserve(pts.len() * 2);
    dot_mesh.indices.reserve(pts.len() * 3);
    for (idx, &(l, r)) in pts.iter().enumerate().step_by(2) {
        let side = (r - l) * std::f32::consts::FRAC_1_SQRT_2;
        let mid = (l + r) * std::f32::consts::FRAC_1_SQRT_2;
        let px = center.x + side.clamp(-1.0, 1.0) * radius;
        let py = center.y - mid.clamp(-1.0, 1.0) * radius;
        let age = (idx as f32) / total;
        let alpha = (34.0 + age * 205.0) as u8;
        let cell = Rect::from_center_size(Pos2::new(px.round(), py.round()), Vec2::splat(2.6));
        push_solid_quad(&mut dot_mesh, cell, with_alpha(PHOSPHOR_BRIGHT, alpha));
    }
    if !dot_mesh.indices.is_empty() {
        painter.add(Shape::mesh(dot_mesh));
    }

    paint_label_plate(
        painter,
        Pos2::new(center.x, center.y - radius - 9.0),
        Align2::CENTER_CENTER,
        "M",
        FONT_MICRO,
        TEXT_SECONDARY,
    );
    paint_label_plate(
        painter,
        Pos2::new(center.x - diag - 10.0, center.y - diag - 2.0),
        Align2::CENTER_CENTER,
        "L",
        FONT_MICRO,
        TEXT_SECONDARY,
    );
    paint_label_plate(
        painter,
        Pos2::new(center.x + diag + 10.0, center.y - diag - 2.0),
        Align2::CENTER_CENTER,
        "R",
        FONT_MICRO,
        TEXT_SECONDARY,
    );
    paint_label_plate(
        painter,
        Pos2::new(center.x - radius - 10.0, center.y),
        Align2::CENTER_CENTER,
        "-S",
        9.0,
        TEXT_FAINT,
    );
    paint_label_plate(
        painter,
        Pos2::new(center.x + radius + 10.0, center.y),
        Align2::CENTER_CENTER,
        "+S",
        9.0,
        TEXT_FAINT,
    );
}

fn paint_upper_arc(painter: &Painter, center: Pos2, radius: f32, stroke: Stroke) {
    let steps = 40_usize;
    let mut pts = Vec::with_capacity(steps + 1);
    for step in 0..=steps {
        let angle = std::f32::consts::PI * (1.0 + (step as f32) / (steps as f32));
        pts.push(Pos2::new(
            center.x + angle.cos() * radius,
            center.y + angle.sin() * radius,
        ));
    }
    painter.add(Shape::line(pts, stroke));
}

fn paint_broadband_corr_bar(ui: &mut Ui, corr: f32) {
    let avail_w = ui.available_width().max(140.0);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(avail_w, 20.0), Sense::hover());
    let painter = ui.painter_at(rect);
    paint_hardware_well(&painter, rect, RADIUS_SM);

    let mid_x = rect.center().x;
    let norm = corr.clamp(-1.0, 1.0);
    let half_w = (rect.width() * 0.5 - 24.0).max(20.0);
    let cells = 18_usize;
    let pitch = half_w / (cells as f32);
    let active_cells = (norm.abs() * (cells as f32)).round() as usize;
    let color = corr_color(norm);

    for step in 0..active_cells {
        let offset = (step as f32 + 0.5) * pitch;
        let cx = if norm >= 0.0 {
            mid_x + offset
        } else {
            mid_x - offset
        };
        let cell = Rect::from_center_size(
            Pos2::new(cx, rect.center().y),
            Vec2::new((pitch - 1.5).max(2.0), rect.height() - 8.0),
        );
        painter.rect_filled(cell, Rounding::same(1.0), with_alpha(color, 210));
    }

    painter.line_segment(
        [
            Pos2::new(mid_x, rect.top() + 2.0),
            Pos2::new(mid_x, rect.bottom() - 2.0),
        ],
        Stroke::new(1.0_f32, ZERO_LINE),
    );
    painter.text(
        Pos2::new(rect.left() + 6.0, rect.center().y),
        Align2::LEFT_CENTER,
        "-1",
        FontId::monospace(9.0),
        TEXT_FAINT,
    );
    painter.text(
        Pos2::new(rect.right() - 6.0, rect.center().y),
        Align2::RIGHT_CENTER,
        "+1",
        FontId::monospace(9.0),
        TEXT_FAINT,
    );
    paint_label_plate(
        &painter,
        rect.center(),
        Align2::CENTER_CENTER,
        &format!("CORR {norm:+.2}"),
        FONT_MICRO,
        PHOSPHOR_BRIGHT,
    );
}

fn paint_phase_band_spectrum(
    painter: &Painter,
    rect: Rect,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
) {
    paint_hardware_well(painter, rect, RADIUS_MD);
    textures.paint_backdrop(painter, rect.shrink(4.0));

    let mid_y = rect.center().y;
    painter.line_segment(
        [
            Pos2::new(rect.left() + 6.0, mid_y),
            Pos2::new(rect.right() - 6.0, mid_y),
        ],
        Stroke::new(1.0_f32, ZERO_LINE),
    );

    let inner_w = (rect.width() - 12.0).max(24.0);
    let step = inner_w / (PHASE_BANDS as f32);
    let half_h = (rect.height() * 0.42).max(8.0);

    for (idx, &raw_corr) in snapshot.phase_band_corr.iter().enumerate() {
        let corr = raw_corr.clamp(-1.0, 1.0);
        let x0 = rect.left() + 6.0 + (idx as f32) * step + 1.0;
        let x1 = (x0 + step - 2.0).max(x0 + 1.5);
        let y_end = mid_y - corr * half_h;
        let bar = Rect::from_min_max(
            Pos2::new(x0, mid_y.min(y_end)),
            Pos2::new(x1, mid_y.max(y_end)),
        );
        let col = corr_color(corr);
        painter.rect_filled(bar, Rounding::same(1.0), with_alpha(col, 200));
    }

    let _ = PHOSPHOR_ACCENT;
}

fn corr_color(corr: f32) -> Color32 {
    if corr >= 0.25 {
        SIGNAL_OK
    } else if corr >= -0.15 {
        SIGNAL_AMBER
    } else {
        SIGNAL_RED
    }
}
