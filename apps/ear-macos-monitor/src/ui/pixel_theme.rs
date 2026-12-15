use egui::{
    Color32, Context, FontId, Frame, Margin, Pos2, Rect, Response, Rounding, Sense, Stroke, Ui,
    Vec2, Visuals,
};

pub const SURFACE_0: Color32 = Color32::from_rgb(7, 8, 9);
pub const SURFACE_1: Color32 = Color32::from_rgb(13, 15, 16);
pub const SURFACE_2: Color32 = Color32::from_rgb(22, 25, 27);
pub const SURFACE_3: Color32 = Color32::from_rgb(31, 36, 38);

pub const EDGE_SUBTLE: Color32 = Color32::from_rgb(28, 32, 34);
pub const EDGE_LINE: Color32 = Color32::from_rgb(38, 44, 46);
pub const EDGE_STRONG: Color32 = Color32::from_rgb(60, 69, 73);
pub const GROOVE_BEZEL: Color32 = Color32::from_rgb(53, 61, 68);
pub const SPECULAR_TOP: Color32 = Color32::from_rgba_premultiplied(16, 17, 17, 16);

pub const TEXT_PRIMARY: Color32 = Color32::from_rgb(239, 243, 242);
pub const TEXT_SECONDARY: Color32 = Color32::from_rgb(172, 182, 178);
pub const TEXT_FAINT: Color32 = Color32::from_rgb(129, 140, 136);

pub const PHOSPHOR_ACCENT: Color32 = Color32::from_rgb(207, 214, 211);
pub const PHOSPHOR_BRIGHT: Color32 = Color32::from_rgb(247, 250, 248);
pub const PHOSPHOR_MID: Color32 = Color32::from_rgb(156, 165, 161);
pub const PHOSPHOR_DEEP: Color32 = Color32::from_rgb(70, 77, 74);
pub const PHOSPHOR_DIM_BG: Color32 = Color32::from_rgb(28, 33, 33);

pub const DOT_GRID_TINT: Color32 = Color32::from_rgba_premultiplied(19, 20, 20, 23);
pub const GRID_LINE: Color32 = Color32::from_rgba_premultiplied(22, 24, 24, 26);
pub const GRID_MAJOR: Color32 = Color32::from_rgba_premultiplied(40, 43, 42, 46);
pub const ZERO_LINE: Color32 = Color32::from_rgba_premultiplied(68, 73, 71, 78);

pub const SIGNAL_OK: Color32 = Color32::from_rgb(76, 178, 126);
pub const SIGNAL_EMERALD: Color32 = Color32::from_rgb(84, 198, 138);
pub const SIGNAL_AMBER: Color32 = Color32::from_rgb(201, 162, 75);
pub const SIGNAL_RED: Color32 = Color32::from_rgb(224, 96, 96);
pub const SIGNAL_TEAL: Color32 = Color32::from_rgb(90, 168, 162);

pub const RADIUS_XS: f32 = 3.0;
pub const RADIUS_SM: f32 = 5.0;
pub const RADIUS_MD: f32 = 8.0;
pub const RADIUS_LG: f32 = 11.0;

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
    visuals.menu_rounding = Rounding::same(RADIUS_MD);
    visuals.window_stroke = Stroke::new(1.0_f32, EDGE_LINE);
    visuals.clip_rect_margin = 2.0;
    visuals.slider_trailing_fill = true;
    visuals.popup_shadow = egui::epaint::Shadow {
        offset: Vec2::new(0.0, 8.0),
        blur: 20.0,
        spread: 0.0,
        color: Color32::from_rgba_unmultiplied(0, 0, 0, 185),
    };

    visuals.widgets.noninteractive.bg_fill = SURFACE_1;
    visuals.widgets.noninteractive.weak_bg_fill = SURFACE_1;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0_f32, EDGE_SUBTLE);
    visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, TEXT_SECONDARY);
    visuals.widgets.noninteractive.rounding = Rounding::same(RADIUS_SM);
    visuals.widgets.noninteractive.expansion = 0.0;

    visuals.widgets.inactive.bg_fill = SURFACE_1;
    visuals.widgets.inactive.weak_bg_fill = SURFACE_1;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0_f32, EDGE_LINE);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, TEXT_SECONDARY);
    visuals.widgets.inactive.rounding = Rounding::same(RADIUS_SM);
    visuals.widgets.inactive.expansion = 0.0;

    visuals.widgets.hovered.bg_fill = SURFACE_2;
    visuals.widgets.hovered.weak_bg_fill = SURFACE_2;
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, EDGE_STRONG);
    visuals.widgets.hovered.fg_stroke = Stroke::new(1.0_f32, TEXT_PRIMARY);
    visuals.widgets.hovered.rounding = Rounding::same(RADIUS_SM);
    visuals.widgets.hovered.expansion = 0.0;

    visuals.widgets.active.bg_fill = SURFACE_3;
    visuals.widgets.active.weak_bg_fill = SURFACE_3;
    visuals.widgets.active.bg_stroke = Stroke::new(1.0_f32, PHOSPHOR_ACCENT);
    visuals.widgets.active.fg_stroke = Stroke::new(1.0_f32, PHOSPHOR_BRIGHT);
    visuals.widgets.active.rounding = Rounding::same(RADIUS_SM);
    visuals.widgets.active.expansion = 0.0;

    visuals.widgets.open.bg_fill = SURFACE_2;
    visuals.widgets.open.weak_bg_fill = SURFACE_2;
    visuals.widgets.open.bg_stroke = Stroke::new(1.0_f32, PHOSPHOR_ACCENT);
    visuals.widgets.open.fg_stroke = Stroke::new(1.0_f32, PHOSPHOR_BRIGHT);
    visuals.widgets.open.rounding = Rounding::same(RADIUS_SM);
    visuals.widgets.open.expansion = 0.0;

    visuals.selection.bg_fill = lerp_color(SURFACE_2, PHOSPHOR_ACCENT, 0.22);
    visuals.selection.stroke = Stroke::new(1.0_f32, PHOSPHOR_ACCENT);

    let mut style = (*ctx.style()).clone();
    style.visuals = visuals;
    style.spacing.item_spacing = Vec2::new(6.0, 5.0);
    style.spacing.button_padding = Vec2::new(8.0, 3.0);
    style.spacing.interact_size.y = 22.0;
    style.spacing.slider_width = 96.0;
    style.spacing.combo_height = 240.0;
    ctx.set_style(style);
    install_macos_fonts(ctx);
}

fn install_macos_fonts(ctx: &Context) {
    let mut fonts = egui::FontDefinitions::default();
    if let Ok(bytes) = std::fs::read("/System/Library/Fonts/SFNS.ttf") {
        fonts.font_data.insert(
            "macos_sf_pro".to_string(),
            egui::FontData::from_owned(bytes),
        );
        if let Some(family) = fonts.families.get_mut(&egui::FontFamily::Proportional) {
            family.insert(0, "macos_sf_pro".to_string());
        }
    }
    if let Ok(bytes) = std::fs::read("/System/Library/Fonts/SFNSMono.ttf") {
        fonts.font_data.insert(
            "macos_sf_mono".to_string(),
            egui::FontData::from_owned(bytes),
        );
        if let Some(family) = fonts.families.get_mut(&egui::FontFamily::Monospace) {
            family.insert(0, "macos_sf_mono".to_string());
        }
    }
    if let Ok(bytes) = std::fs::read("/System/Library/Fonts/Supplemental/Arial Unicode.ttf") {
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
    let draw_rect = rect.shrink(0.5);
    painter.rect(
        draw_rect,
        Rounding::same(radius),
        SURFACE_0,
        Stroke::new(1.0_f32, EDGE_LINE),
    );
    paint_specular_top(painter, draw_rect, radius.max(3.0));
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
        .rounding(Rounding::same(RADIUS_SM + 1.0))
        .inner_margin(Margin::same(2.0))
}

pub fn paint_rounded_pill_shell(
    painter: &egui::Painter,
    rect: Rect,
    radius: f32,
    fill: Color32,
    border: Stroke,
) {
    let inset = if border.width > 0.0 { 0.5 } else { 0.0 };
    painter.rect(rect.shrink(inset), Rounding::same(radius), fill, border);
}

pub fn hardware_pill(ui: &mut Ui, label: &str, active: bool, accent: Color32) -> Response {
    hardware_pill_min_width(ui, label, active, accent, 38.0)
}

pub fn hardware_pill_min_width(
    ui: &mut Ui,
    label: &str,
    active: bool,
    accent: Color32,
    min_width: f32,
) -> Response {
    let text_color = if active {
        PHOSPHOR_BRIGHT
    } else {
        TEXT_SECONDARY
    };
    let galley = ui.painter().layout_no_wrap(
        label.to_string(),
        FontId::proportional(FONT_BODY),
        text_color,
    );
    let desired = Vec2::new((galley.size().x + 16.0).max(min_width), 22.0);
    let (rect, response) = ui.allocate_exact_size(desired, Sense::click());
    let hovered = response.hovered();
    let pressed = response.is_pointer_button_down_on();
    let fill = if active {
        if pressed {
            lerp_color(SURFACE_2, accent, 0.28)
        } else if hovered {
            lerp_color(SURFACE_2, accent, 0.22)
        } else {
            lerp_color(SURFACE_1, accent, 0.16)
        }
    } else if pressed {
        SURFACE_3
    } else if hovered {
        SURFACE_2
    } else {
        SURFACE_1
    };
    let border_col = if active {
        accent
    } else if pressed {
        PHOSPHOR_ACCENT
    } else if hovered {
        EDGE_STRONG
    } else {
        EDGE_LINE
    };
    let draw_fg = if active || pressed {
        PHOSPHOR_BRIGHT
    } else if hovered {
        TEXT_PRIMARY
    } else {
        TEXT_SECONDARY
    };
    paint_rounded_pill_shell(
        ui.painter(),
        rect,
        RADIUS_SM,
        fill,
        Stroke::new(1.0_f32, border_col),
    );
    let galley =
        ui.painter()
            .layout_no_wrap(label.to_string(), FontId::proportional(FONT_BODY), draw_fg);
    ui.painter().galley(
        Pos2::new(
            (rect.center().x - galley.size().x * 0.5).round(),
            (rect.center().y - galley.size().y * 0.5).round(),
        ),
        galley,
        draw_fg,
    );
    response
}

pub fn segmented_pill(ui: &mut Ui, label: &str, active: bool) -> Response {
    let galley = ui.painter().layout_no_wrap(
        label.to_string(),
        FontId::proportional(FONT_MICRO),
        TEXT_PRIMARY,
    );
    let desired = Vec2::new((galley.size().x + 12.0).max(26.0), 19.0);
    let (rect, response) = ui.allocate_exact_size(desired, Sense::click());
    let hovered = response.hovered();
    let pressed = response.is_pointer_button_down_on();
    let fill = if active {
        if pressed {
            SURFACE_3
        } else {
            PHOSPHOR_DIM_BG
        }
    } else if pressed {
        SURFACE_3
    } else if hovered {
        SURFACE_2
    } else {
        SURFACE_0
    };
    let border = if active {
        Stroke::new(1.0_f32, lerp_color(EDGE_STRONG, PHOSPHOR_ACCENT, 0.55))
    } else if pressed {
        Stroke::new(1.0_f32, PHOSPHOR_ACCENT)
    } else if hovered {
        Stroke::new(1.0_f32, EDGE_LINE)
    } else {
        Stroke::NONE
    };
    let draw_fg = if active || pressed {
        PHOSPHOR_BRIGHT
    } else if hovered {
        TEXT_PRIMARY
    } else {
        TEXT_SECONDARY
    };
    paint_rounded_pill_shell(ui.painter(), rect, RADIUS_XS, fill, border);
    let galley =
        ui.painter()
            .layout_no_wrap(label.to_string(), FontId::proportional(FONT_MICRO), draw_fg);
    ui.painter().galley(
        Pos2::new(
            (rect.center().x - galley.size().x * 0.5).round(),
            (rect.center().y - galley.size().y * 0.5).round(),
        ),
        galley,
        draw_fg,
    );
    response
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
        lerp_color(SURFACE_0, PHOSPHOR_ACCENT, 0.14)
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
    paint_rounded_pill_shell(
        ui.painter(),
        rect,
        RADIUS_SM,
        bg,
        Stroke::new(1.0_f32, border_color),
    );
    ui.painter().galley(
        Pos2::new(
            (rect.center().x - galley.size().x * 0.5).round(),
            (rect.center().y - galley.size().y * 0.5).round(),
        ),
        galley,
        fg,
    );
}
