use egui::epaint::{Mesh, Vertex};
use egui::{
    Align2, Color32, ColorImage, Context, FontId, Painter, Pos2, Rect, Rounding, Shape, Stroke,
    TextureHandle, TextureOptions, Vec2,
};

use crate::ui::pixel_theme::{
    ease_out_cubic, with_alpha, DOT_GRID_TINT, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, SURFACE_0,
};

pub struct DotMatrixTextures {
    backdrop_tile: TextureHandle,
    hatch_tile: TextureHandle,
}

impl DotMatrixTextures {
    pub fn load(ctx: &Context) -> Self {
        let backdrop_img = make_dot_tile(8, 2);
        let hatch_img = make_dot_tile(4, 2);
        let backdrop_tile = ctx.load_texture(
            "ear_dot_matrix_backdrop",
            backdrop_img,
            TextureOptions::NEAREST_REPEAT,
        );
        let hatch_tile = ctx.load_texture(
            "ear_dot_matrix_hatch",
            hatch_img,
            TextureOptions::NEAREST_REPEAT,
        );
        Self {
            backdrop_tile,
            hatch_tile,
        }
    }

    pub fn paint_backdrop(&self, painter: &Painter, rect: Rect) {
        self.paint_tiled(painter, &self.backdrop_tile, rect, 8.0, DOT_GRID_TINT);
    }

    pub fn paint_hatch(&self, painter: &Painter, rect: Rect, tint: Color32) {
        self.paint_tiled(painter, &self.hatch_tile, rect, 4.0, tint);
    }

    pub fn hatch_texture_id(&self) -> egui::TextureId {
        self.hatch_tile.id()
    }

    fn paint_tiled(
        &self,
        painter: &Painter,
        handle: &TextureHandle,
        rect: Rect,
        pitch: f32,
        tint: Color32,
    ) {
        if rect.width() <= 1.0 || rect.height() <= 1.0 {
            return;
        }
        let clipped = painter.with_clip_rect(rect);
        let u_max = (rect.width() / pitch).max(1.0);
        let v_max = (rect.height() / pitch).max(1.0);
        let uv = Rect::from_min_max(Pos2::ZERO, Pos2::new(u_max, v_max));
        clipped.image(handle.id(), rect, uv, tint);
    }
}

fn make_dot_tile(pitch: usize, dot: usize) -> ColorImage {
    let mut pixels = vec![Color32::TRANSPARENT; pitch * pitch];
    let offset = (pitch.saturating_sub(dot)) / 2;
    for row in offset..(offset + dot).min(pitch) {
        for col in offset..(offset + dot).min(pitch) {
            pixels[row * pitch + col] = Color32::WHITE;
        }
    }
    ColorImage {
        size: [pitch, pitch],
        pixels,
    }
}

pub fn push_solid_quad(mesh: &mut Mesh, rect: Rect, color: Color32) {
    let base = mesh.vertices.len() as u32;
    mesh.vertices.push(Vertex {
        pos: rect.left_top(),
        uv: egui::epaint::WHITE_UV,
        color,
    });
    mesh.vertices.push(Vertex {
        pos: rect.right_top(),
        uv: egui::epaint::WHITE_UV,
        color,
    });
    mesh.vertices.push(Vertex {
        pos: rect.right_bottom(),
        uv: egui::epaint::WHITE_UV,
        color,
    });
    mesh.vertices.push(Vertex {
        pos: rect.left_bottom(),
        uv: egui::epaint::WHITE_UV,
        color,
    });
    mesh.indices
        .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
}

pub fn push_segment_quad(mesh: &mut Mesh, a: Pos2, b: Pos2, half_w: f32, color: Color32) {
    let delta = b - a;
    let len = delta.length();
    if len <= 1e-4 {
        return;
    }
    let normal = Vec2::new(-delta.y / len, delta.x / len) * half_w;
    let base = mesh.vertices.len() as u32;
    mesh.vertices.push(Vertex {
        pos: a + normal,
        uv: egui::epaint::WHITE_UV,
        color,
    });
    mesh.vertices.push(Vertex {
        pos: a - normal,
        uv: egui::epaint::WHITE_UV,
        color,
    });
    mesh.vertices.push(Vertex {
        pos: b - normal,
        uv: egui::epaint::WHITE_UV,
        color,
    });
    mesh.vertices.push(Vertex {
        pos: b + normal,
        uv: egui::epaint::WHITE_UV,
        color,
    });
    mesh.indices
        .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
}

pub fn paint_polyline_mesh(painter: &Painter, points: &[Pos2], width: f32, color: Color32) {
    if points.len() < 2 {
        return;
    }
    let segs = points.len() - 1;
    let mut mesh = Mesh::default();
    mesh.vertices.reserve(segs * 4);
    mesh.indices.reserve(segs * 6);
    let half_w = (width * 0.5).max(0.5);
    for pair in points.windows(2) {
        push_segment_quad(&mut mesh, pair[0], pair[1], half_w, color);
    }
    if !mesh.indices.is_empty() {
        painter.add(Shape::mesh(mesh));
    }
}

pub struct UiScratchBuffers {
    pub spectrum_main: Vec<Pos2>,
    pub spectrum_peak: Vec<Pos2>,
    pub loudness_m: Vec<Pos2>,
    pub loudness_s: Vec<Pos2>,
    pub corr_pos: Vec<Pos2>,
    pub corr_neg: Vec<Pos2>,
    pub shapes: Vec<Shape>,
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
}

impl Default for UiScratchBuffers {
    fn default() -> Self {
        Self {
            spectrum_main: Vec::with_capacity(256),
            spectrum_peak: Vec::with_capacity(256),
            loudness_m: Vec::with_capacity(256),
            loudness_s: Vec::with_capacity(256),
            corr_pos: Vec::with_capacity(256),
            corr_neg: Vec::with_capacity(256),
            shapes: Vec::with_capacity(256),
            vertices: Vec::with_capacity(256),
            indices: Vec::with_capacity(768),
        }
    }
}

impl UiScratchBuffers {
    pub fn paint_area_mesh(
        &mut self,
        painter: &Painter,
        points: &[Pos2],
        baseline_y: f32,
        curve_color: Color32,
        baseline_color: Color32,
    ) {
        if points.len() < 2 {
            return;
        }
        let mut mesh = Mesh::default();
        mesh.vertices.reserve(points.len() * 2);
        mesh.indices.reserve((points.len() - 1) * 6);
        for (idx, &pt) in points.iter().enumerate() {
            mesh.vertices.push(Vertex {
                pos: pt,
                uv: egui::epaint::WHITE_UV,
                color: curve_color,
            });
            mesh.vertices.push(Vertex {
                pos: Pos2::new(pt.x, baseline_y),
                uv: egui::epaint::WHITE_UV,
                color: baseline_color,
            });
            if idx + 1 < points.len() {
                let base = (idx * 2) as u32;
                mesh.indices.extend_from_slice(&[
                    base,
                    base + 1,
                    base + 2,
                    base + 1,
                    base + 3,
                    base + 2,
                ]);
            }
        }
        painter.add(Shape::mesh(mesh));
    }

    pub fn paint_hatched_area_mesh(
        &mut self,
        painter: &Painter,
        points: &[Pos2],
        plot: Rect,
        texture_id: egui::TextureId,
        tint: Color32,
    ) {
        self.paint_hatched_area_mesh_to_baseline(
            painter,
            points,
            plot,
            plot.bottom(),
            texture_id,
            tint,
        );
    }

    pub fn paint_hatched_area_mesh_to_baseline(
        &mut self,
        painter: &Painter,
        points: &[Pos2],
        plot: Rect,
        baseline_y: f32,
        texture_id: egui::TextureId,
        tint: Color32,
    ) {
        if points.len() < 2 {
            return;
        }
        let mut mesh = Mesh::with_texture(texture_id);
        mesh.vertices.reserve(points.len() * 2);
        mesh.indices.reserve((points.len() - 1) * 6);
        let inv_pitch = 1.0 / 4.0;
        let base_color = with_alpha(tint, tint.a() / 3);
        let v_base = (baseline_y - plot.top()) * inv_pitch;
        for (idx, &pt) in points.iter().enumerate() {
            let u = (pt.x - plot.left()) * inv_pitch;
            let v_pt = (pt.y - plot.top()) * inv_pitch;
            mesh.vertices.push(Vertex {
                pos: pt,
                uv: Pos2::new(u, v_pt),
                color: tint,
            });
            mesh.vertices.push(Vertex {
                pos: Pos2::new(pt.x, baseline_y),
                uv: Pos2::new(u, v_base),
                color: base_color,
            });
            if idx + 1 < points.len() {
                let base = (idx * 2) as u32;
                mesh.indices.extend_from_slice(&[
                    base,
                    base + 1,
                    base + 2,
                    base + 1,
                    base + 3,
                    base + 2,
                ]);
            }
        }
        painter.add(Shape::mesh(mesh));
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct PixelRipple {
    origin_norm: Pos2,
    elapsed_sec: f32,
    duration_sec: f32,
    active: bool,
}

impl PixelRipple {
    pub fn trigger(&mut self, rect: Rect, pos: Pos2) {
        let nx = ((pos.x - rect.left()) / rect.width().max(1.0)).clamp(0.0, 1.0);
        let ny = ((pos.y - rect.top()) / rect.height().max(1.0)).clamp(0.0, 1.0);
        self.origin_norm = Pos2::new(nx, ny);
        self.elapsed_sec = 0.0;
        self.duration_sec = 0.34;
        self.active = true;
    }

    pub fn advance(&mut self, dt_sec: f32) {
        if !self.active {
            return;
        }
        self.elapsed_sec += dt_sec.max(0.0);
        if self.elapsed_sec >= self.duration_sec {
            self.active = false;
        }
    }

    pub fn paint(&self, painter: &Painter, rect: Rect, corner_radius: f32) {
        if !self.active || self.duration_sec <= 0.0 {
            return;
        }
        let inner = rect.shrink(2.5);
        if inner.width() <= 4.0 || inner.height() <= 4.0 {
            return;
        }
        let t = (self.elapsed_sec / self.duration_sec).clamp(0.0, 1.0);
        let env = (std::f32::consts::PI * t).sin() * (1.0 - 0.25 * t);
        if env <= 0.02 {
            return;
        }
        let ox = inner.left() + self.origin_norm.x * inner.width();
        let oy = inner.top() + self.origin_norm.y * inner.height();
        let max_r = inner.width().hypot(inner.height()) * 0.52;
        let radius = max_r * ease_out_cubic(t);
        let ring_alpha = (env * 120.0) as u8;
        let segments = 24_usize;
        let clipped = painter.with_clip_rect(inner);
        let mut mesh = Mesh::default();
        mesh.vertices.reserve(segments * 4);
        mesh.indices.reserve(segments * 6);
        let eff_r = (corner_radius - 2.0).max(0.0);
        for step in 0..segments {
            let angle = (step as f32) * std::f32::consts::TAU / (segments as f32);
            let px = (ox + angle.cos() * radius).round();
            let py = (oy + angle.sin() * radius).round();
            let p = Pos2::new(px, py);
            if rounded_rect_contains(inner, eff_r, p) {
                let col = if step % 2 == 0 {
                    with_alpha(PHOSPHOR_BRIGHT, ring_alpha)
                } else {
                    with_alpha(PHOSPHOR_ACCENT, ring_alpha / 2)
                };
                push_solid_quad(&mut mesh, Rect::from_center_size(p, Vec2::splat(3.0)), col);
            }
        }
        if !mesh.indices.is_empty() {
            clipped.add(Shape::mesh(mesh));
        }
    }
}

pub fn rounded_rect_contains(rect: Rect, radius: f32, p: Pos2) -> bool {
    if !rect.contains(p) {
        return false;
    }
    let r = radius.clamp(0.0, rect.width().min(rect.height()) * 0.5);
    if r <= 0.5 {
        return true;
    }
    let dx = (rect.left() + r - p.x)
        .max(0.0)
        .max(p.x - (rect.right() - r));
    let dy = (rect.top() + r - p.y)
        .max(0.0)
        .max(p.y - (rect.bottom() - r));
    dx * dx + dy * dy <= r * r
}

pub fn paint_dashed_segment(
    painter: &Painter,
    a: Pos2,
    b: Pos2,
    dash: f32,
    gap: f32,
    stroke: Stroke,
) {
    let delta = b - a;
    let len = delta.length();
    if len <= 0.5 {
        return;
    }
    let dir = delta / len;
    let step = (dash + gap).max(2.0);
    let count = ((len / step).ceil() as usize).max(1);
    let mut mesh = Mesh::default();
    mesh.vertices.reserve(count * 4);
    mesh.indices.reserve(count * 6);
    let half_w = (stroke.width * 0.5).max(0.5);
    let mut dist = 0.0_f32;
    while dist < len {
        let end = (dist + dash).min(len);
        push_segment_quad(
            &mut mesh,
            a + dir * dist,
            a + dir * end,
            half_w,
            stroke.color,
        );
        dist += step;
    }
    if !mesh.indices.is_empty() {
        painter.add(Shape::mesh(mesh));
    }
}

pub fn paint_label_plate(
    painter: &Painter,
    pos: Pos2,
    align: Align2,
    text: &str,
    font_size: f32,
    color: Color32,
) {
    let galley = painter.layout_no_wrap(text.to_string(), FontId::monospace(font_size), color);
    let rect = align.anchor_size(pos, galley.size());
    let bg = rect.expand2(Vec2::new(3.5, 1.5));
    painter.rect_filled(bg, Rounding::same(2.0), with_alpha(SURFACE_0, 238));
    painter.galley(rect.min, galley, color);
}
