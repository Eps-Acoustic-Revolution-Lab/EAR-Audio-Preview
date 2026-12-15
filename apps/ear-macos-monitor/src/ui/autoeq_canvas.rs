use ear_dsp::biquad::EqFilterBand;
use egui::{Align2, Color32, FontId, Painter, Pos2, Rect, Rounding, Sense, Stroke, Ui, Vec2};

use crate::parity_ballistics::{get_band_frequency_response_db, get_total_eq_response_db};
use crate::ui::pixel_canvas::{
    paint_dashed_segment, paint_polyline_mesh, DotMatrixTextures, UiScratchBuffers,
};
use crate::ui::pixel_theme::{
    paint_hardware_well, with_alpha, FONT_MICRO, GRID_LINE, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT,
    RADIUS_MD, SIGNAL_EMERALD, SURFACE_0, TEXT_FAINT, TEXT_PRIMARY, ZERO_LINE,
};

const EQ_MIN_HZ: f64 = 20.0;
const EQ_MAX_HZ: f64 = 20_000.0;
const EQ_DISPLAY_RANGE_DB: f64 = 12.0;
const EQ_MIN_DB: f64 = -EQ_DISPLAY_RANGE_DB * 2.0;
const EQ_MAX_DB: f64 = EQ_DISPLAY_RANGE_DB;
const EQ_FREQ_TICKS: [f64; 10] = [
    20.0, 50.0, 100.0, 200.0, 500.0, 1000.0, 2000.0, 5000.0, 10000.0, 20000.0,
];
const EQ_DB_TICKS: [f64; 13] = [
    12.0, 9.0, 6.0, 3.0, 0.0, -3.0, -6.0, -9.0, -12.0, -15.0, -18.0, -21.0, -24.0,
];
const STUDIO_BAND_COLORS: [Color32; 8] = [
    Color32::from_rgb(114, 206, 156),
    Color32::from_rgb(92, 178, 166),
    Color32::from_rgb(146, 188, 130),
    Color32::from_rgb(176, 166, 118),
    Color32::from_rgb(110, 158, 178),
    Color32::from_rgb(128, 182, 154),
    Color32::from_rgb(184, 134, 124),
    Color32::from_rgb(158, 182, 168),
];

pub struct EqCanvasState {
    pub drag_index: Option<usize>,
    pub hover_index: Option<usize>,
    pub selected_index: Option<usize>,
    pub curve_pts: Vec<Pos2>,
    pub band_pts: Vec<Pos2>,
}

impl Default for EqCanvasState {
    fn default() -> Self {
        Self {
            drag_index: None,
            hover_index: None,
            selected_index: Some(0),
            curve_pts: Vec::with_capacity(260),
            band_pts: Vec::with_capacity(140),
        }
    }
}

pub fn band_color_for_index(index: usize) -> Color32 {
    STUDIO_BAND_COLORS[index % STUDIO_BAND_COLORS.len()]
}

#[allow(clippy::too_many_arguments)]
pub fn render_eq_canvas(
    ui: &mut Ui,
    preamp_db: f64,
    filters: &mut [EqFilterBand],
    bypassed: bool,
    state: &mut EqCanvasState,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
    desired_size: Vec2,
) -> bool {
    let mut changed = false;
    let (rect, response) = ui.allocate_exact_size(desired_size, Sense::click_and_drag());
    let plot = Rect::from_min_max(
        Pos2::new(rect.left() + 14.0, rect.top() + 14.0),
        Pos2::new(rect.right() - 36.0, rect.bottom() - 22.0),
    );
    if plot.width() < 60.0 || plot.height() < 60.0 {
        return false;
    }

    if let Some(pos) = response.hover_pos() {
        if state.drag_index.is_none() {
            state.hover_index = hit_eq_handle(pos, plot, filters);
        }
    } else if state.drag_index.is_none() {
        state.hover_index = None;
    }

    if response.drag_started() || response.clicked() {
        if let Some(pos) = response.interact_pointer_pos() {
            let hit = hit_eq_handle(pos, plot, filters);
            if hit.is_some() {
                state.selected_index = hit;
            }
            if response.drag_started() {
                state.drag_index = hit;
            }
        }
    }
    if response.dragged() {
        if let Some(idx) = state.drag_index {
            if idx < filters.len() {
                if let Some(pos) = response.interact_pointer_pos() {
                    let freq = plot_x_to_freq(pos.x, plot).clamp(20.0, 20_000.0);
                    let gain = plot_y_to_gain(pos.y, plot).clamp(-20.0, 12.0);
                    filters[idx].frequency_hz = freq.round();
                    filters[idx].gain_db = (gain * 10.0).round() / 10.0;
                    state.selected_index = Some(idx);
                    changed = true;
                }
            }
        }
    }
    if response.drag_stopped() {
        state.drag_index = None;
    }

    let scroll_delta = if response.hovered() {
        ui.input(|i| i.raw_scroll_delta.y)
    } else {
        0.0
    };
    if scroll_delta.abs() > 0.1 {
        if let Some(idx) = state.drag_index.or(state.hover_index) {
            if idx < filters.len() {
                let factor = if scroll_delta > 0.0 { 1.08 } else { 1.0 / 1.08 };
                let next_q = (filters[idx].q * factor).clamp(0.1, 18.0);
                filters[idx].q = (next_q * 100.0).round() / 100.0;
                changed = true;
            }
        }
    }

    let painter = ui.painter();
    paint_hardware_well(painter, rect, RADIUS_MD);
    let well_clipped = painter.with_clip_rect(rect.shrink(1.5));
    textures.paint_backdrop(&well_clipped, plot);
    paint_eq_grid_and_axes(&well_clipped, plot);

    let plot_clipped = painter.with_clip_rect(plot);
    let focus_idx = state
        .drag_index
        .or(state.hover_index)
        .or(state.selected_index);
    paint_individual_band_curves(
        &plot_clipped,
        plot,
        filters,
        focus_idx,
        bypassed,
        &mut state.band_pts,
    );
    paint_total_eq_curve(
        &plot_clipped,
        plot,
        preamp_db,
        filters,
        bypassed,
        textures,
        scratch,
        &mut state.curve_pts,
    );
    paint_eq_handles(&plot_clipped, plot, filters, focus_idx, bypassed);

    changed
}

fn paint_eq_grid_and_axes(painter: &Painter, plot: Rect) {
    let grid_stroke = Stroke::new(1.0_f32, GRID_LINE);
    for hz in EQ_FREQ_TICKS {
        let x = freq_to_plot_x(hz, plot).round();
        paint_dashed_segment(
            painter,
            Pos2::new(x, plot.top()),
            Pos2::new(x, plot.bottom()),
            2.0,
            4.0,
            grid_stroke,
        );
        let label = format_freq_tick(hz);
        let align = if hz <= 20.5 {
            Align2::LEFT_TOP
        } else if hz >= 19_900.0 {
            Align2::RIGHT_TOP
        } else {
            Align2::CENTER_TOP
        };
        painter.text(
            Pos2::new(x, plot.bottom() + 5.0),
            align,
            label,
            FontId::monospace(9.5),
            TEXT_FAINT,
        );
    }

    let show_every = if plot.height() < 160.0 { 6.0 } else { 3.0 };
    for db in EQ_DB_TICKS {
        let y = gain_to_plot_y(db, plot).round();
        if db.abs() < 0.01 {
            painter.line_segment(
                [Pos2::new(plot.left(), y), Pos2::new(plot.right(), y)],
                Stroke::new(1.0_f32, ZERO_LINE),
            );
        } else {
            paint_dashed_segment(
                painter,
                Pos2::new(plot.left(), y),
                Pos2::new(plot.right(), y),
                2.0,
                4.0,
                grid_stroke,
            );
        }
        if (db.rem_euclid(show_every)).abs() < 0.01 || db.abs() < 0.01 {
            let lbl = if db > 0.0 {
                format!("+{db:.0}")
            } else {
                format!("{db:.0}")
            };
            painter.text(
                Pos2::new(plot.right() + 5.0, y),
                Align2::LEFT_CENTER,
                lbl,
                FontId::monospace(9.5),
                if db.abs() < 0.01 {
                    TEXT_PRIMARY
                } else {
                    TEXT_FAINT
                },
            );
        }
    }
}

fn paint_individual_band_curves(
    painter: &Painter,
    plot: Rect,
    filters: &[EqFilterBand],
    focus_idx: Option<usize>,
    bypassed: bool,
    pts: &mut Vec<Pos2>,
) {
    let steps = 110_usize;
    for (idx, band) in filters.iter().enumerate() {
        if !band.enabled {
            continue;
        }
        let is_focus = focus_idx == Some(idx);
        pts.clear();
        for s in 0..=steps {
            let t = (s as f32) / (steps as f32);
            let x = plot.left() + t * plot.width();
            let hz = plot_x_to_freq(x, plot);
            let db = get_band_frequency_response_db(hz, band);
            let y = gain_to_plot_y(db, plot);
            pts.push(Pos2::new(x, y));
        }
        let base_col = band_color_for_index(idx);
        let alpha = if bypassed {
            34
        } else if is_focus {
            210
        } else {
            68
        };
        let width = if is_focus { 1.7_f32 } else { 1.0_f32 };
        paint_polyline_mesh(painter, pts, width, with_alpha(base_col, alpha));
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_total_eq_curve(
    painter: &Painter,
    plot: Rect,
    preamp_db: f64,
    filters: &[EqFilterBand],
    bypassed: bool,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
    pts: &mut Vec<Pos2>,
) {
    let steps = 220_usize;
    pts.clear();
    for s in 0..=steps {
        let t = (s as f32) / (steps as f32);
        let x = plot.left() + t * plot.width();
        let hz = plot_x_to_freq(x, plot);
        let total_db = get_total_eq_response_db(hz, preamp_db, filters);
        let y = gain_to_plot_y(total_db, plot);
        pts.push(Pos2::new(x, y));
    }
    let y0 = gain_to_plot_y(0.0, plot);
    let accent = if bypassed {
        PHOSPHOR_ACCENT
    } else {
        SIGNAL_EMERALD
    };
    let fill_alpha = if bypassed { 24 } else { 54 };
    scratch.paint_area_mesh(
        painter,
        pts,
        y0,
        with_alpha(accent, fill_alpha),
        with_alpha(accent, 8),
    );
    scratch.paint_hatched_area_mesh_to_baseline(
        painter,
        pts,
        plot,
        y0,
        textures.hatch_texture_id(),
        with_alpha(accent, if bypassed { 28 } else { 78 }),
    );
    paint_polyline_mesh(
        painter,
        pts,
        4.2,
        with_alpha(accent, if bypassed { 24 } else { 58 }),
    );
    paint_polyline_mesh(
        painter,
        pts,
        2.0,
        with_alpha(
            if bypassed {
                PHOSPHOR_ACCENT
            } else {
                PHOSPHOR_BRIGHT
            },
            if bypassed { 150 } else { 245 },
        ),
    );
}

fn paint_eq_handles(
    painter: &Painter,
    plot: Rect,
    filters: &[EqFilterBand],
    focus_idx: Option<usize>,
    bypassed: bool,
) {
    for (idx, band) in filters.iter().enumerate() {
        if !band.enabled {
            continue;
        }
        let hx = freq_to_plot_x(band.frequency_hz, plot);
        let hy = gain_to_plot_y(band.gain_db, plot);
        let center = Pos2::new(hx, hy);
        let is_focus = focus_idx == Some(idx);
        let col = if bypassed {
            PHOSPHOR_ACCENT
        } else {
            band_color_for_index(idx)
        };
        let radius = if is_focus { 6.5 } else { 5.0 };
        if is_focus {
            painter.circle_stroke(
                center,
                radius + 3.5,
                Stroke::new(1.3_f32, with_alpha(SIGNAL_EMERALD, 130)),
            );
        }
        painter.circle(
            center,
            radius,
            SURFACE_0,
            Stroke::new(
                if is_focus { 2.0_f32 } else { 1.6_f32 },
                if is_focus { PHOSPHOR_BRIGHT } else { col },
            ),
        );
        painter.circle_filled(center, 1.8, if is_focus { PHOSPHOR_BRIGHT } else { col });
    }

    if let Some(idx) = focus_idx {
        if let Some(band) = filters.get(idx) {
            if band.enabled {
                let hx = freq_to_plot_x(band.frequency_hz, plot);
                let hy = gain_to_plot_y(band.gain_db, plot);
                let label = format!(
                    "#{} {} · {:+.1} dB · Q {:.2}",
                    idx + 1,
                    format_tooltip_freq(band.frequency_hz),
                    band.gain_db,
                    band.q
                );
                let galley =
                    painter.layout_no_wrap(label, FontId::monospace(FONT_MICRO), PHOSPHOR_BRIGHT);
                let box_w = (galley.size().x + 14.0).max(120.0);
                let box_h = 20.0;
                let bx = (hx - box_w * 0.5).clamp(plot.left() + 6.0, plot.right() - box_w - 6.0);
                let by = if hy > plot.top() + 34.0 {
                    hy - box_h - 11.0
                } else {
                    hy + 12.0
                };
                let chip = Rect::from_min_size(Pos2::new(bx, by), Vec2::new(box_w, box_h));
                painter.rect(
                    chip,
                    Rounding::same(4.0),
                    with_alpha(SURFACE_0, 240),
                    Stroke::new(1.0_f32, SIGNAL_EMERALD),
                );
                painter.galley(
                    Pos2::new(
                        (chip.center().x - galley.size().x * 0.5).round(),
                        (chip.center().y - galley.size().y * 0.5).round(),
                    ),
                    galley,
                    PHOSPHOR_BRIGHT,
                );
            }
        }
    }
}

fn hit_eq_handle(pos: Pos2, plot: Rect, filters: &[EqFilterBand]) -> Option<usize> {
    let mut best = None;
    let mut best_dist = 13.0_f32;
    for (idx, band) in filters.iter().enumerate() {
        if !band.enabled {
            continue;
        }
        let hx = freq_to_plot_x(band.frequency_hz, plot);
        let hy = gain_to_plot_y(band.gain_db, plot);
        let d = pos.distance(Pos2::new(hx, hy));
        if d < best_dist {
            best_dist = d;
            best = Some(idx);
        }
    }
    best
}

fn freq_to_plot_x(freq_hz: f64, plot: Rect) -> f32 {
    let lo = EQ_MIN_HZ.log10();
    let hi = EQ_MAX_HZ.log10();
    let t = ((freq_hz.clamp(EQ_MIN_HZ, EQ_MAX_HZ).log10() - lo) / (hi - lo)) as f32;
    plot.left() + t * plot.width()
}

fn plot_x_to_freq(x: f32, plot: Rect) -> f64 {
    let t = f64::from(((x - plot.left()) / plot.width().max(1.0)).clamp(0.0, 1.0));
    let lo = EQ_MIN_HZ.log10();
    let hi = EQ_MAX_HZ.log10();
    10.0_f64.powf(lo + t * (hi - lo))
}

fn gain_to_plot_y(gain_db: f64, plot: Rect) -> f32 {
    let t = ((gain_db.clamp(EQ_MIN_DB, EQ_MAX_DB) - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB)) as f32;
    plot.bottom() - t * plot.height()
}

fn plot_y_to_gain(y: f32, plot: Rect) -> f64 {
    let t = 1.0 - f64::from(((y - plot.top()) / plot.height().max(1.0)).clamp(0.0, 1.0));
    EQ_MIN_DB + t * (EQ_MAX_DB - EQ_MIN_DB)
}

fn format_freq_tick(hz: f64) -> String {
    if hz >= 1000.0 {
        format!("{}k", (hz / 1000.0).round() as u32)
    } else {
        format!("{}", hz.round() as u32)
    }
}

fn format_tooltip_freq(hz: f64) -> String {
    if hz >= 1000.0 {
        format!("{:.2} kHz", hz / 1000.0)
    } else {
        format!("{:.0} Hz", hz)
    }
}
