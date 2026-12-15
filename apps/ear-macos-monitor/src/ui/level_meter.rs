use egui::{Align2, Color32, FontId, Pos2, Rect, RichText, Rounding, Sense, Stroke, Ui, Vec2};

use crate::metering::{ChannelMeterReading, MeterChannelMode, TelemetrySnapshot};
use crate::ui::theme::{
    toggle_pill, ACCENT_CYAN, BG_CARD, BG_WELL, BORDER_SUBTLE, GRID_LINE, SIGNAL_AMBER,
    SIGNAL_GREEN, SIGNAL_RED, TEXT_MUTED, TEXT_PRIMARY, TEXT_SECONDARY,
};

const MIN_DB: f32 = -60.0;
const MAX_DB: f32 = 0.0;
const SCALE_TICKS: [f32; 9] = [0.0, -3.0, -6.0, -12.0, -18.0, -24.0, -36.0, -48.0, -60.0];

pub fn render_level_meter(
    ui: &mut Ui,
    snapshot: &TelemetrySnapshot,
    mode: &mut MeterChannelMode,
) -> bool {
    let mut clear_clicked = false;
    ui.vertical(|ui| {
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("LEVELS")
                    .monospace()
                    .strong()
                    .size(11.0)
                    .color(TEXT_SECONDARY),
            );
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let mode_lbl = match *mode {
                    MeterChannelMode::Lr => "L/R",
                    MeterChannelMode::Ms => "M/S",
                };
                if toggle_pill(ui, mode_lbl, true, ACCENT_CYAN)
                    .on_hover_text("Toggle L/R and M/S metering")
                    .clicked()
                {
                    *mode = match *mode {
                        MeterChannelMode::Lr => MeterChannelMode::Ms,
                        MeterChannelMode::Ms => MeterChannelMode::Lr,
                    };
                }
            });
        });
        ui.add_space(4.0);

        let (meters, labels) = match *mode {
            MeterChannelMode::Lr => (snapshot.lr_meters, ["L", "R"]),
            MeterChannelMode::Ms => (snapshot.ms_meters, ["M", "S"]),
        };

        let avail = ui.available_size();
        let desired = Vec2::new(avail.x.max(96.0), (avail.y - 44.0).max(180.0));
        let (rect, response) = ui.allocate_exact_size(desired, Sense::click());
        if response.clicked() {
            clear_clicked = true;
        }
        let painter = ui.painter_at(rect);
        painter.rect(
            rect,
            Rounding::same(4.0),
            BG_WELL,
            Stroke::new(1.0_f32, BORDER_SUBTLE),
        );

        let clip_row_h = 18.0;
        let footer_h = 20.0;
        let pad = 8.0;
        let scale_w = 28.0;
        let bar_top = rect.top() + pad + clip_row_h;
        let bar_bottom = rect.bottom() - pad - footer_h;
        let bar_h = (bar_bottom - bar_top).max(20.0);
        let bars_left = rect.left() + pad;
        let bars_w = (rect.width() - pad * 2.0 - scale_w).max(28.0);
        let gap = 6.0;
        let single_w = ((bars_w - gap) * 0.5).max(10.0);

        for tick_db in SCALE_TICKS {
            let y = db_to_y(tick_db, bar_top, bar_h);
            painter.line_segment(
                [Pos2::new(bars_left, y), Pos2::new(bars_left + bars_w, y)],
                Stroke::new(1.0_f32, GRID_LINE),
            );
            painter.text(
                Pos2::new(rect.right() - 4.0, y),
                Align2::RIGHT_CENTER,
                format!("{tick_db:.0}"),
                FontId::monospace(9.0),
                TEXT_MUTED,
            );
        }

        for ch in 0..2 {
            let x0 = bars_left + (ch as f32) * (single_w + gap);
            let bar_rect =
                Rect::from_min_max(Pos2::new(x0, bar_top), Pos2::new(x0 + single_w, bar_bottom));
            let clip_rect = Rect::from_min_max(
                Pos2::new(x0, rect.top() + pad),
                Pos2::new(x0 + single_w, bar_top - 4.0),
            );
            paint_channel_bar(&painter, bar_rect, clip_rect, &meters[ch]);
            painter.text(
                Pos2::new(bar_rect.center().x, bar_bottom + 11.0),
                Align2::CENTER_CENTER,
                labels[ch],
                FontId::monospace(10.5),
                TEXT_PRIMARY,
            );
        }

        ui.add_space(4.0);
        ui.horizontal(|ui| {
            let p0 = format_db(meters[0].peak_hold_db);
            let p1 = format_db(meters[1].peak_hold_db);
            ui.label(
                RichText::new(format!("{p0} / {p1}"))
                    .monospace()
                    .size(10.0)
                    .color(TEXT_SECONDARY),
            );
        });
        if toggle_pill(
            ui,
            "CLR CLIP",
            meters[0].clipped || meters[1].clipped,
            SIGNAL_RED,
        )
        .clicked()
        {
            clear_clicked = true;
        }
    });
    clear_clicked
}

fn paint_channel_bar(
    painter: &egui::Painter,
    bar_rect: Rect,
    clip_rect: Rect,
    reading: &ChannelMeterReading,
) {
    let clip_fill = if reading.clipped { SIGNAL_RED } else { BG_CARD };
    painter.rect_filled(clip_rect, Rounding::same(2.0), clip_fill);
    painter.rect_stroke(
        clip_rect,
        Rounding::same(2.0),
        Stroke::new(1.0_f32, BORDER_SUBTLE),
    );

    painter.rect_filled(bar_rect, Rounding::same(2.0), Color32::from_rgb(10, 15, 24));
    let bar_h = bar_rect.height();

    paint_segmented_level(painter, bar_rect, reading.peak_db, 230);
    let rms_y = db_to_y(reading.rms_db, bar_rect.top(), bar_h);
    if rms_y < bar_rect.bottom() - 1.0 {
        let rms_rect = Rect::from_min_max(
            Pos2::new(bar_rect.left() + 2.0, rms_y),
            Pos2::new(bar_rect.right() - 2.0, bar_rect.bottom()),
        );
        painter.rect_filled(
            rms_rect,
            Rounding::ZERO,
            Color32::from_rgba_unmultiplied(232, 240, 250, 72),
        );
    }

    if reading.peak_hold_db > MIN_DB + 0.5 {
        let hold_y = db_to_y(reading.peak_hold_db, bar_rect.top(), bar_h);
        let hold_color = level_color(reading.peak_hold_db);
        painter.line_segment(
            [
                Pos2::new(bar_rect.left(), hold_y),
                Pos2::new(bar_rect.right(), hold_y),
            ],
            Stroke::new(2.0_f32, hold_color),
        );
    }
}

fn paint_segmented_level(painter: &egui::Painter, bar_rect: Rect, level_db: f32, alpha: u8) {
    let clamped = level_db.clamp(MIN_DB, MAX_DB);
    if clamped <= MIN_DB + 0.1 {
        return;
    }
    let bar_h = bar_rect.height();
    let bands = [
        (MIN_DB, -12.0, SIGNAL_GREEN),
        (-12.0, -3.0, SIGNAL_AMBER),
        (-3.0, MAX_DB, SIGNAL_RED),
    ];
    for (lo, hi, color) in bands {
        if clamped <= lo {
            continue;
        }
        let seg_top_db = clamped.min(hi);
        let y_top = db_to_y(seg_top_db, bar_rect.top(), bar_h);
        let y_bot = db_to_y(lo, bar_rect.top(), bar_h);
        if y_bot > y_top {
            let seg = Rect::from_min_max(
                Pos2::new(bar_rect.left() + 1.0, y_top),
                Pos2::new(bar_rect.right() - 1.0, y_bot),
            );
            let tinted = Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), alpha);
            painter.rect_filled(seg, Rounding::ZERO, tinted);
        }
    }
}

fn db_to_y(db: f32, top: f32, height: f32) -> f32 {
    let norm = ((db.clamp(MIN_DB, MAX_DB) - MIN_DB) / (MAX_DB - MIN_DB)).clamp(0.0, 1.0);
    top + height * (1.0 - norm)
}

fn level_color(db: f32) -> Color32 {
    if db >= -3.0 {
        SIGNAL_RED
    } else if db >= -12.0 {
        SIGNAL_AMBER
    } else {
        TEXT_PRIMARY
    }
}

fn format_db(db: f32) -> String {
    if db <= -90.0 {
        "-inf".to_string()
    } else {
        format!("{db:+.1}")
    }
}
