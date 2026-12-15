use egui::epaint::Mesh;
use egui::{
    Align, Align2, Color32, FontId, Layout, Painter, Pos2, Rect, RichText, Rounding, Sense, Shape,
    Stroke, Ui, Vec2,
};

use crate::metering::{ChannelMeterReading, MeterChannelMode, TelemetrySnapshot};
use crate::ui::pixel_canvas::{push_solid_quad, DotMatrixTextures};
use crate::ui::pixel_theme::{
    paint_hardware_well, segmented_pill, segmented_track_frame, with_alpha, EDGE_LINE, FONT_BODY,
    FONT_MICRO, PHOSPHOR_ACCENT, PHOSPHOR_BRIGHT, RADIUS_MD, RADIUS_SM, SIGNAL_AMBER, SIGNAL_OK,
    SIGNAL_RED, SURFACE_0, SURFACE_2, TEXT_FAINT, TEXT_PRIMARY, TEXT_SECONDARY,
};

const MIN_DB: f32 = -60.0;
const MAX_DB: f32 = 6.0;
const SCALE_TICKS: [(f32, &str); 10] = [
    (6.0, "+6"),
    (0.0, "0"),
    (-3.0, "-3"),
    (-6.0, "-6"),
    (-12.0, "-12"),
    (-18.0, "-18"),
    (-24.0, "-24"),
    (-36.0, "-36"),
    (-48.0, "-48"),
    (-60.0, "-60"),
];

pub fn render_level_meter(
    ui: &mut Ui,
    snapshot: &TelemetrySnapshot,
    mode: &mut MeterChannelMode,
    textures: &DotMatrixTextures,
) -> bool {
    let mut clear_clicked = false;

    ui.vertical(|ui| {
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("Levels")
                    .size(FONT_BODY)
                    .color(TEXT_SECONDARY),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                segmented_track_frame().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 1.0;
                        if segmented_pill(ui, "M/S", *mode == MeterChannelMode::Ms).clicked() {
                            *mode = MeterChannelMode::Ms;
                        }
                        if segmented_pill(ui, "L/R", *mode == MeterChannelMode::Lr).clicked() {
                            *mode = MeterChannelMode::Lr;
                        }
                    });
                });
            });
        });

        ui.add_space(5.0);

        let (meters, labels) = match *mode {
            MeterChannelMode::Lr => (snapshot.lr_meters, ["L", "R"]),
            MeterChannelMode::Ms => (snapshot.ms_meters, ["M", "S"]),
        };

        let avail = ui.available_size();
        let footer_reserve = 50.0_f32;
        let desired = Vec2::new(avail.x.max(106.0), (avail.y - footer_reserve).max(180.0));
        let (rect, response) = ui.allocate_exact_size(desired, Sense::click());
        if response.clicked() {
            clear_clicked = true;
        }
        let painter = ui.painter();
        paint_hardware_well(painter, rect, RADIUS_MD);
        let well_clipped = painter.with_clip_rect(rect.shrink(1.5));

        let pad = 8.0_f32;
        let clip_h = 12.0_f32;
        let scale_w = 24.0_f32;
        let bar_top = rect.top() + pad + clip_h + 6.0;
        let bar_bottom = rect.bottom() - pad;
        let bar_h = (bar_bottom - bar_top).max(40.0);
        let bars_left = rect.left() + pad;
        let bars_w = (rect.width() - pad * 2.0 - scale_w - 4.0).max(34.0);
        let gap = 6.0_f32;
        let single_w = ((bars_w - gap) * 0.5).max(14.0);

        for (ch, reading) in meters.iter().enumerate() {
            let x0 = bars_left + (ch as f32) * (single_w + gap);
            let clip_rect = Rect::from_min_max(
                Pos2::new(x0, rect.top() + pad),
                Pos2::new(x0 + single_w, rect.top() + pad + clip_h),
            );
            let bar_rect =
                Rect::from_min_max(Pos2::new(x0, bar_top), Pos2::new(x0 + single_w, bar_bottom));
            paint_channel_column(&well_clipped, bar_rect, clip_rect, reading, textures);
        }

        for (tick_db, tick_text) in SCALE_TICKS {
            let y = db_to_y(tick_db, bar_top, bar_h);
            let groove_col = if tick_db == 0.0 {
                with_alpha(PHOSPHOR_ACCENT, 85)
            } else {
                with_alpha(SURFACE_0, 185)
            };
            well_clipped.line_segment(
                [Pos2::new(bars_left, y), Pos2::new(bars_left + bars_w, y)],
                Stroke::new(1.0_f32, groove_col),
            );
            let tick_col = if tick_db >= 0.0 {
                TEXT_SECONDARY
            } else {
                TEXT_FAINT
            };
            well_clipped.text(
                Pos2::new(rect.right() - 5.0, y),
                Align2::RIGHT_CENTER,
                tick_text,
                FontId::monospace(9.0),
                tick_col,
            );
        }

        ui.add_space(5.0);
        paint_meter_footer(ui, &meters, labels);
    });

    clear_clicked
}

fn paint_channel_column(
    painter: &Painter,
    bar_rect: Rect,
    clip_rect: Rect,
    reading: &ChannelMeterReading,
    textures: &DotMatrixTextures,
) {
    let clip_fill = if reading.clipped {
        SIGNAL_RED
    } else {
        SURFACE_2
    };
    let clip_stroke = if reading.clipped {
        PHOSPHOR_BRIGHT
    } else {
        EDGE_LINE
    };
    painter.rect(
        clip_rect.shrink(0.5),
        Rounding::same(RADIUS_SM - 1.5),
        clip_fill,
        Stroke::new(1.0_f32, clip_stroke),
    );

    painter.rect(
        bar_rect.shrink(0.5),
        Rounding::same(3.0),
        SURFACE_0,
        Stroke::new(1.0_f32, EDGE_LINE),
    );
    let inner = bar_rect.shrink(2.0);
    if inner.width() <= 2.0 || inner.height() <= 6.0 {
        return;
    }

    let inner_clipped = painter.with_clip_rect(inner);
    textures.paint_hatch(&inner_clipped, inner, with_alpha(PHOSPHOR_ACCENT, 22));

    let cell_h = 3.0_f32;
    let gap_y = 1.5_f32;
    let rows = ((inner.height() + gap_y) / (cell_h + gap_y))
        .floor()
        .max(1.0) as usize;
    let step_y = if rows > 1 {
        (inner.height() - cell_h) / ((rows - 1) as f32)
    } else {
        cell_h
    };
    let peak_y = db_to_y(reading.peak_db, inner.top(), inner.height());
    let rms_y = db_to_y(reading.rms_db, inner.top(), inner.height());

    let col_gap = 1.5_f32;
    let half_w = ((inner.width() - col_gap) * 0.5).max(3.0);
    let left_x0 = inner.left();
    let right_x0 = inner.left() + half_w + col_gap;

    let mut led_mesh = Mesh::default();
    led_mesh.vertices.reserve(rows * 8);
    led_mesh.indices.reserve(rows * 12);
    for row in 0..rows {
        let y = inner.bottom() - cell_h - (row as f32) * step_y;
        let row_center_y = y + cell_h * 0.5;
        let row_db = y_to_db(row_center_y, inner.top(), inner.height());
        let base_col = band_led_color(row_db);
        if row_center_y >= peak_y {
            let is_rms = row_center_y >= rms_y;
            let outer_alpha = if is_rms { 232 } else { 118 };
            let col = with_alpha(base_col, outer_alpha);
            let r_left = Rect::from_min_size(Pos2::new(left_x0, y), Vec2::new(half_w, cell_h));
            let r_right = Rect::from_min_size(Pos2::new(right_x0, y), Vec2::new(half_w, cell_h));
            push_solid_quad(&mut led_mesh, r_left, col);
            push_solid_quad(&mut led_mesh, r_right, col);
        }
    }
    if !led_mesh.indices.is_empty() {
        inner_clipped.add(Shape::mesh(led_mesh));
    }

    if reading.peak_db > MIN_DB + 0.5 {
        let cap_y = peak_y.clamp(inner.top(), inner.bottom() - 2.0);
        inner_clipped.rect_filled(
            Rect::from_min_max(
                Pos2::new(inner.left(), cap_y),
                Pos2::new(inner.right(), cap_y + 2.0),
            ),
            Rounding::same(0.5),
            with_alpha(PHOSPHOR_BRIGHT, 235),
        );
    }

    if reading.peak_hold_db > MIN_DB + 0.5 {
        let hold_y = db_to_y(reading.peak_hold_db, inner.top(), inner.height())
            .clamp(inner.top() + 0.8, inner.bottom() - 0.8);
        let hold_col = if reading.peak_hold_db >= 0.0 {
            SIGNAL_RED
        } else {
            PHOSPHOR_BRIGHT
        };
        inner_clipped.line_segment(
            [
                Pos2::new(inner.left(), hold_y),
                Pos2::new(inner.right(), hold_y),
            ],
            Stroke::new(1.6_f32, hold_col),
        );
    }
}

fn paint_meter_footer(ui: &mut Ui, meters: &[ChannelMeterReading; 2], labels: [&str; 2]) {
    let w = ui.available_width().max(104.0);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(w, 40.0), Sense::hover());
    let painter = ui.painter();
    painter.rect(
        rect.shrink(0.5),
        Rounding::same(RADIUS_SM),
        SURFACE_0,
        Stroke::new(1.0_f32, EDGE_LINE),
    );
    let mid_x = rect.center().x;
    painter.line_segment(
        [
            Pos2::new(mid_x, rect.top() + 4.0),
            Pos2::new(mid_x, rect.bottom() - 4.0),
        ],
        Stroke::new(1.0_f32, EDGE_LINE),
    );

    for ch in 0..2 {
        let cell_left = if ch == 0 {
            rect.left() + 5.0
        } else {
            mid_x + 5.0
        };
        let lbl_col = if meters[ch].clipped {
            SIGNAL_RED
        } else {
            TEXT_PRIMARY
        };
        painter.text(
            Pos2::new(cell_left, rect.top() + 5.0),
            Align2::LEFT_TOP,
            labels[ch],
            FontId::monospace(FONT_MICRO),
            lbl_col,
        );
        painter.text(
            Pos2::new(cell_left, rect.top() + 17.0),
            Align2::LEFT_TOP,
            format!("R {}", format_db(meters[ch].rms_db)),
            FontId::monospace(9.0),
            TEXT_SECONDARY,
        );
        painter.text(
            Pos2::new(cell_left, rect.top() + 28.0),
            Align2::LEFT_TOP,
            format!("P {}", format_db(meters[ch].peak_hold_db)),
            FontId::monospace(9.0),
            TEXT_FAINT,
        );
    }
}

fn db_to_y(db: f32, top: f32, height: f32) -> f32 {
    let norm = ((db.clamp(MIN_DB, MAX_DB) - MIN_DB) / (MAX_DB - MIN_DB)).clamp(0.0, 1.0);
    top + height * (1.0 - norm)
}

fn y_to_db(y: f32, top: f32, height: f32) -> f32 {
    let norm = (1.0 - (y - top) / height.max(1.0)).clamp(0.0, 1.0);
    MIN_DB + norm * (MAX_DB - MIN_DB)
}

fn band_led_color(db: f32) -> Color32 {
    if db >= -3.0 {
        SIGNAL_RED
    } else if db >= -6.0 {
        SIGNAL_AMBER
    } else {
        SIGNAL_OK
    }
}

fn format_db(db: f32) -> String {
    if db <= -90.0 {
        "--.-".to_string()
    } else {
        format!("{db:.1}")
    }
}
