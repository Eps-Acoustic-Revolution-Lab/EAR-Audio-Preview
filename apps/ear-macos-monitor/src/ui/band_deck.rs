use egui::{
    Align2, Color32, FontId, Painter, Pos2, Rect, Rounding, Sense, Shape, Stroke, Ui, Vec2,
};

use crate::metering::{TelemetrySnapshot, SPECTRUM_BANDS};
use crate::monitor_dsp::{
    effective_band_mask, BAND_LABELS, DEFAULT_BAND_EDGES_HZ, FULL_BAND_MASK, MONITOR_BAND_COUNT,
};
use crate::ui::pixel_canvas::{paint_dashed_segment, PixelRipple};
use crate::ui::pixel_theme::{
    exp_approach, paint_hardware_well, segmented_pill, status_readout_plate, with_alpha, FONT_BODY,
    FONT_MICRO, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_MD, SIGNAL_RED, SURFACE_0, TEXT_FAINT,
    TEXT_SECONDARY,
};

const EDGE_MIN_HZ: f32 = 20.0;
const EDGE_MAX_HZ: f32 = 24_000.0;
const EDGE_TICK_LABELS: [&str; MONITOR_BAND_COUNT + 1] = ["20", "60", "240", "900", "5.0k", "24k"];

pub struct BandDeckState {
    band_anim: [f32; MONITOR_BAND_COUNT],
    spec_smooth: [f32; SPECTRUM_BANDS],
    spec_blend: f32,
    ripple: PixelRipple,
}

impl Default for BandDeckState {
    fn default() -> Self {
        Self {
            band_anim: [1.0; MONITOR_BAND_COUNT],
            spec_smooth: [0.0; SPECTRUM_BANDS],
            spec_blend: 0.0,
            ripple: PixelRipple::default(),
        }
    }
}

impl BandDeckState {
    pub fn advance(
        &mut self,
        dt_sec: f32,
        solo_mask: u8,
        mute_mask: u8,
        snapshot: &TelemetrySnapshot,
    ) {
        let eff = effective_band_mask(solo_mask, mute_mask);
        for (idx, anim) in self.band_anim.iter_mut().enumerate() {
            let target = if (eff & (1_u8 << idx)) != 0 { 1.0 } else { 0.0 };
            *anim = exp_approach(*anim, target, dt_sec, 0.055);
        }
        let mut max_norm = 0.0_f32;
        for idx in 0..SPECTRUM_BANDS {
            let norm = ((snapshot.spectrum_db[idx] + 84.0) / 84.0).clamp(0.0, 1.0);
            if norm > max_norm {
                max_norm = norm;
            }
            let tau = if norm > self.spec_smooth[idx] {
                0.026
            } else {
                0.12
            };
            self.spec_smooth[idx] = exp_approach(self.spec_smooth[idx], norm, dt_sec, tau);
        }
        let target_blend = if max_norm > 0.05 { 1.0 } else { 0.0 };
        self.spec_blend = exp_approach(self.spec_blend, target_blend, dt_sec, 0.12);
        self.ripple.advance(dt_sec);
    }
}

pub fn render_band_deck(
    ui: &mut Ui,
    solo_mask: &mut u8,
    mute_mask: &mut u8,
    state: &mut BandDeckState,
    snapshot: &TelemetrySnapshot,
    desired_size: Vec2,
) -> bool {
    let mut changed = false;
    let pad_w = desired_size.x.max(240.0);
    let pad_h = desired_size.y.max(106.0);
    let (rect, response) = ui.allocate_exact_size(Vec2::new(pad_w, pad_h), Sense::click());

    let plot = band_plot_rect(rect);
    let hover_band = response.hover_pos().and_then(|pos| band_at_pos(pos, plot));

    if response.clicked() {
        if let Some(pos) = response.interact_pointer_pos() {
            if let Some(idx) = band_at_pos(pos, plot) {
                let bit = 1_u8 << idx;
                let shift = ui.input(|i| i.modifiers.shift);
                if shift {
                    *mute_mask ^= bit;
                } else {
                    let eff = effective_band_mask(*solo_mask, *mute_mask);
                    if eff == FULL_BAND_MASK {
                        *solo_mask = bit;
                        *mute_mask = 0;
                    } else {
                        *solo_mask ^= bit;
                        *mute_mask &= !bit;
                        if (*solo_mask & FULL_BAND_MASK) == FULL_BAND_MASK {
                            *solo_mask = 0;
                        }
                    }
                }
                state.ripple.trigger(rect, pos);
                changed = true;
            }
        }
    }
    if response.secondary_clicked() {
        if let Some(pos) = response.interact_pointer_pos() {
            if let Some(idx) = band_at_pos(pos, plot) {
                let bit = 1_u8 << idx;
                *mute_mask ^= bit;
                state.ripple.trigger(rect, pos);
                changed = true;
            }
        }
    }

    let eff = effective_band_mask(*solo_mask, *mute_mask);
    let is_full = eff == FULL_BAND_MASK;

    let painter = ui.painter_at(rect);
    paint_hardware_well(&painter, rect, RADIUS_MD);
    paint_band_canvas(
        &painter, rect, plot, *mute_mask, hover_band, state, snapshot,
    );
    state.ripple.paint(&painter, rect);

    painter.text(
        Pos2::new(rect.left() + 9.0, rect.top() + 8.0),
        Align2::LEFT_TOP,
        "Bandpass & Crossovers",
        FontId::proportional(FONT_BODY),
        TEXT_SECONDARY,
    );

    let readout = match hover_band {
        Some(idx) => BAND_LABELS[idx].to_string(),
        None => band_summary_label(eff),
    };
    let controls_rect = Rect::from_min_max(
        Pos2::new(rect.right() - 184.0, rect.top() + 5.0),
        Pos2::new(rect.right() - 6.0, rect.top() + 25.0),
    );
    ui.allocate_new_ui(egui::UiBuilder::new().max_rect(controls_rect), |ui| {
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if segmented_pill(ui, "RESET", !is_full).clicked() && !is_full {
                *solo_mask = 0;
                *mute_mask = 0;
                changed = true;
            }
            status_readout_plate(ui, &readout, !is_full, hover_band.is_some());
        });
    });

    changed
}

fn band_plot_rect(rect: Rect) -> Rect {
    Rect::from_min_max(
        Pos2::new(rect.left() + 12.0, rect.top() + 40.0),
        Pos2::new(rect.right() - 12.0, rect.bottom() - 20.0),
    )
}

fn paint_band_canvas(
    painter: &Painter,
    rect: Rect,
    plot: Rect,
    mute_mask: u8,
    hover_band: Option<usize>,
    state: &BandDeckState,
    snapshot: &TelemetrySnapshot,
) {
    if plot.width() < 40.0 || plot.height() < 24.0 {
        return;
    }
    let baseline_col = with_alpha(PHOSPHOR_ACCENT, 40);
    painter.line_segment(
        [
            Pos2::new(plot.left(), plot.bottom() + 0.5),
            Pos2::new(plot.right(), plot.bottom() + 0.5),
        ],
        Stroke::new(1.0_f32, baseline_col),
    );

    for idx in 0..MONITOR_BAND_COUNT {
        let x0 = freq_to_x(DEFAULT_BAND_EDGES_HZ[idx] as f32, plot);
        let x1 = freq_to_x(DEFAULT_BAND_EDGES_HZ[idx + 1] as f32, plot);
        let lit = state.band_anim[idx];
        let muted = (mute_mask & (1_u8 << idx)) != 0;
        let hovered = hover_band == Some(idx);
        paint_single_band(painter, plot, x0, x1, lit, muted, hovered, state, snapshot);
    }

    for (idx, &hz) in DEFAULT_BAND_EDGES_HZ.iter().enumerate() {
        let x = freq_to_x(hz as f32, plot).round();
        paint_dashed_segment(
            painter,
            Pos2::new(x, plot.top() - 4.0),
            Pos2::new(x, plot.bottom() + 1.0),
            2.0,
            3.0,
            Stroke::new(1.0_f32, with_alpha(PHOSPHOR_ACCENT, 52)),
        );
        let handle = Rect::from_center_size(Pos2::new(x, plot.top() - 6.0), Vec2::splat(5.5));
        painter.rect(
            handle,
            Rounding::same(1.5),
            SURFACE_0,
            Stroke::new(1.1_f32, PHOSPHOR_ACCENT),
        );
        let align = if idx == 0 {
            Align2::LEFT_TOP
        } else if idx == MONITOR_BAND_COUNT {
            Align2::RIGHT_TOP
        } else {
            Align2::CENTER_TOP
        };
        painter.text(
            Pos2::new(x, plot.bottom() + 4.0),
            align,
            EDGE_TICK_LABELS[idx],
            FontId::monospace(FONT_MICRO),
            TEXT_FAINT,
        );
    }
    let _ = rect;
}

#[allow(clippy::too_many_arguments)]
fn paint_single_band(
    painter: &Painter,
    plot: Rect,
    x0: f32,
    x1: f32,
    lit: f32,
    muted: bool,
    hovered: bool,
    state: &BandDeckState,
    snapshot: &TelemetrySnapshot,
) {
    let span = (x1 - x0).max(4.0);
    let skirt = (span * 0.22).min(9.0);
    let cur_top = plot.bottom() - (plot.height() * (0.16 + 0.84 * lit)).max(8.0);
    let cur_h = (plot.bottom() - cur_top).max(1.0);

    let p0 = Pos2::new(x0 + 1.0, plot.bottom());
    let p1 = Pos2::new(x0 + skirt, cur_top);
    let p2 = Pos2::new(x1 - skirt, cur_top);
    let p3 = Pos2::new(x1 - 1.0, plot.bottom());

    let fill_alpha = if hovered {
        (16.0 + lit * 26.0) as u8
    } else {
        (8.0 + lit * 18.0) as u8
    };
    let fill_color = if muted {
        with_alpha(SIGNAL_RED, 16)
    } else {
        with_alpha(PHOSPHOR_ACCENT, fill_alpha)
    };
    painter.add(Shape::convex_polygon(
        vec![p0, p1, p2, p3],
        fill_color,
        Stroke::NONE,
    ));

    paint_band_matrix_cells(
        painter, plot, x0, x1, skirt, cur_top, cur_h, lit, muted, hovered, state, snapshot,
    );

    if lit > 0.35 {
        let crest_col = if hovered {
            PHOSPHOR_BRIGHT
        } else {
            with_alpha(PHOSPHOR_BRIGHT, (115.0 + 115.0 * lit) as u8)
        };
        let stroke = Stroke::new(if hovered { 1.7_f32 } else { 1.3_f32 }, crest_col);
        painter.line_segment([p0, p1], stroke);
        painter.line_segment([p1, p2], stroke);
        painter.line_segment([p2, p3], stroke);
    } else {
        let skirt_col = if muted {
            with_alpha(SIGNAL_RED, 150)
        } else if hovered {
            with_alpha(PHOSPHOR_BRIGHT, 160)
        } else {
            with_alpha(PHOSPHOR_ACCENT, 64)
        };
        let stroke = Stroke::new(1.0_f32, skirt_col);
        paint_dashed_segment(painter, p0, p1, 2.0, 3.0, stroke);
        paint_dashed_segment(painter, p1, p2, 2.0, 3.0, stroke);
        paint_dashed_segment(painter, p2, p3, 2.0, 3.0, stroke);
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_band_matrix_cells(
    painter: &Painter,
    plot: Rect,
    x0: f32,
    x1: f32,
    skirt: f32,
    cur_top: f32,
    cur_h: f32,
    lit: f32,
    muted: bool,
    hovered: bool,
    state: &BandDeckState,
    snapshot: &TelemetrySnapshot,
) {
    let pitch = 6.5_f32;
    let cell = 4.2_f32;
    let start_x = ((x0 + 3.0) / pitch).ceil() * pitch;
    let mut gx = start_x;
    while gx <= x1 - 3.0 {
        let hz = x_to_freq(gx, plot);
        let spec_val = sample_spectrum_energy(hz, &state.spec_smooth, &snapshot.spectrum_freqs_hz);
        let col_reach = (1.0 - state.spec_blend) + state.spec_blend * (0.16 + 0.84 * spec_val);
        let mut gy = plot.bottom() - 4.0;
        while gy >= cur_top + 2.0 {
            let row_frac = ((plot.bottom() - gy) / cur_h).clamp(0.0, 1.0);
            let inset_x = skirt * row_frac;
            if gx >= x0 + inset_x + 1.5 && gx <= x1 - inset_x - 1.5 {
                let col =
                    band_cell_color(row_frac, col_reach, lit, muted, hovered, state.spec_blend);
                let cell_rect =
                    Rect::from_center_size(Pos2::new(gx.round(), gy.round()), Vec2::splat(cell));
                painter.rect_filled(cell_rect, Rounding::same(1.0), col);
            }
            gy -= pitch;
        }
        gx += pitch;
    }
}

fn band_cell_color(
    row_frac: f32,
    col_reach: f32,
    lit: f32,
    muted: bool,
    hovered: bool,
    spec_blend: f32,
) -> Color32 {
    if muted {
        return with_alpha(SIGNAL_RED, 52);
    }
    if lit <= 0.08 {
        return with_alpha(PHOSPHOR_ACCENT, if hovered { 55 } else { 26 });
    }
    if spec_blend > 0.03 {
        if row_frac <= col_reach {
            if row_frac >= (col_reach - 0.24).max(0.0) {
                return with_alpha(PHOSPHOR_BRIGHT, (60.0 + 190.0 * lit) as u8);
            }
            let base = if hovered { 195.0 } else { 155.0 };
            return with_alpha(PHOSPHOR_ACCENT, (base * lit) as u8);
        }
        return with_alpha(PHOSPHOR_ACCENT, (42.0 * lit) as u8);
    }
    let alpha = (24.0 + lit * if hovered { 130.0 } else { 96.0 }) as u8;
    with_alpha(PHOSPHOR_BRIGHT, alpha)
}

fn sample_spectrum_energy(
    hz: f32,
    smooth: &[f32; SPECTRUM_BANDS],
    freqs: &[f32; SPECTRUM_BANDS],
) -> f32 {
    let mut best_idx = 0_usize;
    let mut best_dist = f32::INFINITY;
    for (idx, &f) in freqs.iter().enumerate() {
        let d = (f - hz).abs();
        if d < best_dist {
            best_dist = d;
            best_idx = idx;
        }
    }
    smooth[best_idx]
}

fn freq_to_x(hz: f32, plot: Rect) -> f32 {
    let clamped = hz.clamp(EDGE_MIN_HZ, EDGE_MAX_HZ);
    let t = (clamped / EDGE_MIN_HZ).ln() / (EDGE_MAX_HZ / EDGE_MIN_HZ).ln();
    plot.left() + t * plot.width()
}

fn x_to_freq(x: f32, plot: Rect) -> f32 {
    let t = ((x - plot.left()) / plot.width().max(1.0)).clamp(0.0, 1.0);
    EDGE_MIN_HZ * (EDGE_MAX_HZ / EDGE_MIN_HZ).powf(t)
}

fn band_at_pos(pos: Pos2, plot: Rect) -> Option<usize> {
    if !plot.contains(pos) {
        return None;
    }
    let hz = x_to_freq(pos.x, plot);
    (0..MONITOR_BAND_COUNT).find(|&idx| {
        hz >= DEFAULT_BAND_EDGES_HZ[idx] as f32 && hz <= DEFAULT_BAND_EDGES_HZ[idx + 1] as f32
    })
}

fn band_summary_label(eff: u8) -> String {
    if eff == FULL_BAND_MASK {
        return "FULL".to_string();
    }
    if eff == 0 {
        return "MUTE".to_string();
    }
    let mut names = Vec::with_capacity(MONITOR_BAND_COUNT);
    for (idx, &label) in BAND_LABELS.iter().enumerate() {
        if (eff & (1_u8 << idx)) != 0 {
            names.push(label);
        }
    }
    if names.len() > 2 {
        format!("{} BANDS", names.len())
    } else {
        names.join("+")
    }
}
