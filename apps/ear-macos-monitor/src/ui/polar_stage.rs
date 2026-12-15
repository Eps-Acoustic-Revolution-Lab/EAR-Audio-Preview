use egui::epaint::Mesh;
use egui::{Color32, Painter, Pos2, Rect, Rounding, Sense, Shape, Stroke, Ui, Vec2};

use crate::metering::TelemetrySnapshot;
use crate::monitor_dsp::MonitorMode;
use crate::ui::pixel_canvas::{paint_dashed_segment, push_solid_quad, PixelRipple};
use crate::ui::pixel_icons::{icon_button, PixelIcon};
use crate::ui::pixel_theme::{
    ease_out_cubic, exp_approach, paint_hardware_well, status_readout_plate, with_alpha, FONT_BODY,
    PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_MD, SURFACE_0, TEXT_SECONDARY,
};

const MID_HALF_DEG: f32 = 18.0;
const SIDE_MIN_DEG: f32 = 56.0;
const ANIM_DURATION_SEC: f32 = 0.16;
const HUB_RADIUS: f32 = 10.5;

pub struct PolarStageState {
    from_mode: MonitorMode,
    current_mode: MonitorMode,
    anim_elapsed: f32,
    env_l: f32,
    env_r: f32,
    env_blend: f32,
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
            env_blend: 0.0,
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
        let target_l = db_to_env(snapshot.lr_meters[0].peak_db);
        let target_r = db_to_env(snapshot.lr_meters[1].peak_db);
        let tau_l = if target_l > self.env_l { 0.032 } else { 0.135 };
        let tau_r = if target_r > self.env_r { 0.032 } else { 0.135 };
        self.env_l = exp_approach(self.env_l, target_l, dt_sec, tau_l);
        self.env_r = exp_approach(self.env_r, target_r, dt_sec, tau_r);
        let active = if target_l > 0.02 || target_r > 0.02 {
            1.0
        } else {
            0.0
        };
        self.env_blend = exp_approach(self.env_blend, active, dt_sec, 0.14);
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
    let guide_col = with_alpha(PHOSPHOR_ACCENT, 36);
    let dash_col = with_alpha(PHOSPHOR_ACCENT, 40);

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
            Pos2::new((cx - max_r - 3.0).max(rect.left() + 6.0), cy),
            Pos2::new((cx + max_r + 3.0).min(rect.right() - 6.0), cy),
        ],
        Stroke::new(1.0_f32, guide_col),
    );

    for deg in [-SIDE_MIN_DEG, -MID_HALF_DEG, MID_HALF_DEG, SIDE_MIN_DEG] {
        let rad = (deg - 90.0).to_radians();
        let p0 = Pos2::new(
            cx + rad.cos() * (HUB_RADIUS + 1.5),
            cy + rad.sin() * (HUB_RADIUS + 1.5),
        );
        let p1 = Pos2::new(cx + rad.cos() * max_r, cy + rad.sin() * max_r);
        paint_dashed_segment(painter, p0, p1, 2.0, 4.0, Stroke::new(1.0_f32, dash_col));
    }

    let pitch = 5.8_f32;
    let cell_sz = 4.0_f32;
    let half_cell = cell_sz * 0.5;
    let half_diag = half_cell * std::f32::consts::SQRT_2;
    let inner_clip_r = HUB_RADIUS + half_diag + 1.0;
    let outer_clip_r = (max_r - half_diag - 0.5).max(inner_clip_r + 2.0);
    let dy_start = half_cell + 1.2;
    let max_rows = ((outer_clip_r - dy_start) / pitch).floor().max(0.0) as i32;
    let half_cols = (outer_clip_r / pitch).floor().max(0.0) as i32;
    let anim_t = state.anim_t();
    let full_hover = hover_zone.is_some_and(|z| z != MonitorMode::Lr)
        && matches!(state.current_mode, MonitorMode::Lr | MonitorMode::Swap);

    let dome_clip = Rect::from_min_max(
        Pos2::new(cx - max_r, cy - max_r),
        Pos2::new(cx + max_r, cy - 0.5),
    );
    let dome_painter = painter.with_clip_rect(dome_clip);
    let mut dot_mesh = Mesh::default();
    let est = ((max_rows + 1) * (half_cols * 2 + 1)).max(1) as usize;
    dot_mesh.vertices.reserve(est * 3);
    dot_mesh.indices.reserve(est * 4);

    for r in 0..=max_rows {
        let dy = dy_start + (r as f32) * pitch;
        let py = cy - dy;
        for c in -half_cols..=half_cols {
            let dx = (c as f32) * pitch;
            let dist = dx.hypot(dy);
            if dist < inner_clip_r || dist > outer_clip_r {
                continue;
            }
            let px = cx + dx;
            let deg = dx.atan2(dy.max(0.001)).to_degrees();
            let a_from = polar_cell_activation(deg, state.from_mode);
            let a_to = polar_cell_activation(deg, state.current_mode);
            let active = a_from + (a_to - a_from) * anim_t;
            let is_preview = hover_zone
                .is_some_and(|z| z != state.current_mode && polar_cell_activation(deg, z) > 0.5);
            let r_norm = ((dist - min_r) / (outer_clip_r - min_r).max(1.0)).clamp(0.0, 1.0);
            let (color, sz) =
                classify_polar_cell(active, is_preview, full_hover, deg, r_norm, cell_sz, state);
            let cell_rect =
                Rect::from_center_size(Pos2::new(px.round(), py.round()), Vec2::splat(sz));
            push_solid_quad(&mut dot_mesh, cell_rect, color);
        }
    }
    if !dot_mesh.indices.is_empty() {
        dome_painter.add(Shape::mesh(dot_mesh));
    }

    if state.current_mode == MonitorMode::Swap {
        paint_swap_arc(&dome_painter, cx, cy, max_r);
    }

    let hub_hovered = hover_zone == Some(MonitorMode::Lr);
    let hub_lit = matches!(state.current_mode, MonitorMode::Lr | MonitorMode::Swap) || hub_hovered;
    let hub_center = Pos2::new(cx, cy);
    let hub_clip = Rect::from_min_max(
        Pos2::new(cx - HUB_RADIUS - 2.0, cy - HUB_RADIUS - 2.0),
        Pos2::new(cx + HUB_RADIUS + 2.0, cy + 1.0),
    );
    let hub_painter = painter.with_clip_rect(hub_clip);
    hub_painter.circle_filled(hub_center, HUB_RADIUS, SURFACE_0);
    let hub_stroke = if hub_lit {
        PHOSPHOR_BRIGHT
    } else {
        with_alpha(PHOSPHOR_ACCENT, 95)
    };
    paint_semicircle_arc(
        &hub_painter,
        hub_center,
        HUB_RADIUS,
        Stroke::new(1.4_f32, hub_stroke),
    );
    let pip_rect = Rect::from_min_size(
        Pos2::new((cx - 2.0).round(), (cy - 6.0).round()),
        Vec2::splat(4.0),
    );
    hub_painter.rect_filled(pip_rect, Rounding::same(0.8), hub_stroke);
}

fn classify_polar_cell(
    active: f32,
    is_preview: bool,
    full_hover: bool,
    deg: f32,
    r_norm: f32,
    cell_sz: f32,
    state: &PolarStageState,
) -> (Color32, f32) {
    if active >= 0.72 {
        if full_hover {
            if is_preview {
                return (PHOSPHOR_BRIGHT, cell_sz);
            }
            return (with_alpha(PHOSPHOR_ACCENT, 108), cell_sz);
        }
        if state.env_blend > 0.02 {
            let env = directional_envelope(deg, state.current_mode, state.env_l, state.env_r);
            let reach = (1.0 - state.env_blend) + state.env_blend * (0.28 + 0.72 * env);
            if r_norm <= reach {
                if r_norm >= (reach - 0.18).max(0.0) || r_norm < 0.22 {
                    return (PHOSPHOR_BRIGHT, cell_sz);
                }
                return (with_alpha(PHOSPHOR_ACCENT, 192), cell_sz);
            }
            return (with_alpha(PHOSPHOR_ACCENT, 58), cell_sz - 0.4);
        }
        let bright = matches!(state.current_mode, MonitorMode::Mid | MonitorMode::Side)
            || r_norm > 0.68
            || r_norm < 0.24;
        if bright {
            return (PHOSPHOR_BRIGHT, cell_sz);
        }
        return (with_alpha(PHOSPHOR_ACCENT, 190), cell_sz);
    }
    if active > 0.2 || is_preview {
        return (with_alpha(PHOSPHOR_ACCENT, 112), cell_sz);
    }
    (with_alpha(PHOSPHOR_ACCENT, 34), cell_sz - 0.6)
}

fn paint_swap_arc(painter: &Painter, cx: f32, cy: f32, max_r: f32) {
    let steps = 16_usize;
    let left_x = cx - max_r * 0.72;
    let right_x = cx + max_r * 0.72;
    let base_y = cy - 7.0;
    let ctrl_y = cy - max_r * 0.88;
    let stroke = Stroke::new(1.5_f32, with_alpha(PHOSPHOR_BRIGHT, 220));
    for i in (0..steps).step_by(2) {
        let t0 = (i as f32) / (steps as f32);
        let t1 = ((i + 1) as f32) / (steps as f32);
        let p0 = quad_bezier(
            Pos2::new(left_x, base_y),
            Pos2::new(cx, ctrl_y),
            Pos2::new(right_x, base_y),
            t0,
        );
        let p1 = quad_bezier(
            Pos2::new(left_x, base_y),
            Pos2::new(cx, ctrl_y),
            Pos2::new(right_x, base_y),
            t1,
        );
        painter.line_segment([p0, p1], stroke);
    }
    painter.rect_filled(
        Rect::from_center_size(Pos2::new(left_x, base_y), Vec2::splat(4.5)),
        Rounding::same(1.0),
        PHOSPHOR_BRIGHT,
    );
    painter.rect_filled(
        Rect::from_center_size(Pos2::new(right_x, base_y), Vec2::splat(4.5)),
        Rounding::same(1.0),
        PHOSPHOR_BRIGHT,
    );
}

fn quad_bezier(p0: Pos2, p1: Pos2, p2: Pos2, t: f32) -> Pos2 {
    let inv = 1.0 - t;
    Pos2::new(
        inv * inv * p0.x + 2.0 * inv * t * p1.x + t * t * p2.x,
        inv * inv * p0.y + 2.0 * inv * t * p1.y + t * t * p2.y,
    )
}

fn paint_semicircle_arc(painter: &Painter, center: Pos2, radius: f32, stroke: Stroke) {
    let steps = 40_usize;
    let mut prev = Pos2::new(center.x - radius, center.y);
    for step in 1..=steps {
        let angle = std::f32::consts::PI * (1.0 + (step as f32) / (steps as f32));
        let cur = Pos2::new(
            center.x + angle.cos() * radius,
            center.y + angle.sin() * radius,
        );
        painter.line_segment([prev, cur], stroke);
        prev = cur;
    }
}

fn polar_geometry(rect: Rect) -> (f32, f32, f32, f32) {
    let cx = rect.center().x;
    let cy = rect.bottom() - 8.0;
    let top_clear = rect.top() + 30.0;
    let max_r = ((rect.width() * 0.5 - 12.0).min(cy - top_clear)).max(38.0);
    let min_r = (HUB_RADIUS + 4.0).min(max_r * 0.25);
    (cx, cy, max_r, min_r)
}

fn hit_polar_zone(pos: Pos2, rect: Rect) -> Option<MonitorMode> {
    let (cx, cy, max_r, min_r) = polar_geometry(rect);
    let dx = pos.x - cx;
    let dy = cy - pos.y;
    if dy < -8.0 {
        return None;
    }
    let dist = dx.hypot(dy.max(0.0));
    if dist > max_r + 8.0 {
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

fn directional_envelope(deg: f32, mode: MonitorMode, env_l: f32, env_r: f32) -> f32 {
    match mode {
        MonitorMode::Mid => (env_l + env_r) * 0.5,
        MonitorMode::Side => env_l.max(env_r),
        MonitorMode::Left => env_l,
        MonitorMode::Right => env_r,
        MonitorMode::Swap => {
            let u = ((deg + 90.0) / 180.0).clamp(0.0, 1.0);
            env_r * (1.0 - u) + env_l * u
        }
        MonitorMode::Lr => {
            let u = ((deg + 90.0) / 180.0).clamp(0.0, 1.0);
            env_l * (1.0 - u) + env_r * u
        }
    }
}

fn db_to_env(db: f32) -> f32 {
    ((db + 54.0) / 54.0).clamp(0.0, 1.0)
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
