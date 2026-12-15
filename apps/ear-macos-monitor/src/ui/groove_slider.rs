use std::ops::RangeInclusive;

use egui::{Align2, Color32, FontId, Pos2, Rect, Response, Rounding, Sense, Stroke, Ui, Vec2};

use crate::ui::pixel_theme::{
    lerp_color, with_alpha, EDGE_LINE, EDGE_STRONG, FONT_MICRO, GROOVE_BEZEL, PHOSPHOR_ACCENT,
    PHOSPHOR_BRIGHT, SURFACE_0, SURFACE_2, SURFACE_3, TEXT_FAINT, TEXT_PRIMARY, TEXT_SECONDARY,
};

pub struct GrooveSliderSpec<'a> {
    pub value: &'a mut f32,
    pub range: RangeInclusive<f32>,
    pub track_width: f32,
    pub accent: Color32,
    pub logarithmic: bool,
    pub enabled: bool,
    pub zero_notch: Option<f32>,
    pub reset_value: Option<f32>,
    pub suffix: &'a str,
    pub decimals: usize,
    pub show_readout: bool,
    pub readout_width: f32,
}

impl<'a> GrooveSliderSpec<'a> {
    pub fn new(value: &'a mut f32, range: RangeInclusive<f32>) -> Self {
        Self {
            value,
            range,
            track_width: 96.0,
            accent: PHOSPHOR_ACCENT,
            logarithmic: false,
            enabled: true,
            zero_notch: None,
            reset_value: None,
            suffix: "",
            decimals: 1,
            show_readout: true,
            readout_width: 50.0,
        }
    }

    pub fn track_width(mut self, width: f32) -> Self {
        self.track_width = width;
        self
    }

    pub fn accent(mut self, accent: Color32) -> Self {
        self.accent = accent;
        self
    }

    pub fn logarithmic(mut self, logarithmic: bool) -> Self {
        self.logarithmic = logarithmic;
        self
    }

    pub fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    pub fn zero_notch(mut self, value: f32) -> Self {
        self.zero_notch = Some(value);
        self
    }

    pub fn reset_value(mut self, value: f32) -> Self {
        self.reset_value = Some(value);
        self
    }

    pub fn suffix(mut self, suffix: &'a str) -> Self {
        self.suffix = suffix;
        self
    }

    pub fn decimals(mut self, decimals: usize) -> Self {
        self.decimals = decimals;
        self
    }

    pub fn show_readout(mut self, show: bool) -> Self {
        self.show_readout = show;
        self
    }

    pub fn readout_width(mut self, width: f32) -> Self {
        self.readout_width = width;
        self
    }
}

pub fn groove_slider(ui: &mut Ui, spec: GrooveSliderSpec<'_>) -> Response {
    let min_v = *spec.range.start();
    let max_v = *spec.range.end();
    let total_w = if spec.show_readout {
        spec.track_width + 6.0 + spec.readout_width
    } else {
        spec.track_width
    };
    let sense = if spec.enabled {
        Sense::click_and_drag()
    } else {
        Sense::hover()
    };
    let (rect, mut response) = ui.allocate_exact_size(Vec2::new(total_w, 20.0), sense);

    let thumb_r = 5.5_f32;
    let groove_left = rect.left() + thumb_r;
    let groove_right = (rect.left() + spec.track_width - thumb_r).max(groove_left + 16.0);
    let groove_span = (groove_right - groove_left).max(1.0);
    let cy = rect.center().y;

    let mut changed = false;
    if spec.enabled {
        if response.double_clicked() {
            if let Some(reset_v) = spec.reset_value {
                let clamped = reset_v.clamp(min_v, max_v);
                if (*spec.value - clamped).abs() > 1e-6 {
                    *spec.value = clamped;
                    changed = true;
                }
            }
        } else if response.dragged() || response.clicked() {
            if let Some(pos) = response.interact_pointer_pos() {
                let fine = ui.input(|i| i.modifiers.shift);
                let next_norm = if fine && response.dragged() {
                    let cur_norm = value_to_norm(*spec.value, min_v, max_v, spec.logarithmic);
                    let delta = ui.input(|i| i.pointer.delta().x) / (groove_span * 4.0);
                    (cur_norm + delta).clamp(0.0, 1.0)
                } else {
                    ((pos.x - groove_left) / groove_span).clamp(0.0, 1.0)
                };
                let next_val = norm_to_value(next_norm, min_v, max_v, spec.logarithmic);
                if (*spec.value - next_val).abs() > 1e-6 {
                    *spec.value = next_val;
                    changed = true;
                }
            }
        }
    }
    if changed {
        response.mark_changed();
    }

    let norm = value_to_norm(*spec.value, min_v, max_v, spec.logarithmic);
    let thumb_x = groove_left + norm * groove_span;
    let groove_h = 6.0_f32;
    let groove_rect = Rect::from_min_max(
        Pos2::new(groove_left - 2.0, cy - groove_h * 0.5),
        Pos2::new(groove_right + 2.0, cy + groove_h * 0.5),
    );
    let painter = ui.painter();
    let bezel_col = if !spec.enabled {
        EDGE_LINE
    } else if response.dragged() {
        PHOSPHOR_ACCENT
    } else if response.hovered() {
        lerp_color(GROOVE_BEZEL, PHOSPHOR_ACCENT, 0.35)
    } else {
        GROOVE_BEZEL
    };
    painter.rect(
        groove_rect,
        Rounding::same(groove_h * 0.5),
        SURFACE_0,
        Stroke::new(1.0_f32, bezel_col),
    );

    let inner_groove = groove_rect.shrink(1.2);
    painter.line_segment(
        [
            Pos2::new(inner_groove.left() + 2.0, inner_groove.top() + 0.5),
            Pos2::new(inner_groove.right() - 2.0, inner_groove.top() + 0.5),
        ],
        Stroke::new(1.0_f32, Color32::from_rgba_unmultiplied(0, 0, 0, 160)),
    );

    let fill_col = if spec.enabled {
        spec.accent
    } else {
        with_alpha(TEXT_FAINT, 72)
    };
    let fill_start_x = if let Some(zero_v) = spec.zero_notch {
        let zn = value_to_norm(zero_v, min_v, max_v, spec.logarithmic);
        let zx = groove_left + zn * groove_span;
        painter.line_segment(
            [
                Pos2::new(zx, groove_rect.top() - 2.5),
                Pos2::new(zx, groove_rect.top() - 0.5),
            ],
            Stroke::new(1.0_f32, with_alpha(PHOSPHOR_ACCENT, 145)),
        );
        painter.line_segment(
            [
                Pos2::new(zx, groove_rect.bottom() + 0.5),
                Pos2::new(zx, groove_rect.bottom() + 2.5),
            ],
            Stroke::new(1.0_f32, with_alpha(PHOSPHOR_ACCENT, 145)),
        );
        zx
    } else {
        inner_groove.left()
    };
    let fill_x0 = fill_start_x
        .min(thumb_x)
        .clamp(inner_groove.left(), inner_groove.right());
    let fill_x1 = fill_start_x
        .max(thumb_x)
        .clamp(inner_groove.left(), inner_groove.right());
    if fill_x1 - fill_x0 > 0.8 {
        let fill_rect = Rect::from_min_max(
            Pos2::new(fill_x0, inner_groove.top()),
            Pos2::new(fill_x1, inner_groove.bottom()),
        );
        painter.rect_filled(
            fill_rect,
            Rounding::same(inner_groove.height() * 0.5),
            with_alpha(fill_col, if spec.enabled { 215 } else { 85 }),
        );
    }

    let active = response.dragged() || response.hovered();
    let thumb_center = Pos2::new(thumb_x, cy);
    let thumb_fill = if !spec.enabled {
        SURFACE_2
    } else if response.dragged() {
        PHOSPHOR_BRIGHT
    } else if active {
        lerp_color(SURFACE_3, PHOSPHOR_BRIGHT, 0.35)
    } else {
        lerp_color(SURFACE_2, PHOSPHOR_ACCENT, 0.25)
    };
    let thumb_stroke = if !spec.enabled {
        EDGE_LINE
    } else if response.dragged() {
        PHOSPHOR_BRIGHT
    } else if active {
        PHOSPHOR_ACCENT
    } else {
        EDGE_STRONG
    };
    painter.circle(
        thumb_center,
        thumb_r,
        thumb_fill,
        Stroke::new(1.1_f32, thumb_stroke),
    );
    painter.circle_filled(
        thumb_center,
        1.8,
        if spec.enabled {
            if response.dragged() {
                SURFACE_0
            } else {
                PHOSPHOR_BRIGHT
            }
        } else {
            TEXT_FAINT
        },
    );

    if spec.show_readout {
        let readout = format_readout(
            *spec.value,
            spec.decimals,
            spec.suffix,
            spec.zero_notch.is_some(),
        );
        let text_col = if !spec.enabled {
            TEXT_FAINT
        } else if response.dragged() {
            PHOSPHOR_BRIGHT
        } else if active {
            TEXT_PRIMARY
        } else {
            TEXT_SECONDARY
        };
        painter.text(
            Pos2::new(rect.right(), cy),
            Align2::RIGHT_CENTER,
            readout,
            FontId::monospace(FONT_MICRO),
            text_col,
        );
    }

    response
}

fn format_readout(value: f32, decimals: usize, suffix: &str, signed: bool) -> String {
    if signed {
        match decimals {
            0 => format!("{value:+.0}{suffix}"),
            2 => format!("{value:+.2}{suffix}"),
            _ => format!("{value:+.1}{suffix}"),
        }
    } else {
        match decimals {
            0 => format!("{value:.0}{suffix}"),
            2 => format!("{value:.2}{suffix}"),
            _ => format!("{value:.1}{suffix}"),
        }
    }
}

fn value_to_norm(value: f32, min_v: f32, max_v: f32, logarithmic: bool) -> f32 {
    if (max_v - min_v).abs() <= 1e-9 {
        return 0.0;
    }
    let clamped = value.clamp(min_v, max_v);
    if logarithmic && min_v > 0.0 && max_v > min_v {
        ((clamped / min_v).ln() / (max_v / min_v).ln()).clamp(0.0, 1.0)
    } else {
        ((clamped - min_v) / (max_v - min_v)).clamp(0.0, 1.0)
    }
}

fn norm_to_value(norm: f32, min_v: f32, max_v: f32, logarithmic: bool) -> f32 {
    let t = norm.clamp(0.0, 1.0);
    if logarithmic && min_v > 0.0 && max_v > min_v {
        min_v * (max_v / min_v).powf(t)
    } else {
        min_v + t * (max_v - min_v)
    }
}
