use egui::{
    Color32, Context, FontId, Frame, Margin, Pos2, Rect, Response, RichText, Rounding, Sense,
    Stroke, Ui, Vec2, Visuals,
};

pub const SURFACE_0: Color32 = Color32::from_rgb(7, 8, 9);
pub const SURFACE_1: Color32 = Color32::from_rgb(12, 14, 14);
pub const SURFACE_2: Color32 = Color32::from_rgb(20, 23, 23);
pub const SURFACE_3: Color32 = Color32::from_rgb(28, 32, 32);

pub const EDGE_SUBTLE: Color32 = Color32::from_rgb(26, 30, 29);
pub const EDGE_LINE: Color32 = Color32::from_rgb(35, 40, 39);
pub const EDGE_STRONG: Color32 = Color32::from_rgb(51, 58, 56);
pub const SPECULAR_TOP: Color32 = Color32::from_rgba_premultiplied(14, 14, 14, 14);

pub const TEXT_PRIMARY: Color32 = Color32::from_rgb(237, 241, 240);
pub const TEXT_SECONDARY: Color32 = Color32::from_rgb(165, 176, 170);
pub const TEXT_FAINT: Color32 = Color32::from_rgb(125, 136, 130);

pub const PHOSPHOR_ACCENT: Color32 = Color32::from_rgb(207, 214, 211);
pub const PHOSPHOR_BRIGHT: Color32 = Color32::from_rgb(247, 250, 248);
pub const PHOSPHOR_MID: Color32 = Color32::from_rgb(156, 165, 161);
pub const PHOSPHOR_DEEP: Color32 = Color32::from_rgb(70, 77, 74);
pub const PHOSPHOR_DIM_BG: Color32 = Color32::from_rgba_premultiplied(23, 24, 23, 28);

pub const DOT_GRID_TINT: Color32 = Color32::from_rgba_premultiplied(19, 19, 19, 22);
pub const GRID_LINE: Color32 = Color32::from_rgba_premultiplied(21, 21, 21, 24);
pub const GRID_MAJOR: Color32 = Color32::from_rgba_premultiplied(38, 39, 38, 44);
pub const ZERO_LINE: Color32 = Color32::from_rgba_premultiplied(62, 64, 63, 72);

pub const SIGNAL_OK: Color32 = Color32::from_rgb(76, 178, 126);
pub const SIGNAL_AMBER: Color32 = Color32::from_rgb(201, 162, 75);
pub const SIGNAL_RED: Color32 = Color32::from_rgb(207, 92, 92);
pub const SIGNAL_TEAL: Color32 = Color32::from_rgb(90, 168, 162);

pub const RADIUS_SM: f32 = 4.0;
pub const RADIUS_MD: f32 = 8.0;
pub const RADIUS_LG: f32 = 12.0;

pub const FONT_MICRO: f32 = 10.0;
pub const FONT_BODY: f32 = 11.5;
pub const FONT_LEAD: f32 = 13.5;

pub fn exp_approach(current: f32, target: f32, dt_sec: f32, tau_sec: f32) -> f32 {
    if tau_sec <= 1e-5 || dt_sec <= 0.0 {
        return target;
    }
    let alpha = 1.0 - (-dt_sec / tau_sec).exp();
    let next = current + (target - current) * alpha.clamp(0.0, 1.0);
    if (target - next).abs() < 0.002 {
        target
    } else {
        next
    }
}

pub fn ease_out_cubic(t: f32) -> f32 {
    let u = t.clamp(0.0, 1.0);
    let inv = 1.0 - u;
    1.0 - inv * inv * inv
}

pub fn with_alpha(c: Color32, alpha: u8) -> Color32 {
    Color32::from_rgba_unmultiplied(c.r(), c.g(), c.b(), alpha)
}

pub fn lerp_color(a: Color32, b: Color32, t: f32) -> Color32 {
    let k = t.clamp(0.0, 1.0);
    let r = (f32::from(a.r()) + (f32::from(b.r()) - f32::from(a.r())) * k).round() as u8;
    let g = (f32::from(a.g()) + (f32::from(b.g()) - f32::from(a.g())) * k).round() as u8;
    let bl = (f32::from(a.b()) + (f32::from(b.b()) - f32::from(a.b())) * k).round() as u8;
    let al = (f32::from(a.a()) + (f32::from(b.a()) - f32::from(a.a())) * k).round() as u8;
    Color32::from_rgba_unmultiplied(r, g, bl, al)
}

pub fn apply_cockpit_theme(ctx: &Context) {
    let mut visuals = Visuals::dark();
    visuals.window_fill = SURFACE_1;
    visuals.panel_fill = SURFACE_0;
    visuals.faint_bg_color = SURFACE_0;
    visuals.extreme_bg_color = SURFACE_0;
    visuals.code_bg_color = SURFACE_2;
    visuals.override_text_color = Some(TEXT_PRIMARY);
    visuals.window_rounding = Rounding::same(RADIUS_LG);
    visuals.window_stroke = Stroke::new(1.0_f32, EDGE_LINE);
    visuals.popup_shadow = egui::epaint::Shadow {
        offset: Vec2::new(0.0, 8.0),
        blur: 20.0,
        spread: 0.0,
        color: Color32::from_rgba_unmultiplied(0, 0, 0, 180),
    };

    visuals.widgets.noninteractive.bg_fill = SURFACE_1;
    visuals.widgets.noninteractive.weak_bg_fill = SURFACE_1;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0_f32, EDGE_SUBTLE);
    visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, TEXT_SECONDARY);
    visuals.widgets.noninteractive.rounding = Rounding::same(RADIUS_SM);

    visuals.widgets.inactive.bg_fill = SURFACE_1;
    visuals.widgets.inactive.weak_bg_fill = SURFACE_1;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0_f32, EDGE_LINE);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, TEXT_SECONDARY);
    visuals.widgets.inactive.rounding = Rounding::same(RADIUS_SM);

    visuals.widgets.hovered.bg_fill = SURFACE_2;
    visuals.widgets.hovered.weak_bg_fill = SURFACE_2;
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, EDGE_STRONG);
    visuals.widgets.hovered.fg_stroke = Stroke::new(1.0_f32, TEXT_PRIMARY);
    visuals.widgets.hovered.rounding = Rounding::same(RADIUS_SM);

    visuals.widgets.active.bg_fill = SURFACE_3;
    visuals.widgets.active.weak_bg_fill = SURFACE_3;
    visuals.widgets.active.bg_stroke = Stroke::new(1.0_f32, PHOSPHOR_ACCENT);
    visuals.widgets.active.fg_stroke = Stroke::new(1.0_f32, PHOSPHOR_BRIGHT);
    visuals.widgets.active.rounding = Rounding::same(RADIUS_SM);

    visuals.selection.bg_fill = Color32::from_rgba_unmultiplied(207, 214, 211, 36);
    visuals.selection.stroke = Stroke::new(1.0_f32, PHOSPHOR_ACCENT);

    let mut style = (*ctx.style()).clone();
    style.visuals = visuals;
    style.spacing.item_spacing = Vec2::new(6.0, 5.0);
    style.spacing.button_padding = Vec2::new(8.0, 3.0);
    style.spacing.interact_size.y = 22.0;
    style.spacing.slider_width = 88.0;
    style.spacing.combo_height = 220.0;
    ctx.set_style(style);
    install_cjk_fallback_font(ctx);
}

fn install_cjk_fallback_font(ctx: &Context) {
    let Ok(bytes) = std::fs::read("/System/Library/Fonts/Supplemental/Arial Unicode.ttf") else {
        return;
    };
    let mut fonts = egui::FontDefinitions::default();
    fonts.font_data.insert(
        "macos_unicode_fallback".to_string(),
        egui::FontData::from_owned(bytes),
    );
    if let Some(family) = fonts.families.get_mut(&egui::FontFamily::Proportional) {
        family.push("macos_unicode_fallback".to_string());
    }
    if let Some(family) = fonts.families.get_mut(&egui::FontFamily::Monospace) {
        family.push("macos_unicode_fallback".to_string());
    }
    ctx.set_fonts(fonts);
}

pub fn paint_specular_top(painter: &egui::Painter, rect: Rect, inset: f32) {
    if rect.width() <= inset * 2.0 + 2.0 {
        return;
    }
    let y = (rect.top() + 1.0).round() + 0.5;
    painter.line_segment(
        [
            Pos2::new(rect.left() + inset, y),
            Pos2::new(rect.right() - inset, y),
        ],
        Stroke::new(1.0_f32, SPECULAR_TOP),
    );
}

pub fn paint_hardware_well(painter: &egui::Painter, rect: Rect, radius: f32) {
    painter.rect(
        rect,
        Rounding::same(radius),
        SURFACE_0,
        Stroke::new(1.0_f32, EDGE_LINE),
    );
    paint_specular_top(painter, rect, radius.max(3.0));
}

pub fn module_frame() -> Frame {
    Frame::none()
        .fill(SURFACE_1)
        .stroke(Stroke::new(1.0_f32, EDGE_LINE))
        .rounding(Rounding::same(RADIUS_LG))
        .inner_margin(Margin::symmetric(10.0, 8.0))
}

pub fn segmented_track_frame() -> Frame {
    Frame::none()
        .fill(SURFACE_0)
        .stroke(Stroke::new(1.0_f32, EDGE_LINE))
        .rounding(Rounding::same(RADIUS_SM))
        .inner_margin(Margin::same(2.0))
}

pub fn hardware_pill(ui: &mut Ui, label: &str, active: bool, accent: Color32) -> Response {
    let fill = if active {
        with_alpha(accent, 30)
    } else {
        SURFACE_1
    };
    let stroke = if active {
        Stroke::new(1.0_f32, accent)
    } else {
        Stroke::new(1.0_f32, EDGE_LINE)
    };
    let text_color = if active {
        PHOSPHOR_BRIGHT
    } else {
        TEXT_SECONDARY
    };
    let btn = egui::Button::new(RichText::new(label).color(text_color).size(FONT_BODY))
        .fill(fill)
        .stroke(stroke)
        .rounding(Rounding::same(RADIUS_SM));
    ui.add(btn)
}

pub fn segmented_pill(ui: &mut Ui, label: &str, active: bool) -> Response {
    let fill = if active {
        PHOSPHOR_DIM_BG
    } else {
        Color32::TRANSPARENT
    };
    let stroke = if active {
        Stroke::new(1.0_f32, with_alpha(PHOSPHOR_ACCENT, 150))
    } else {
        Stroke::NONE
    };
    let text_color = if active {
        PHOSPHOR_BRIGHT
    } else {
        TEXT_SECONDARY
    };
    let btn = egui::Button::new(RichText::new(label).color(text_color).size(FONT_MICRO))
        .fill(fill)
        .stroke(stroke)
        .rounding(Rounding::same(RADIUS_SM - 1.5))
        .min_size(Vec2::new(24.0, 19.0));
    ui.add(btn)
}

pub fn status_readout_plate(ui: &mut Ui, text: &str, active: bool, preview: bool) {
    let border_color = if preview {
        PHOSPHOR_BRIGHT
    } else if active {
        PHOSPHOR_ACCENT
    } else {
        EDGE_LINE
    };
    let bg = if active || preview {
        with_alpha(PHOSPHOR_ACCENT, 26)
    } else {
        SURFACE_0
    };
    let fg = if active || preview {
        PHOSPHOR_BRIGHT
    } else {
        TEXT_SECONDARY
    };
    let galley = ui
        .painter()
        .layout_no_wrap(text.to_string(), FontId::monospace(FONT_MICRO), fg);
    let desired = Vec2::new((galley.size().x + 12.0).max(46.0), 18.0);
    let (rect, _) = ui.allocate_exact_size(desired, Sense::hover());
    let painter = ui.painter_at(rect);
    painter.rect(
        rect,
        Rounding::same(RADIUS_SM),
        bg,
        Stroke::new(1.0_f32, border_color),
    );
    painter.galley(
        Pos2::new(
            (rect.center().x - galley.size().x * 0.5).round(),
            (rect.center().y - galley.size().y * 0.5).round(),
        ),
        galley,
        fg,
    );
}
