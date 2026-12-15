use std::f32::consts::FRAC_1_SQRT_2;

use egui::epaint::Mesh;
use egui::{Align, Align2, Layout, Painter, Pos2, Rect, RichText, Sense, Shape, Stroke, Ui, Vec2};

use crate::metering::{GoniometerMode, TelemetrySnapshot};
use crate::parity_ballistics::{
    interpolate_polar_rms_at_angle, is_in_phase_stereo_angle, polar_level_draw_length,
    polar_level_draw_norm, polar_sample_display_radius, polar_sample_fill_alpha,
};
use crate::settings_store::GoniometerSettings;
use crate::ui::corr_curve_view::render_corr_curve_view;
use crate::ui::pixel_canvas::{
    paint_dashed_segment, paint_label_plate, push_rounded_cell_quad, DotMatrixTextures,
    UiScratchBuffers, ROUNDED_MICRO_PAD_RATIO,
};
use crate::ui::pixel_theme::{
    paint_hardware_well, segmented_pill, segmented_track_frame, with_alpha, DOT_GRID_TINT,
    FONT_BODY, FONT_MICRO, GRID_LINE, GRID_MAJOR, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_MD,
    SIGNAL_AMBER, SIGNAL_EMERALD, TEXT_FAINT, TEXT_SECONDARY, ZERO_LINE,
};

const SEMI_COLS: usize = 116;
const SEMI_ROWS: usize = 58;
const CIRCLE_DIM: usize = 84;

pub fn render_goniometer_view(
    ui: &mut Ui,
    snapshot: &TelemetrySnapshot,
    settings: &mut GoniometerSettings,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) -> bool {
    let mut mode_changed = false;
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
                        if segmented_pill(
                            ui,
                            "Lissajous",
                            settings.mode == GoniometerMode::Lissajous,
                        )
                        .clicked()
                        {
                            settings.mode = GoniometerMode::Lissajous;
                            mode_changed = true;
                        }
                        if segmented_pill(ui, "Level", settings.mode == GoniometerMode::PolarLevel)
                            .clicked()
                        {
                            settings.mode = GoniometerMode::PolarLevel;
                            mode_changed = true;
                        }
                        if segmented_pill(
                            ui,
                            "Sample",
                            settings.mode == GoniometerMode::PolarSample,
                        )
                        .clicked()
                        {
                            settings.mode = GoniometerMode::PolarSample;
                            mode_changed = true;
                        }
                    });
                });
            });
        });

        ui.add_space(5.0);
        let avail = ui.available_size();
        let scope_h = (avail.y * 0.56).max(142.0);
        let (scope_rect, _) =
            ui.allocate_exact_size(Vec2::new(avail.x.max(180.0), scope_h), Sense::hover());
        paint_goniometer_scope(
            ui.painter(),
            scope_rect,
            snapshot,
            settings,
            textures,
            scratch,
        );

        ui.add_space(6.0);
        let corr_h = ui.available_height().max(92.0);
        render_corr_curve_view(
            ui,
            snapshot,
            textures,
            scratch,
            Vec2::new(avail.x.max(180.0), corr_h),
        );
    });
    mode_changed
}

fn paint_goniometer_scope(
    painter: &Painter,
    rect: Rect,
    snapshot: &TelemetrySnapshot,
    settings: &GoniometerSettings,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) {
    paint_hardware_well(painter, rect, RADIUS_MD);
    let inner = rect.shrink(2.0);
    let clipped = painter.with_clip_rect(inner);

    match settings.mode {
        GoniometerMode::PolarSample => {
            paint_polar_dome(&clipped, inner, snapshot, settings, textures, scratch)
        }
        GoniometerMode::PolarLevel => paint_polar_level_scope(&clipped, inner, snapshot, textures),
        GoniometerMode::Lissajous => {
            paint_lissajous_scope(&clipped, inner, snapshot, textures, scratch)
        }
    }
}

fn semicircle_layout(rect: Rect) -> (f32, f32, f32) {
    let pad_x = 18.0_f32;
    let pad_top = 18.0_f32;
    let pad_bot = 20.0_f32;
    let cx = rect.center().x;
    let radius = ((rect.width() * 0.5 - pad_x).min(rect.height() - pad_top - pad_bot)).max(36.0);
    let cy = rect.top() + pad_top + radius + ((rect.height() - pad_top - pad_bot - radius) * 0.5);
    (cx, cy, radius)
}

fn paint_polar_dome(
    painter: &Painter,
    rect: Rect,
    snapshot: &TelemetrySnapshot,
    settings: &GoniometerSettings,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) {
    let (cx, cy, radius) = semicircle_layout(rect);
    let step_px = (2.0 * radius) / (SEMI_COLS as f32);
    let cell_px = (step_px * 0.78).clamp(1.6, 2.75);
    let inset_norm = 1.0 - (cell_px * 0.62 / radius.max(1.0)).min(0.08);

    scratch.goniometer_grid.clear();
    scratch.goniometer_grid.resize(SEMI_COLS * SEMI_ROWS, 0.0);
    let grid = scratch.goniometer_grid.as_mut_slice();
    let pts = &snapshot.goniometer_points;
    let total = pts.len().max(1) as f32;
    for (idx, &(l, r)) in pts.iter().enumerate() {
        let side = r - l;
        let mid = l + r;
        let hypot = (side * side + mid * mid).sqrt();
        if hypot < 1.4e-4 {
            continue;
        }
        let mag = (l.hypot(r) * FRAC_1_SQRT_2).clamp(0.0, 1.0);
        let disp_r = polar_sample_display_radius(mag, settings.radial_gamma) * inset_norm;
        let inv_h = 1.0 / hypot;
        let ux = (side * inv_h) * disp_r;
        let uy = (mid.abs() * inv_h) * disp_r;
        let col = (((ux + 1.0) * 0.5 * (SEMI_COLS as f32)).floor() as usize).min(SEMI_COLS - 1);
        let row = (((1.0 - uy) * (SEMI_ROWS as f32)).floor() as usize).min(SEMI_ROWS - 1);
        let age = 0.25 + 0.75 * ((idx as f32) / total);
        let cell_idx = row * SEMI_COLS + col;
        grid[cell_idx] = (grid[cell_idx] + 0.36 * age).min(1.0);
    }

    let bright_scale = polar_sample_fill_alpha(0.86, settings.fill_brightness_pct);
    let dome_clip = Rect::from_min_max(
        Pos2::new(cx - radius, cy - radius),
        Pos2::new(cx + radius, cy),
    );
    let dome_painter = painter.with_clip_rect(dome_clip);
    let mut mesh = Mesh::with_texture(textures.rounded_micro_texture_id());
    mesh.vertices.reserve(SEMI_COLS * SEMI_ROWS * 3);
    mesh.indices.reserve(SEMI_COLS * SEMI_ROWS * 5);
    let bg_sz = (cell_px * 0.62).clamp(1.15, 1.85);
    let bg_col = with_alpha(DOT_GRID_TINT, 155);

    for row in 0..SEMI_ROWS {
        let uy = 1.0 - ((row as f32) + 0.5) / (SEMI_ROWS as f32);
        let py = cy - uy * radius;
        for col in 0..SEMI_COLS {
            let ux = (((col as f32) + 0.5) / (SEMI_COLS as f32)) * 2.0 - 1.0;
            let r_sq = ux * ux + uy * uy;
            if r_sq > inset_norm * inset_norm {
                continue;
            }
            let px = cx + ux * radius;
            let e = grid[row * SEMI_COLS + col];
            if e < 0.03 {
                push_rounded_cell_quad(
                    &mut mesh,
                    Pos2::new(px, py),
                    bg_sz,
                    ROUNDED_MICRO_PAD_RATIO,
                    bg_col,
                );
            } else {
                let theta = uy.atan2(ux);
                let in_phase = is_in_phase_stereo_angle(theta);
                let alpha =
                    (((0.28 + 0.68 * e.powf(0.72)) * bright_scale).clamp(0.14, 0.98) * 255.0) as u8;
                let base = if in_phase {
                    if e > 0.55 {
                        PHOSPHOR_BRIGHT
                    } else {
                        SIGNAL_EMERALD
                    }
                } else {
                    SIGNAL_AMBER
                };
                push_rounded_cell_quad(
                    &mut mesh,
                    Pos2::new(px, py),
                    cell_px,
                    ROUNDED_MICRO_PAD_RATIO,
                    with_alpha(base, alpha),
                );
            }
        }
    }
    if !mesh.indices.is_empty() {
        dome_painter.add(Shape::mesh(mesh));
    }
    paint_semicircle_grid_and_labels(painter, cx, cy, radius);
}

fn paint_polar_level_scope(
    painter: &Painter,
    rect: Rect,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
) {
    let (cx, cy, radius) = semicircle_layout(rect);
    let step_px = (2.0 * radius) / (SEMI_COLS as f32);
    let cell_px = (step_px * 0.78).clamp(1.6, 2.75);
    let inset_norm = 1.0 - (cell_px * 0.62 / radius.max(1.0)).min(0.08);
    let norm = polar_level_draw_norm(snapshot.polar_level_display_scale);

    let dome_clip = Rect::from_min_max(
        Pos2::new(cx - radius, cy - radius),
        Pos2::new(cx + radius, cy),
    );
    let dome_painter = painter.with_clip_rect(dome_clip);
    let mut mesh = Mesh::with_texture(textures.rounded_micro_texture_id());
    mesh.vertices.reserve(SEMI_COLS * SEMI_ROWS * 3);
    mesh.indices.reserve(SEMI_COLS * SEMI_ROWS * 5);
    let bg_sz = (cell_px * 0.62).clamp(1.15, 1.85);
    let bg_col = with_alpha(DOT_GRID_TINT, 155);

    for row in 0..SEMI_ROWS {
        let uy = 1.0 - ((row as f32) + 0.5) / (SEMI_ROWS as f32);
        let py = cy - uy * radius;
        for col in 0..SEMI_COLS {
            let ux = (((col as f32) + 0.5) / (SEMI_COLS as f32)) * 2.0 - 1.0;
            let r_sq = ux * ux + uy * uy;
            if r_sq > inset_norm * inset_norm {
                continue;
            }
            let px = cx + ux * radius;
            let r_norm = r_sq.sqrt() / inset_norm.max(0.1);
            let theta = uy.atan2(ux);
            let in_phase = is_in_phase_stereo_angle(theta);
            let rms_val = interpolate_polar_rms_at_angle(&snapshot.polar_level_rms, theta);
            let peak_val = interpolate_polar_rms_at_angle(&snapshot.polar_level_peak, theta);
            let env_norm = if norm > 0.0 {
                polar_level_draw_length(rms_val, norm)
            } else {
                0.0
            };
            let peak_norm = if norm > 0.0 {
                polar_level_draw_length(peak_val, norm)
            } else {
                0.0
            };
            if env_norm > 0.02 && r_norm <= env_norm {
                let is_crest = (env_norm - r_norm) < 0.055;
                let radial_ratio = (r_norm / env_norm.max(0.05)).clamp(0.0, 1.0);
                let alpha = if is_crest {
                    242
                } else {
                    ((0.26 + 0.54 * radial_ratio) * 255.0) as u8
                };
                let base = if !in_phase {
                    SIGNAL_AMBER
                } else if is_crest {
                    PHOSPHOR_BRIGHT
                } else {
                    SIGNAL_EMERALD
                };
                push_rounded_cell_quad(
                    &mut mesh,
                    Pos2::new(px, py),
                    cell_px,
                    ROUNDED_MICRO_PAD_RATIO,
                    with_alpha(base, alpha),
                );
            } else if peak_norm > env_norm + 0.03
                && r_norm <= peak_norm
                && (peak_norm - r_norm) < 0.04
            {
                let base = if in_phase {
                    PHOSPHOR_BRIGHT
                } else {
                    SIGNAL_AMBER
                };
                push_rounded_cell_quad(
                    &mut mesh,
                    Pos2::new(px, py),
                    cell_px * 0.9,
                    ROUNDED_MICRO_PAD_RATIO,
                    with_alpha(base, 148),
                );
            } else {
                push_rounded_cell_quad(
                    &mut mesh,
                    Pos2::new(px, py),
                    bg_sz,
                    ROUNDED_MICRO_PAD_RATIO,
                    bg_col,
                );
            }
        }
    }
    if !mesh.indices.is_empty() {
        dome_painter.add(Shape::mesh(mesh));
    }
    paint_semicircle_grid_and_labels(painter, cx, cy, radius);
}

fn paint_lissajous_scope(
    painter: &Painter,
    rect: Rect,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) {
    let center = rect.center();
    let radius = (rect.width().min(rect.height()) * 0.42).max(30.0);
    let step_px = (2.0 * radius) / (CIRCLE_DIM as f32);
    let cell_px = (step_px * 0.78).clamp(1.6, 2.65);
    let inset_norm = 1.0 - (cell_px * 0.62 / radius.max(1.0)).min(0.08);

    scratch.goniometer_grid.clear();
    scratch.goniometer_grid.resize(CIRCLE_DIM * CIRCLE_DIM, 0.0);
    let grid = scratch.goniometer_grid.as_mut_slice();
    let pts = &snapshot.goniometer_points;
    let total = pts.len().max(1) as f32;
    for (idx, &(l, r)) in pts.iter().enumerate() {
        let s = (r - l) * FRAC_1_SQRT_2;
        let m = (l + r) * FRAC_1_SQRT_2;
        let mag = s.hypot(m);
        let scale = if mag > inset_norm {
            inset_norm / mag
        } else {
            1.0
        };
        let ux = s * scale;
        let uy = m * scale;
        let col = (((ux + 1.0) * 0.5 * (CIRCLE_DIM as f32)).floor() as usize).min(CIRCLE_DIM - 1);
        let row = (((1.0 - uy) * 0.5 * (CIRCLE_DIM as f32)).floor() as usize).min(CIRCLE_DIM - 1);
        let age = 0.25 + 0.75 * ((idx as f32) / total);
        let idx_c = row * CIRCLE_DIM + col;
        if age > grid[idx_c] {
            grid[idx_c] = age;
        }
    }

    let circle_clip = Rect::from_center_size(center, Vec2::splat(radius * 2.0));
    let c_painter = painter.with_clip_rect(circle_clip);
    let mut mesh = Mesh::with_texture(textures.rounded_micro_texture_id());
    mesh.vertices.reserve(CIRCLE_DIM * CIRCLE_DIM * 3);
    mesh.indices.reserve(CIRCLE_DIM * CIRCLE_DIM * 5);
    let bg_sz = (cell_px * 0.62).clamp(1.15, 1.85);
    let bg_col = with_alpha(DOT_GRID_TINT, 155);

    for row in 0..CIRCLE_DIM {
        let uy = 1.0 - (((row as f32) + 0.5) / (CIRCLE_DIM as f32)) * 2.0;
        let py = center.y - uy * radius;
        for col in 0..CIRCLE_DIM {
            let ux = (((col as f32) + 0.5) / (CIRCLE_DIM as f32)) * 2.0 - 1.0;
            if ux * ux + uy * uy > inset_norm * inset_norm {
                continue;
            }
            let px = center.x + ux * radius;
            let a = grid[row * CIRCLE_DIM + col];
            if a < 0.03 {
                push_rounded_cell_quad(
                    &mut mesh,
                    Pos2::new(px, py),
                    bg_sz,
                    ROUNDED_MICRO_PAD_RATIO,
                    bg_col,
                );
            } else {
                let alpha = ((0.28 + a * 0.68).clamp(0.14, 0.98) * 255.0) as u8;
                let base = if a > 0.55 {
                    PHOSPHOR_BRIGHT
                } else {
                    PHOSPHOR_ACCENT
                };
                push_rounded_cell_quad(
                    &mut mesh,
                    Pos2::new(px, py),
                    cell_px,
                    ROUNDED_MICRO_PAD_RATIO,
                    with_alpha(base, alpha),
                );
            }
        }
    }
    if !mesh.indices.is_empty() {
        c_painter.add(Shape::mesh(mesh));
    }

    let diag = radius * FRAC_1_SQRT_2;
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

fn paint_semicircle_grid_and_labels(painter: &Painter, cx: f32, cy: f32, radius: f32) {
    let center = Pos2::new(cx, cy);
    for frac in [0.25_f32, 0.5, 0.75, 1.0] {
        paint_upper_arc(
            painter,
            center,
            radius * frac,
            Stroke::new(1.0_f32, GRID_LINE),
        );
    }
    let diag = radius * FRAC_1_SQRT_2;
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

fn paint_upper_arc(painter: &Painter, center: Pos2, radius: f32, stroke: Stroke) {
    let steps = 72_usize;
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
