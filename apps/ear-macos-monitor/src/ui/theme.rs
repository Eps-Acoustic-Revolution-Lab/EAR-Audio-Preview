use egui::{Color32, Context, Rounding, Stroke, Visuals};

pub const BG_DEEP: Color32 = Color32::from_rgb(9, 13, 20);
pub const BG_PANEL: Color32 = Color32::from_rgb(13, 19, 30);
pub const BG_WELL: Color32 = Color32::from_rgb(7, 10, 16);
pub const BG_CARD: Color32 = Color32::from_rgb(17, 25, 38);
pub const BORDER_SUBTLE: Color32 = Color32::from_rgb(31, 44, 66);
pub const BORDER_STRONG: Color32 = Color32::from_rgb(48, 68, 99);

pub const TEXT_PRIMARY: Color32 = Color32::from_rgb(232, 240, 250);
pub const TEXT_SECONDARY: Color32 = Color32::from_rgb(152, 169, 194);
pub const TEXT_MUTED: Color32 = Color32::from_rgb(96, 114, 140);

pub const ACCENT_CYAN: Color32 = Color32::from_rgb(56, 189, 248);
pub const ACCENT_CYAN_DIM: Color32 = Color32::from_rgba_premultiplied(16, 60, 86, 140);
pub const SIGNAL_GREEN: Color32 = Color32::from_rgb(52, 211, 153);
pub const SIGNAL_AMBER: Color32 = Color32::from_rgb(245, 158, 11);
pub const SIGNAL_RED: Color32 = Color32::from_rgb(239, 68, 68);
pub const SIGNAL_PURPLE: Color32 = Color32::from_rgb(167, 139, 250);
pub const GRID_LINE: Color32 = Color32::from_rgb(24, 35, 52);

pub fn apply_cockpit_theme(ctx: &Context) {
    let mut visuals = Visuals::dark();
    visuals.window_fill = BG_PANEL;
    visuals.panel_fill = BG_DEEP;
    visuals.faint_bg_color = BG_WELL;
    visuals.extreme_bg_color = BG_WELL;
    visuals.code_bg_color = BG_CARD;
    visuals.override_text_color = Some(TEXT_PRIMARY);
    visuals.widgets.noninteractive.bg_fill = BG_PANEL;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0_f32, BORDER_SUBTLE);
    visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, TEXT_SECONDARY);
    visuals.widgets.inactive.bg_fill = BG_CARD;
    visuals.widgets.inactive.weak_bg_fill = BG_CARD;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0_f32, BORDER_SUBTLE);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, TEXT_PRIMARY);
    visuals.widgets.inactive.rounding = Rounding::same(3.0);
    visuals.widgets.hovered.bg_fill = Color32::from_rgb(24, 36, 54);
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, ACCENT_CYAN);
    visuals.widgets.hovered.fg_stroke = Stroke::new(1.0_f32, TEXT_PRIMARY);
    visuals.widgets.hovered.rounding = Rounding::same(3.0);
    visuals.widgets.active.bg_fill = Color32::from_rgb(20, 48, 72);
    visuals.widgets.active.bg_stroke = Stroke::new(1.0_f32, ACCENT_CYAN);
    visuals.widgets.active.fg_stroke = Stroke::new(1.0_f32, TEXT_PRIMARY);
    visuals.widgets.active.rounding = Rounding::same(3.0);
    visuals.selection.bg_fill = Color32::from_rgb(24, 68, 102);
    visuals.selection.stroke = Stroke::new(1.0_f32, ACCENT_CYAN);
    ctx.set_visuals(visuals);
}

pub fn toggle_pill(
    ui: &mut egui::Ui,
    label: &str,
    active: bool,
    accent: Color32,
) -> egui::Response {
    let fill = if active {
        Color32::from_rgb(16, 36, 56)
    } else {
        BG_CARD
    };
    let stroke = if active {
        Stroke::new(1.2_f32, accent)
    } else {
        Stroke::new(1.0_f32, BORDER_SUBTLE)
    };
    let text_color = if active { accent } else { TEXT_SECONDARY };
    let btn = egui::Button::new(
        egui::RichText::new(label)
            .color(text_color)
            .monospace()
            .size(11.0),
    )
    .fill(fill)
    .stroke(stroke)
    .rounding(Rounding::same(3.0));
    ui.add(btn)
}
