use egui::{Color32, Painter, Pos2, Rect, Response, Rounding, Sense, Stroke, Ui, Vec2};

use crate::ui::pixel_theme::{
    lerp_color, paint_rounded_pill_shell, EDGE_LINE, EDGE_STRONG, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT,
    RADIUS_SM, SURFACE_1, SURFACE_2, SURFACE_3, TEXT_PRIMARY, TEXT_SECONDARY,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PixelIcon {
    BrandMark,
    Play,
    Pause,
    Loop,
    Mic,
    File,
    Wave,
    SpeakerOn,
    SpeakerMuted,
    SwapLr,
    SlidersEq,
    Refresh,
    Reset,
    Hpf,
    Lpf,
    Limiter,
    Gear,
    Headphone,
    Close,
    Upload,
    Save,
    Plus,
    Trash,
}

const GRID: usize = 10;

fn icon_rows(icon: PixelIcon) -> [u16; GRID] {
    match icon {
        PixelIcon::BrandMark => [
            0b00_1111_1100,
            0b01_0000_0010,
            0b10_0100_1001,
            0b10_1100_1101,
            0b10_1111_1101,
            0b10_1111_1101,
            0b10_0100_1001,
            0b01_0000_0010,
            0b00_1111_1100,
            0b00_0000_0000,
        ],
        PixelIcon::Play => [
            0b00_1000_0000,
            0b00_1100_0000,
            0b00_1110_0000,
            0b00_1111_0000,
            0b00_1111_1000,
            0b00_1111_1000,
            0b00_1111_0000,
            0b00_1110_0000,
            0b00_1100_0000,
            0b00_1000_0000,
        ],
        PixelIcon::Pause => [
            0b00_0000_0000,
            0b01_1000_0110,
            0b01_1000_0110,
            0b01_1000_0110,
            0b01_1000_0110,
            0b01_1000_0110,
            0b01_1000_0110,
            0b01_1000_0110,
            0b01_1000_0110,
            0b00_0000_0000,
        ],
        PixelIcon::Loop => [
            0b00_0000_1000,
            0b01_1111_1100,
            0b10_0000_1000,
            0b10_0000_0000,
            0b10_0000_0001,
            0b10_0000_0001,
            0b00_0000_0001,
            0b00_1000_0001,
            0b01_1111_1110,
            0b00_1000_0000,
        ],
        PixelIcon::Mic => [
            0b00_0111_1000,
            0b00_1111_1100,
            0b00_1111_1100,
            0b00_1111_1100,
            0b00_0111_1000,
            0b01_0000_0010,
            0b00_1111_1100,
            0b00_0011_0000,
            0b00_0011_0000,
            0b00_1111_1100,
        ],
        PixelIcon::File => [
            0b01_1111_0000,
            0b01_0001_1000,
            0b01_0001_1100,
            0b01_0000_0100,
            0b01_0111_0100,
            0b01_0000_0100,
            0b01_0111_0100,
            0b01_0000_0100,
            0b01_0000_0100,
            0b01_1111_1100,
        ],
        PixelIcon::Wave => [
            0b00_0000_0000,
            0b00_1000_0000,
            0b01_0100_0000,
            0b01_0100_0000,
            0b10_0010_0001,
            0b10_0010_0001,
            0b00_0001_0100,
            0b00_0001_0100,
            0b00_0000_1000,
            0b00_0000_0000,
        ],
        PixelIcon::SpeakerOn => [
            0b00_0010_0000,
            0b00_0110_0010,
            0b01_1110_1001,
            0b01_1110_0101,
            0b01_1110_0101,
            0b01_1110_0101,
            0b01_1110_1001,
            0b00_0110_0010,
            0b00_0010_0000,
            0b00_0000_0000,
        ],
        PixelIcon::SpeakerMuted => [
            0b00_0010_0000,
            0b00_0110_0000,
            0b01_1110_1001,
            0b01_1110_0110,
            0b01_1110_0110,
            0b01_1110_1001,
            0b01_1110_0000,
            0b00_0110_0000,
            0b00_0010_0000,
            0b00_0000_0000,
        ],
        PixelIcon::SwapLr => [
            0b00_0000_1000,
            0b00_0000_1100,
            0b01_1111_1110,
            0b00_0000_1100,
            0b00_0000_1000,
            0b00_1000_0000,
            0b01_1000_0000,
            0b11_1111_1100,
            0b01_1000_0000,
            0b00_1000_0000,
        ],
        PixelIcon::SlidersEq => [
            0b00_1000_0100,
            0b00_1000_0100,
            0b01_1100_0100,
            0b00_1000_0100,
            0b00_1001_1100,
            0b00_1000_0100,
            0b00_1000_0100,
            0b00_1000_0100,
            0b00_1000_0100,
            0b00_0000_0000,
        ],
        PixelIcon::Refresh => [
            0b00_1111_1000,
            0b01_0000_1100,
            0b10_0001_1100,
            0b10_0000_0000,
            0b10_0000_0001,
            0b00_0000_0001,
            0b00_1110_0001,
            0b00_1100_0100,
            0b00_0111_1000,
            0b00_0000_0000,
        ],
        PixelIcon::Reset => [
            0b00_0111_1000,
            0b00_1000_0100,
            0b01_0000_0010,
            0b11_1000_0010,
            0b01_0000_0010,
            0b00_0000_0010,
            0b00_0000_0100,
            0b00_1111_1000,
            0b00_0000_0000,
            0b00_0000_0000,
        ],
        PixelIcon::Hpf => [
            0b00_0000_0000,
            0b00_0011_1110,
            0b00_0100_0000,
            0b00_1000_0000,
            0b00_1000_0000,
            0b01_0000_0000,
            0b01_0000_0000,
            0b10_0000_0000,
            0b10_0000_0000,
            0b00_0000_0000,
        ],
        PixelIcon::Lpf => [
            0b00_0000_0000,
            0b01_1111_0000,
            0b00_0000_1000,
            0b00_0000_0100,
            0b00_0000_0100,
            0b00_0000_0010,
            0b00_0000_0010,
            0b00_0000_0001,
            0b00_0000_0001,
            0b00_0000_0000,
        ],
        PixelIcon::Limiter => [
            0b00_0000_0000,
            0b11_1111_1111,
            0b00_0000_0000,
            0b00_0011_1110,
            0b00_0100_0000,
            0b00_1000_0000,
            0b01_0000_0000,
            0b10_0000_0000,
            0b00_0000_0000,
            0b00_0000_0000,
        ],
        PixelIcon::Gear => [
            0b00_0110_0000,
            0b01_0110_1000,
            0b00_1111_0000,
            0b11_1001_1100,
            0b11_1001_1100,
            0b00_1111_0000,
            0b01_0110_1000,
            0b00_0110_0000,
            0b00_0000_0000,
            0b00_0000_0000,
        ],
        PixelIcon::Headphone => [
            0b00_1111_1100,
            0b01_0000_0010,
            0b10_0000_0001,
            0b10_0000_0001,
            0b11_1000_0111,
            0b11_1000_0111,
            0b11_1000_0111,
            0b11_0000_0011,
            0b00_0000_0000,
            0b00_0000_0000,
        ],
        PixelIcon::Close => [
            0b00_0000_0000,
            0b01_0000_0010,
            0b00_1000_0100,
            0b00_0100_1000,
            0b00_0011_0000,
            0b00_0011_0000,
            0b00_0100_1000,
            0b00_1000_0100,
            0b01_0000_0010,
            0b00_0000_0000,
        ],
        PixelIcon::Upload => [
            0b00_0011_0000,
            0b00_0111_1000,
            0b00_1111_1100,
            0b00_0011_0000,
            0b00_0011_0000,
            0b00_0011_0000,
            0b10_0000_0001,
            0b10_0000_0001,
            0b11_1111_1111,
            0b00_0000_0000,
        ],
        PixelIcon::Save => [
            0b01_1111_1100,
            0b01_0111_0110,
            0b01_0111_0110,
            0b01_0000_0010,
            0b01_0000_0010,
            0b01_0111_1010,
            0b01_0111_1010,
            0b01_0111_1010,
            0b01_1111_1110,
            0b00_0000_0000,
        ],
        PixelIcon::Plus => [
            0b00_0000_0000,
            0b00_0011_0000,
            0b00_0011_0000,
            0b00_0011_0000,
            0b01_1111_1110,
            0b01_1111_1110,
            0b00_0011_0000,
            0b00_0011_0000,
            0b00_0011_0000,
            0b00_0000_0000,
        ],
        PixelIcon::Trash => [
            0b00_0111_1000,
            0b01_1111_1110,
            0b00_1000_0100,
            0b00_1010_1100,
            0b00_1010_1100,
            0b00_1010_1100,
            0b00_1010_1100,
            0b00_1000_0100,
            0b00_1111_1100,
            0b00_0000_0000,
        ],
    }
}

pub fn paint_pixel_icon(
    painter: &Painter,
    center: Pos2,
    size: f32,
    icon: PixelIcon,
    color: Color32,
) {
    let rows = icon_rows(icon);
    let cell = (size / (GRID as f32)).max(1.0);
    let origin_x = (center.x - size * 0.5).round();
    let origin_y = (center.y - size * 0.5).round();
    for (r, &bits) in rows.iter().enumerate() {
        let mut c = 0_usize;
        while c < GRID {
            let bit = 1_u16 << (GRID - 1 - c);
            if (bits & bit) == 0 {
                c += 1;
                continue;
            }
            let start_c = c;
            while c < GRID && (bits & (1_u16 << (GRID - 1 - c))) != 0 {
                c += 1;
            }
            let x0 = origin_x + (start_c as f32) * cell;
            let x1 = origin_x + (c as f32) * cell;
            let y0 = origin_y + (r as f32) * cell;
            let y1 = y0 + cell;
            painter.rect_filled(
                Rect::from_min_max(Pos2::new(x0, y0), Pos2::new(x1, y1)),
                Rounding::ZERO,
                color,
            );
        }
    }
}

pub fn icon_button(
    ui: &mut Ui,
    icon: PixelIcon,
    size: Vec2,
    active: bool,
    accent: Color32,
) -> Response {
    let (rect, response) = ui.allocate_exact_size(size, Sense::click());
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
    let border = if active {
        accent
    } else if pressed {
        PHOSPHOR_ACCENT
    } else if hovered {
        EDGE_STRONG
    } else {
        EDGE_LINE
    };
    let fg = if active || pressed {
        PHOSPHOR_BRIGHT
    } else if hovered {
        TEXT_PRIMARY
    } else {
        TEXT_SECONDARY
    };
    let painter = ui.painter();
    paint_rounded_pill_shell(painter, rect, RADIUS_SM, fill, Stroke::new(1.0_f32, border));
    let icon_sz = (size.x.min(size.y) - 10.0).clamp(10.0, 16.0);
    paint_pixel_icon(painter, rect.center(), icon_sz, icon, fg);
    response
}

pub fn icon_label_pill(
    ui: &mut Ui,
    icon: PixelIcon,
    label: &str,
    active: bool,
    accent: Color32,
) -> Response {
    let galley = ui.painter().layout_no_wrap(
        label.to_string(),
        egui::FontId::proportional(11.0),
        TEXT_PRIMARY,
    );
    let desired = Vec2::new(galley.size().x + 28.0, 22.0);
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
    let border = if active {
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
    let painter = ui.painter();
    paint_rounded_pill_shell(painter, rect, RADIUS_SM, fill, Stroke::new(1.0_f32, border));
    paint_pixel_icon(
        painter,
        Pos2::new(rect.left() + 11.0, rect.center().y),
        10.0,
        icon,
        draw_fg,
    );
    let galley =
        ui.painter()
            .layout_no_wrap(label.to_string(), egui::FontId::proportional(11.0), draw_fg);
    painter.galley(
        Pos2::new(
            (rect.left() + 20.0).round(),
            (rect.center().y - galley.size().y * 0.5).round(),
        ),
        galley,
        draw_fg,
    );
    response
}
