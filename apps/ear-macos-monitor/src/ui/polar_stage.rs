use egui::{Color32, Painter, Pos2, Rect, Rounding, Sense, Shape, Stroke, Ui, Vec2};

use crate::metering::TelemetrySnapshot;
use crate::monitor_dsp::MonitorMode;
use crate::ui::pixel_canvas::{paint_dashed_segment, DotMatrixTextures, PixelRipple};
use crate::ui::pixel_icons::{icon_button, PixelIcon};
use crate::ui::pixel_theme::{
    ease_out_cubic, exp_approach, paint_hardware_well, status_readout_plate, with_alpha, FONT_BODY,
    PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_MD, TEXT_SECONDARY,
};

const MID_HALF_DEG: f32 = 18.0;
const SIDE_MIN_DEG: f32 = 56.0;
const ANIM_DURATION_SEC: f32 = 0.17;
const HUB_RADIUS: f32 = 11.0;
const GRID_PITCH: f32 = 9.0;
const CELL_SIZE: f32 = 6.0;
const CELL_CORNER_R: f32 = 1.7;
const DOT_TINT_RGB: Color32 = Color32::from_rgb(220, 226, 223);
const ACCENT_GLOW_RGB: Color32 = Color32::from_rgb(238, 243, 240);
const HUB_FILL: Color32 = Color32::from_rgb(8, 9, 9);

pub struct PolarStageState {
    from_mode: MonitorMode,
    current_mode: MonitorMode,
    anim_elapsed: f32,
    env_l: f32,
    env_r: f32,
    env_m: f32,
    env_s: f32,
    env_blend: f32,
    last_frames_processed: u64,
    ripple: PixelRipple,
}

impl Default for PolarStageState {
    fn default() -> Self {
        Self {
            from_mode: MonitorMode::Lr,
            current_mode: MonitorMode::Lr,
            anim_elapsed: ANIM_DURATION_SEC,
            env_l: 0.0,
            env_r: 0.0,
            env_m: 0.0,
            env_s: 0.0,
            env_blend: 0.0,
            last_frames_processed: 0,
            ripple: PixelRipple::default(),
        }
    }
}

impl PolarStageState {
    pub fn sync_mode(&mut self, mode: MonitorMode) {
        if mode != self.current_mode {
            self.from_mode = self.current_mode;
            self.current_mode = mode;
            self.anim_elapsed = 0.0;
        }
    }

    pub fn advance(&mut self, dt_sec: f32, snapshot: &TelemetrySnapshot) {
        if self.anim_elapsed < ANIM_DURATION_SEC {
            self.anim_elapsed = (self.anim_elapsed + dt_sec).min(ANIM_DURATION_SEC);
        }
        if snapshot.total_frames_processed > self.last_frames_processed {
            self.last_frames_processed = snapshot.total_frames_processed;
            self.env_l = sanitize_unit(snapshot.stage_env_l);
            self.env_r = sanitize_unit(snapshot.stage_env_r);
            self.env_m = sanitize_unit(snapshot.stage_env_m);
            self.env_s = sanitize_unit(snapshot.stage_env_s);
        } else {
            self.env_l = exp_approach(self.env_l, 0.0, dt_sec, 0.135);
            self.env_r = exp_approach(self.env_r, 0.0, dt_sec, 0.135);
            self.env_m = exp_approach(self.env_m, 0.0, dt_sec, 0.135);
            self.env_s = exp_approach(self.env_s, 0.0, dt_sec, 0.135);
        }
        let has_signal =
            self.env_l > 0.015 || self.env_r > 0.015 || self.env_m > 0.015 || self.env_s > 0.015;
        let active = if has_signal { 1.0 } else { 0.0 };
        self.env_blend = exp_approach(self.env_blend, active, dt_sec, 0.12);
        if !has_signal && self.env_blend < 0.015 {
            self.env_blend = 0.0;
        }
        self.ripple.advance(dt_sec);
    }

    fn anim_t(&self) -> f32 {
        ease_out_cubic(self.anim_elapsed / ANIM_DURATION_SEC)
    }
}

pub fn render_polar_stage(
    ui: &mut Ui,
    current_mode: MonitorMode,
    state: &mut PolarStageState,
    _textures: &DotMatrixTextures,
    desired_size: Vec2,
) -> Option<MonitorMode> {
    state.sync_mode(current_mode);
    let mut next_mode = None;
    let pad_w = desired_size.x.max(210.0);
    let pad_h = desired_size.y.max(118.0);

    let (pad_rect, pad_resp) = ui.allocate_exact_size(Vec2::new(pad_w, pad_h), Sense::click());
    let swap_rect = Rect::from_min_size(
        Pos2::new(pad_rect.right() - 32.0, pad_rect.top() + 6.0),
        Vec2::new(26.0, 22.0),
    );
    let pointer_pos = ui.ctx().pointer_hover_pos();
    let swap_hovered = pointer_pos.is_some_and(|p| swap_rect.contains(p));
    let hover_zone = pointer_pos
        .filter(|p| pad_rect.contains(*p) && !swap_rect.contains(*p))
        .and_then(|pos| hit_polar_zone(pos, pad_rect));

    if pad_resp.clicked() {
        if let Some(pos) = pad_resp.interact_pointer_pos() {
            if !swap_rect.contains(pos) {
                if let Some(zone) = hit_polar_zone(pos, pad_rect) {
                    let chosen = if zone == MonitorMode::Lr || zone == current_mode {
                        MonitorMode::Lr
                    } else {
                        zone
                    };
                    state.sync_mode(chosen);
                    state.ripple.trigger(pad_rect, pos);
                    next_mode = Some(chosen);
                }
            }
        }
    }

    let painter = ui.painter();
    paint_hardware_well(painter, pad_rect, RADIUS_MD);
    let inner_well = pad_rect.shrink(1.5);
    let clipped = painter.with_clip_rect(inner_well);
    paint_polar_stage_canvas(&clipped, pad_rect, state, hover_zone);
    state.ripple.paint(&clipped, pad_rect, RADIUS_MD);

    let title_pos = Pos2::new(pad_rect.left() + 9.0, pad_rect.top() + 8.0);
    clipped.text(
        title_pos,
        egui::Align2::LEFT_TOP,
        "Channel Stage",
        egui::FontId::proportional(FONT_BODY),
        TEXT_SECONDARY,
    );

    let swap_resp = ui.put(swap_rect, |ui: &mut Ui| {
        icon_button(
            ui,
            PixelIcon::SwapLr,
            Vec2::new(26.0, 22.0),
            current_mode == MonitorMode::Swap,
            PHOSPHOR_ACCENT,
        )
    });
    if swap_resp.clicked() {
        let toggled = if current_mode == MonitorMode::Swap {
            MonitorMode::Lr
        } else {
            MonitorMode::Swap
        };
        state.sync_mode(toggled);
        state.ripple.trigger(pad_rect, swap_rect.center());
        next_mode = Some(toggled);
    }

    let (readout_text, is_preview) = if swap_hovered || swap_resp.hovered() {
        let lbl = if current_mode == MonitorMode::Swap {
            "STEREO"
        } else {
            "REVERSE"
        };
        (lbl, true)
    } else if let Some(zone) = hover_zone {
        (mode_readout(zone), zone != current_mode)
    } else {
        (mode_readout(current_mode), false)
    };
    let badge_rect = Rect::from_min_size(
        Pos2::new(pad_rect.right() - 104.0, pad_rect.top() + 7.0),
        Vec2::new(66.0, 20.0),
    );
    ui.allocate_new_ui(egui::UiBuilder::new().max_rect(badge_rect), |ui| {
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            status_readout_plate(
                ui,
                readout_text,
                current_mode != MonitorMode::Lr,
                is_preview,
            );
        });
    });

    next_mode
}

fn paint_polar_stage_canvas(
    painter: &Painter,
    rect: Rect,
    state: &PolarStageState,
    hover_zone: Option<MonitorMode>,
) {
    let (cx, cy, max_r, min_r) = polar_geometry(rect);
    let guide_col = with_alpha(DOT_TINT_RGB, 33);
    let dash_col = with_alpha(DOT_TINT_RGB, 36);

    paint_semicircle_arc(
        painter,
        Pos2::new(cx, cy),
        max_r * 0.54,
        Stroke::new(1.0_f32, guide_col),
    );
    paint_semicircle_arc(
        painter,
        Pos2::new(cx, cy),
        max_r,
        Stroke::new(1.0_f32, guide_col),
    );
    painter.line_segment(
        [
            Pos2::new((cx - max_r - 4.0).max(rect.left() + 6.0), cy + 0.5),
            Pos2::new((cx + max_r + 4.0).min(rect.right() - 6.0), cy + 0.5),
        ],
        Stroke::new(1.0_f32, guide_col),
    );

    for deg in [-SIDE_MIN_DEG, -MID_HALF_DEG, MID_HALF_DEG, SIDE_MIN_DEG] {
        let rad = (deg - 90.0).to_radians();
        let p0 = Pos2::new(
            cx + rad.cos() * (min_r + 2.0),
            cy + rad.sin() * (min_r + 2.0),
        );
        let p1 = Pos2::new(cx + rad.cos() * max_r, cy + rad.sin() * max_r);
        paint_dashed_segment(painter, p0, p1, 2.0, 4.0, Stroke::new(1.0_f32, dash_col));
    }

    let anim_t = state.anim_t();
    let full_hover = hover_zone.is_some_and(|z| z != MonitorMode::Lr)
        && matches!(state.current_mode, MonitorMode::Lr | MonitorMode::Swap);
    let half_cols = (max_r / GRID_PITCH).floor().max(1.0) as i32;
    let max_rows = (max_r / GRID_PITCH).floor().max(1.0) as i32;
    let r_span = (max_r - min_r).max(1.0);

    for row in 1..=max_rows {
        let dy = (row as f32) * GRID_PITCH - 3.0;
        let py = cy - dy;
        for col in -half_cols..=half_cols {
            let dx = (col as f32) * GRID_PITCH;
            let dist = dx.hypot(dy);
            if dist < min_r || dist > max_r - 2.0 {
                continue;
            }
            let px = cx + dx;
            let deg = dx.atan2(dy.max(0.001)).to_degrees();
            let a_from = polar_cell_activation(deg, state.from_mode);
            let a_to = polar_cell_activation(deg, state.current_mode);
            let active = a_from + (a_to - a_from) * anim_t;
            let is_preview = hover_zone
                .is_some_and(|z| z != state.current_mode && polar_cell_activation(deg, z) > 0.5);
            let rx = (px - CELL_SIZE * 0.5).round();
            let ry = (py - CELL_SIZE * 0.5).round();
            let r_norm = ((dist - min_r) / r_span).clamp(0.0, 1.0);
            let spec = classify_polar_cell(active, is_preview, full_hover, deg, r_norm, state);
            let cell_rect = Rect::from_min_size(
                Pos2::new(rx + spec.inset, ry + spec.inset),
                Vec2::splat(spec.size),
            );
            painter.rect_filled(cell_rect, Rounding::same(spec.corner_r), spec.color);
        }
    }

    if state.current_mode == MonitorMode::Swap {
        paint_swap_arc(painter, cx, cy, max_r);
    }

    paint_listener_hub(painter, cx, cy, state.current_mode, hover_zone);
}

struct CellStyle {
    color: Color32,
    size: f32,
    corner_r: f32,
    inset: f32,
}

fn classify_polar_cell(
    active: f32,
    is_preview: bool,
    full_hover: bool,
    deg: f32,
    r_norm: f32,
    state: &PolarStageState,
) -> CellStyle {
    let bright = CellStyle {
        color: PHOSPHOR_BRIGHT,
        size: CELL_SIZE,
        corner_r: CELL_CORNER_R,
        inset: 0.0,
    };
    let mid = CellStyle {
        color: with_alpha(PHOSPHOR_ACCENT, 189),
        size: CELL_SIZE,
        corner_r: CELL_CORNER_R,
        inset: 0.0,
    };
    let hover = CellStyle {
        color: with_alpha(PHOSPHOR_ACCENT, 107),
        size: CELL_SIZE,
        corner_r: CELL_CORNER_R,
        inset: 0.0,
    };
    let soft = CellStyle {
        color: with_alpha(PHOSPHOR_ACCENT, 61),
        size: CELL_SIZE - 0.4,
        corner_r: 1.5,
        inset: 0.2,
    };
    let dim = CellStyle {
        color: with_alpha(DOT_TINT_RGB, 31),
        size: CELL_SIZE - 1.0,
        corner_r: 1.4,
        inset: 0.5,
    };

    if active >= 0.72 {
        if full_hover {
            if is_preview {
                return bright;
            }
            return hover;
        }
        if state.env_blend > 0.02 {
            let env = directional_envelope(
                deg,
                state.current_mode,
                state.env_l,
                state.env_r,
                state.env_m,
                state.env_s,
            );
            let reach = (1.0 - state.env_blend) + state.env_blend * (0.08 + 0.92 * env);
            if r_norm <= reach {
                let near_wavefront =
                    r_norm >= (reach - 0.18).max(0.0) || (env > 0.08 && r_norm < 0.20);
                if near_wavefront {
                    return bright;
                }
                return mid;
            }
            return soft;
        }
        let is_resting_bright = matches!(state.current_mode, MonitorMode::Mid | MonitorMode::Side)
            || r_norm > 0.68
            || r_norm < 0.24;
        if is_resting_bright {
            return bright;
        }
        return mid;
    }
    if active > 0.2 || is_preview {
        return hover;
    }
    dim
}

fn paint_listener_hub(
    painter: &Painter,
    cx: f32,
    cy: f32,
    current_mode: MonitorMode,
    hover_zone: Option<MonitorMode>,
) {
    let hub_hovered = hover_zone == Some(MonitorMode::Lr);
    let hub_lit = matches!(current_mode, MonitorMode::Lr | MonitorMode::Swap) || hub_hovered;
    let hub_center = Pos2::new(cx, cy);
    let hub_clip = Rect::from_min_max(
        Pos2::new(cx - HUB_RADIUS - 2.0, cy - HUB_RADIUS - 2.0),
        Pos2::new(cx + HUB_RADIUS + 2.0, cy + 1.0),
    );
    let hub_painter = painter.with_clip_rect(hub_clip);
    hub_painter.circle_filled(hub_center, HUB_RADIUS, HUB_FILL);
    let stroke_col = if hub_lit {
        PHOSPHOR_BRIGHT
    } else {
        with_alpha(DOT_TINT_RGB, 92)
    };
    paint_semicircle_arc(
        &hub_painter,
        hub_center,
        HUB_RADIUS,
        Stroke::new(1.5_f32, stroke_col),
    );
    let pip_col = if hub_lit {
        PHOSPHOR_BRIGHT
    } else {
        with_alpha(DOT_TINT_RGB, 133)
    };
    let pip_rect = Rect::from_min_size(
        Pos2::new((cx - 2.0).round(), (cy - 6.0).round()),
        Vec2::splat(4.0),
    );
    hub_painter.rect_filled(pip_rect, Rounding::ZERO, pip_col);
}

fn paint_swap_arc(painter: &Painter, cx: f32, cy: f32, max_r: f32) {
    let steps = 22_usize;
    let left_x = cx - max_r * 0.76;
    let right_x = cx + max_r * 0.76;
    let base_y = cy - 8.0;
    let ctrl_y = cy - max_r * 0.94;
    let p_start = Pos2::new(left_x, base_y);
    let p_ctrl = Pos2::new(cx, ctrl_y);
    let p_end = Pos2::new(right_x, base_y);
    let stroke = Stroke::new(1.6_f32, with_alpha(ACCENT_GLOW_RGB, 219));
    for i in (0..steps).step_by(2) {
        let t0 = (i as f32) / (steps as f32);
        let t1 = ((i + 1) as f32) / (steps as f32);
        let a = quad_bezier(p_start, p_ctrl, p_end, t0);
        let b = quad_bezier(p_start, p_ctrl, p_end, t1);
        painter.line_segment([a, b], stroke);
    }
    painter.add(Shape::convex_polygon(
        vec![
            Pos2::new(left_x - 2.0, base_y + 1.0),
            Pos2::new(left_x + 5.0, base_y - 2.0),
            Pos2::new(left_x + 1.0, base_y - 6.0),
        ],
        PHOSPHOR_BRIGHT,
        Stroke::NONE,
    ));
    painter.add(Shape::convex_polygon(
        vec![
            Pos2::new(right_x + 2.0, base_y + 1.0),
            Pos2::new(right_x - 5.0, base_y - 2.0),
            Pos2::new(right_x - 1.0, base_y - 6.0),
        ],
        PHOSPHOR_BRIGHT,
        Stroke::NONE,
    ));
}

fn quad_bezier(p0: Pos2, p1: Pos2, p2: Pos2, t: f32) -> Pos2 {
    let inv = 1.0 - t;
    Pos2::new(
        inv * inv * p0.x + 2.0 * inv * t * p1.x + t * t * p2.x,
        inv * inv * p0.y + 2.0 * inv * t * p1.y + t * t * p2.y,
    )
}

fn paint_semicircle_arc(painter: &Painter, center: Pos2, radius: f32, stroke: Stroke) {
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

fn polar_geometry(rect: Rect) -> (f32, f32, f32, f32) {
    let cx = rect.center().x;
    let cy = rect.bottom() - 8.0;
    let top_clear = rect.top() + 28.0;
    let max_r = ((rect.width() * 0.5 - 12.0).min(cy - top_clear)).max(44.0);
    let min_r = 20.0_f32.min(max_r * 0.20);
    (cx, cy, max_r, min_r)
}

fn hit_polar_zone(pos: Pos2, rect: Rect) -> Option<MonitorMode> {
    let (cx, cy, max_r, min_r) = polar_geometry(rect);
    let dx = pos.x - cx;
    let dy = cy - pos.y;
    if dy < -10.0 {
        return None;
    }
    let dist = dx.hypot(dy.max(0.0));
    if dist > max_r + 10.0 {
        return None;
    }
    if dist < min_r {
        return Some(MonitorMode::Lr);
    }
    let deg = dx.atan2(dy.max(0.001)).to_degrees();
    let abs_deg = deg.abs();
    if abs_deg <= MID_HALF_DEG {
        Some(MonitorMode::Mid)
    } else if abs_deg >= SIDE_MIN_DEG {
        Some(MonitorMode::Side)
    } else if deg < 0.0 {
        Some(MonitorMode::Left)
    } else {
        Some(MonitorMode::Right)
    }
}

fn polar_cell_activation(deg: f32, mode: MonitorMode) -> f32 {
    let abs_deg = deg.abs();
    match mode {
        MonitorMode::Lr | MonitorMode::Swap => 1.0,
        MonitorMode::Mid => {
            if abs_deg <= MID_HALF_DEG {
                1.0
            } else {
                0.0
            }
        }
        MonitorMode::Side => {
            if abs_deg >= SIDE_MIN_DEG {
                1.0
            } else {
                0.0
            }
        }
        MonitorMode::Left => {
            if deg <= -8.0 {
                1.0
            } else {
                0.0
            }
        }
        MonitorMode::Right => {
            if deg >= 8.0 {
                1.0
            } else {
                0.0
            }
        }
    }
}

pub fn directional_envelope(
    deg: f32,
    mode: MonitorMode,
    env_l: f32,
    env_r: f32,
    env_m: f32,
    env_s: f32,
) -> f32 {
    let l = sanitize_unit(env_l);
    let r = sanitize_unit(env_r);
    let m = sanitize_unit(env_m);
    let s = sanitize_unit(env_s);
    match mode {
        MonitorMode::Mid => m,
        MonitorMode::Side => s,
        MonitorMode::Left => l,
        MonitorMode::Right => r,
        MonitorMode::Lr | MonitorMode::Swap => {
            let (left_e, right_e) = if mode == MonitorMode::Swap {
                (r, l)
            } else {
                (l, r)
            };
            let rad = deg.to_radians();
            let c = rad.cos();
            let sn = rad.sin();
            let ms_env = m * (c * c) + s * (sn * sn);
            let lr_max = left_e.max(right_e);
            let lr_pan = if lr_max > 1e-4 {
                let u = ((deg + 90.0) / 180.0).clamp(0.0, 1.0);
                ((left_e * (1.0 - u) + right_e * u) / lr_max).clamp(0.0, 1.0)
            } else {
                1.0
            };
            let quad_lobe = (2.0 * rad).sin().powi(2);
            let lateral_boost = if deg < 0.0 {
                (left_e - right_e).max(0.0) * 0.38 * quad_lobe
            } else {
                (right_e - left_e).max(0.0) * 0.38 * quad_lobe
            };
            (ms_env * lr_pan + lateral_boost).clamp(0.0, 1.0)
        }
    }
}

fn sanitize_unit(v: f32) -> f32 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn mode_readout(mode: MonitorMode) -> &'static str {
    match mode {
        MonitorMode::Lr => "STEREO",
        MonitorMode::Swap => "SWAPPED",
        MonitorMode::Left => "LEFT",
        MonitorMode::Right => "RIGHT",
        MonitorMode::Mid => "MID",
        MonitorMode::Side => "SIDE",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directional_envelope_distinguishes_mono_antiphase_and_pan() {
        let mono_mid = directional_envelope(0.0, MonitorMode::Lr, 0.8, 0.8, 0.8, 0.0);
        let mono_side = directional_envelope(85.0, MonitorMode::Lr, 0.8, 0.8, 0.8, 0.0);
        assert!(mono_mid > 0.75);
        assert!(mono_side < 0.05);

        let inv_mid = directional_envelope(0.0, MonitorMode::Lr, 0.8, 0.8, 0.0, 0.8);
        let inv_side = directional_envelope(85.0, MonitorMode::Lr, 0.8, 0.8, 0.0, 0.8);
        assert!(inv_mid < 0.05);
        assert!(inv_side > 0.75);

        let left_only_l = directional_envelope(-45.0, MonitorMode::Lr, 0.8, 0.0, 0.65, 0.65);
        let left_only_r = directional_envelope(45.0, MonitorMode::Lr, 0.8, 0.0, 0.65, 0.65);
        assert!(left_only_l > 0.7);
        assert!(left_only_r < 0.25);

        let swapped_l = directional_envelope(-45.0, MonitorMode::Swap, 0.8, 0.0, 0.65, 0.65);
        let swapped_r = directional_envelope(45.0, MonitorMode::Swap, 0.8, 0.0, 0.65, 0.65);
        assert!(swapped_r > 0.7);
        assert!(swapped_l < 0.25);

        assert!(
            (directional_envelope(0.0, MonitorMode::Mid, 0.8, 0.8, 0.0, 0.8) - 0.0).abs() < 1e-5
        );
        assert!(
            (directional_envelope(80.0, MonitorMode::Side, 0.8, 0.8, 0.8, 0.0) - 0.0).abs() < 1e-5
        );
    }
}
