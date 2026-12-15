use egui::{Align2, Color32, FontId, Painter, Pos2, Rect, Rounding, Sense, Stroke, Ui, Vec2};

use crate::metering::TelemetrySnapshot;
use crate::ui::pixel_canvas::{
    paint_dashed_segment, paint_label_plate, paint_polyline_mesh, DotMatrixTextures,
    UiScratchBuffers,
};
use crate::ui::pixel_theme::{
    paint_hardware_well, with_alpha, FONT_MICRO, GRID_LINE, PHOSPHOR_BRIGHT, RADIUS_MD,
    SIGNAL_AMBER, SIGNAL_EMERALD, SIGNAL_OK, SIGNAL_RED, SURFACE_0, TEXT_FAINT, TEXT_PRIMARY,
    ZERO_LINE,
};

const CORR_FREQ_MIN: f32 = 20.0;
const CORR_FREQ_MAX: f32 = 20_000.0;
const CORR_TICKS: [f32; 5] = [1.0, 0.5, 0.0, -0.5, -1.0];
const CORR_FREQ_TICKS: [f32; 8] = [20.0, 50.0, 100.0, 250.0, 500.0, 1000.0, 4000.0, 20000.0];
const ANTI_PHASE_STROKE: Color32 = Color32::from_rgb(232, 100, 100);

pub fn render_corr_curve_view(
    ui: &mut Ui,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
    desired_size: Vec2,
) {
    let (rect, response) = ui.allocate_exact_size(desired_size, Sense::hover());
    let painter = ui.painter();
    paint_hardware_well(painter, rect, RADIUS_MD);
    let well_clipped = painter.with_clip_rect(rect.shrink(1.5));

    let bar_w = 7.0_f32;
    let plot = Rect::from_min_max(
        Pos2::new(rect.left() + 26.0, rect.top() + 24.0),
        Pos2::new(rect.right() - bar_w - 18.0, rect.bottom() - 16.0),
    );
    if plot.width() < 40.0 || plot.height() < 28.0 {
        return;
    }

    let bb = snapshot.broadband_correlation.clamp(-1.0, 1.0);
    well_clipped.text(
        Pos2::new(rect.left() + 9.0, rect.top() + 5.0),
        Align2::LEFT_TOP,
        "Phase Correlation",
        FontId::proportional(10.0),
        TEXT_FAINT,
    );
    let bb_col = corr_badge_color(bb);
    well_clipped.text(
        Pos2::new(rect.right() - 9.0, rect.top() + 5.0),
        Align2::RIGHT_TOP,
        format!("CORR {bb:+.2}"),
        FontId::monospace(FONT_MICRO),
        bb_col,
    );

    textures.paint_backdrop(&well_clipped, plot);
    let zero_y = corr_to_y(0.0, plot);
    paint_corr_grid(&well_clipped, plot, zero_y);

    let plot_clipped = painter.with_clip_rect(plot);
    paint_continuous_corr_curve(&plot_clipped, plot, zero_y, snapshot, textures, scratch);
    paint_broadband_vertical_bar(&well_clipped, plot, zero_y, bar_w, bb);

    if let Some(pos) = response.hover_pos() {
        if plot.contains(pos) {
            paint_corr_crosshair(&plot_clipped, plot, pos, snapshot);
        }
    }
}

fn paint_corr_grid(painter: &Painter, plot: Rect, zero_y: f32) {
    let grid_stroke = Stroke::new(1.0_f32, GRID_LINE);
    for c in CORR_TICKS {
        let y = corr_to_y(c, plot).round();
        if c.abs() < 0.01 {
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
        let show_label = c.abs() > 0.9 || c.abs() < 0.01 || plot.height() >= 76.0;
        if show_label {
            let lbl = if c > 0.9 {
                "+1"
            } else if c < -0.9 {
                "-1"
            } else if c.abs() < 0.01 {
                "0"
            } else if c > 0.0 {
                "+.5"
            } else {
                "-.5"
            };
            painter.text(
                Pos2::new(plot.left() - 4.0, y),
                Align2::RIGHT_CENTER,
                lbl,
                FontId::monospace(8.5),
                if c.abs() < 0.01 {
                    TEXT_PRIMARY
                } else {
                    TEXT_FAINT
                },
            );
        }
    }

    let mut last_label_right = f32::NEG_INFINITY;
    for hz in CORR_FREQ_TICKS {
        let x = freq_to_x(hz, plot).round();
        paint_dashed_segment(
            painter,
            Pos2::new(x, plot.top()),
            Pos2::new(x, plot.bottom()),
            2.0,
            4.0,
            grid_stroke,
        );
        let label = format_freq_tick(hz);
        let est_w = (label.len() as f32) * 5.2;
        let left_edge = x - est_w * 0.5;
        if left_edge > last_label_right + 6.0 {
            let align = if hz <= 20.5 {
                Align2::LEFT_TOP
            } else if hz >= 19_900.0 {
                Align2::RIGHT_TOP
            } else {
                Align2::CENTER_TOP
            };
            painter.text(
                Pos2::new(x, plot.bottom() + 3.0),
                align,
                label,
                FontId::monospace(8.5),
                TEXT_FAINT,
            );
            last_label_right = x + est_w * 0.5;
        }
    }
    let _ = zero_y;
}

fn paint_continuous_corr_curve(
    painter: &Painter,
    plot: Rect,
    zero_y: f32,
    snapshot: &TelemetrySnapshot,
    textures: &DotMatrixTextures,
    scratch: &mut UiScratchBuffers,
) {
    let freqs = &snapshot.phase_corr_freqs_hz;
    let curve = &snapshot.phase_corr_curve;
    let n = freqs.len().min(curve.len());
    if n < 2 {
        return;
    }

    scratch.corr_pos.clear();
    scratch.corr_neg.clear();
    for i in 0..n {
        let x = freq_to_x(freqs[i], plot);
        let rho = if snapshot.phase_corr_valid.get(i).copied().unwrap_or(true) {
            curve[i].clamp(-1.0, 1.0)
        } else {
            0.0
        };
        scratch
            .corr_pos
            .push(Pos2::new(x, corr_to_y(rho.max(0.0), plot)));
        scratch
            .corr_neg
            .push(Pos2::new(x, corr_to_y(rho.min(0.0), plot)));
    }

    let pos_pts = std::mem::take(&mut scratch.corr_pos);
    let neg_pts = std::mem::take(&mut scratch.corr_neg);

    scratch.paint_area_mesh(
        painter,
        &pos_pts,
        zero_y,
        with_alpha(SIGNAL_EMERALD, 86),
        with_alpha(SIGNAL_EMERALD, 22),
    );
    scratch.paint_hatched_area_mesh_to_baseline(
        painter,
        &pos_pts,
        plot,
        zero_y,
        textures.hatch_texture_id(),
        with_alpha(SIGNAL_OK, 78),
    );

    scratch.paint_area_mesh(
        painter,
        &neg_pts,
        zero_y,
        with_alpha(ANTI_PHASE_STROKE, 92),
        with_alpha(ANTI_PHASE_STROKE, 24),
    );
    scratch.paint_hatched_area_mesh_to_baseline(
        painter,
        &neg_pts,
        plot,
        zero_y,
        textures.hatch_texture_id(),
        with_alpha(SIGNAL_RED, 74),
    );

    let mut pos_run: Vec<Pos2> = Vec::with_capacity(n);
    let mut neg_run: Vec<Pos2> = Vec::with_capacity(n);
    let pos_stroke_col = with_alpha(SIGNAL_EMERALD, 242);
    let neg_stroke_col = with_alpha(ANTI_PHASE_STROKE, 235);

    for i in 1..n {
        let r0 = if snapshot
            .phase_corr_valid
            .get(i - 1)
            .copied()
            .unwrap_or(true)
        {
            curve[i - 1].clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let r1 = if snapshot.phase_corr_valid.get(i).copied().unwrap_or(true) {
            curve[i].clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let p0 = Pos2::new(freq_to_x(freqs[i - 1], plot), corr_to_y(r0, plot));
        let p1 = Pos2::new(freq_to_x(freqs[i], plot), corr_to_y(r1, plot));

        if r0 >= 0.0 && r1 >= 0.0 {
            flush_run(painter, &mut neg_run, neg_stroke_col);
            push_run_point(&mut pos_run, p0, p1);
        } else if r0 <= 0.0 && r1 <= 0.0 {
            flush_run(painter, &mut pos_run, pos_stroke_col);
            push_run_point(&mut neg_run, p0, p1);
        } else {
            let t = r0 / (r0 - r1);
            let cross = Pos2::new(p0.x + t * (p1.x - p0.x), zero_y);
            if r0 >= 0.0 {
                push_run_point(&mut pos_run, p0, cross);
                flush_run(painter, &mut pos_run, pos_stroke_col);
                push_run_point(&mut neg_run, cross, p1);
            } else {
                push_run_point(&mut neg_run, p0, cross);
                flush_run(painter, &mut neg_run, neg_stroke_col);
                push_run_point(&mut pos_run, cross, p1);
            }
        }
    }
    flush_run(painter, &mut pos_run, pos_stroke_col);
    flush_run(painter, &mut neg_run, neg_stroke_col);

    scratch.corr_pos = pos_pts;
    scratch.corr_neg = neg_pts;
}

fn push_run_point(run: &mut Vec<Pos2>, start: Pos2, end: Pos2) {
    if run.is_empty() {
        run.push(start);
    }
    run.push(end);
}

fn flush_run(painter: &Painter, run: &mut Vec<Pos2>, color: Color32) {
    if run.len() >= 2 {
        paint_polyline_mesh(painter, run, 1.45, color);
    }
    run.clear();
}

fn paint_broadband_vertical_bar(painter: &Painter, plot: Rect, zero_y: f32, bar_w: f32, bb: f32) {
    let x0 = plot.right() + 7.0;
    let bar_rect = Rect::from_min_max(
        Pos2::new(x0, plot.top()),
        Pos2::new(x0 + bar_w, plot.bottom()),
    );
    painter.rect_filled(bar_rect, Rounding::same(2.0), with_alpha(SURFACE_0, 220));
    painter.rect_stroke(
        bar_rect,
        Rounding::same(2.0),
        Stroke::new(1.0_f32, GRID_LINE),
    );

    let y_val = corr_to_y(bb, plot);
    let fill_rect = Rect::from_min_max(
        Pos2::new(x0 + 1.0, zero_y.min(y_val)),
        Pos2::new(x0 + bar_w - 1.0, zero_y.max(y_val)),
    );
    let col = if bb >= 0.0 {
        with_alpha(SIGNAL_EMERALD, 220)
    } else {
        with_alpha(ANTI_PHASE_STROKE, 225)
    };
    if fill_rect.height() >= 1.0 {
        painter.rect_filled(fill_rect, Rounding::same(1.0), col);
    }
    painter.line_segment(
        [Pos2::new(x0, zero_y), Pos2::new(x0 + bar_w, zero_y)],
        Stroke::new(1.0_f32, ZERO_LINE),
    );
}

fn paint_corr_crosshair(painter: &Painter, plot: Rect, pos: Pos2, snapshot: &TelemetrySnapshot) {
    let hair = Stroke::new(1.0_f32, with_alpha(PHOSPHOR_BRIGHT, 110));
    paint_dashed_segment(
        painter,
        Pos2::new(pos.x, plot.top()),
        Pos2::new(pos.x, plot.bottom()),
        3.0,
        3.0,
        hair,
    );
    paint_dashed_segment(
        painter,
        Pos2::new(plot.left(), pos.y),
        Pos2::new(plot.right(), pos.y),
        3.0,
        3.0,
        hair,
    );
    let hz = x_to_freq(pos.x, plot);
    let rho = sample_corr_at_hz(
        hz,
        &snapshot.phase_corr_freqs_hz,
        &snapshot.phase_corr_curve,
    );
    let freq_str = if hz >= 1000.0 {
        format!("{:.2} kHz", hz / 1000.0)
    } else {
        format!("{hz:.0} Hz")
    };
    paint_label_plate(
        painter,
        Pos2::new(plot.left() + 6.0, plot.top() + 5.0),
        Align2::LEFT_TOP,
        &format!("{freq_str}  ρ {rho:+.2}"),
        9.5,
        PHOSPHOR_BRIGHT,
    );
}

fn sample_corr_at_hz(hz: f32, freqs: &[f32], curve: &[f32]) -> f32 {
    let n = freqs.len().min(curve.len());
    if n == 0 {
        return 0.0;
    }
    let mut best = 0_usize;
    let mut best_d = f32::INFINITY;
    for (i, &freq) in freqs.iter().enumerate().take(n) {
        let d = (freq - hz).abs();
        if d < best_d {
            best_d = d;
            best = i;
        }
    }
    curve[best].clamp(-1.0, 1.0)
}

fn corr_to_y(corr: f32, plot: Rect) -> f32 {
    let t = ((1.0 - corr.clamp(-1.0, 1.0)) * 0.5).clamp(0.0, 1.0);
    plot.top() + t * plot.height()
}

fn freq_to_x(hz: f32, plot: Rect) -> f32 {
    let clamped = hz.clamp(CORR_FREQ_MIN, CORR_FREQ_MAX);
    let t = (clamped / CORR_FREQ_MIN).ln() / (CORR_FREQ_MAX / CORR_FREQ_MIN).ln();
    plot.left() + t * plot.width()
}

fn x_to_freq(x: f32, plot: Rect) -> f32 {
    let t = ((x - plot.left()) / plot.width().max(1.0)).clamp(0.0, 1.0);
    CORR_FREQ_MIN * (CORR_FREQ_MAX / CORR_FREQ_MIN).powf(t)
}

fn format_freq_tick(hz: f32) -> String {
    if hz >= 1000.0 {
        format!("{}k", (hz / 1000.0).round() as u32)
    } else {
        format!("{hz:.0}")
    }
}

fn corr_badge_color(corr: f32) -> Color32 {
    if corr >= 0.25 {
        SIGNAL_EMERALD
    } else if corr >= -0.15 {
        SIGNAL_AMBER
    } else {
        SIGNAL_RED
    }
}
