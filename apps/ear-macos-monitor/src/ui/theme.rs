use egui::Color32;

pub use crate::ui::pixel_theme::{
    apply_cockpit_theme, hardware_pill as toggle_pill, EDGE_LINE as BORDER_SUBTLE,
    EDGE_STRONG as BORDER_STRONG, GRID_LINE, PHOSPHOR_ACCENT as ACCENT_CYAN,
    PHOSPHOR_DIM_BG as ACCENT_CYAN_DIM, SIGNAL_AMBER, SIGNAL_OK as SIGNAL_GREEN, SIGNAL_RED,
    SIGNAL_TEAL as SIGNAL_PURPLE, SURFACE_0 as BG_DEEP, SURFACE_0 as BG_WELL,
    SURFACE_1 as BG_PANEL, SURFACE_2 as BG_CARD, TEXT_FAINT as TEXT_MUTED, TEXT_PRIMARY,
    TEXT_SECONDARY,
};

pub fn surface_tint(color: Color32, alpha: u8) -> Color32 {
    crate::ui::pixel_theme::with_alpha(color, alpha)
}
