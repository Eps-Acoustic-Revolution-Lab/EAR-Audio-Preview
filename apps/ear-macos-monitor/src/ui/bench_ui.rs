use std::time::Instant;

use egui::{Context, Pos2, RawInput, Rect, Vec2};
use serde::Serialize;

use crate::ui::app::EarMonitorApp;

const WARMUP_FRAMES: usize = 12;
const MEASURED_FRAMES: usize = 180;
const FRAME_BUDGET_MS: f64 = 1000.0 / 60.0;
const MAX_MEAN_MS: f64 = 2.0;

#[derive(Debug, Serialize)]
pub struct BenchUi60HzReport {
    pub target_hz: f64,
    pub frame_budget_ms: f64,
    pub viewport_px: [u32; 2],
    pub warmup_frames: usize,
    pub measured_frames: usize,
    pub min_ms: f64,
    pub mean_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub max_ms: f64,
    pub budget_pct: f64,
    pub avg_primitives: f64,
    pub passed: bool,
}

pub fn run_bench_ui_60hz() -> Result<(), String> {
    let mut app = EarMonitorApp::new(None)?;
    let ctx = Context::default();
    let screen_rect = Rect::from_min_size(Pos2::ZERO, Vec2::new(1240.0, 800.0));
    let dt_sec = 1.0_f32 / 60.0_f32;
    let mut sim_time = 0.0_f64;

    for _ in 0..WARMUP_FRAMES {
        let mut input = RawInput {
            screen_rect: Some(screen_rect),
            time: Some(sim_time),
            predicted_dt: dt_sec,
            ..Default::default()
        };
        input.focused = true;
        let out = ctx.run(input, |c| {
            app.render_ui_frame(c, dt_sec);
        });
        let _ = ctx.tessellate(out.shapes, 2.0);
        sim_time += f64::from(dt_sec);
    }

    let mut samples_ms = Vec::with_capacity(MEASURED_FRAMES);
    let mut total_primitives = 0_usize;

    for _ in 0..MEASURED_FRAMES {
        let mut input = RawInput {
            screen_rect: Some(screen_rect),
            time: Some(sim_time),
            predicted_dt: dt_sec,
            ..Default::default()
        };
        input.focused = true;
        let t0 = Instant::now();
        let out = ctx.run(input, |c| {
            app.render_ui_frame(c, dt_sec);
        });
        let clipped = ctx.tessellate(out.shapes, 2.0);
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        total_primitives = total_primitives.saturating_add(clipped.len());
        samples_ms.push(elapsed_ms);
        sim_time += f64::from(dt_sec);
    }

    samples_ms.sort_by(|a, b| a.total_cmp(b));
    let min_ms = samples_ms.first().copied().unwrap_or(0.0);
    let max_ms = samples_ms.last().copied().unwrap_or(0.0);
    let mean_ms = samples_ms.iter().sum::<f64>() / (samples_ms.len().max(1) as f64);
    let p95_idx = ((samples_ms.len() as f64) * 0.95).floor() as usize;
    let p99_idx = ((samples_ms.len() as f64) * 0.99).floor() as usize;
    let p95_ms = samples_ms
        .get(p95_idx.min(samples_ms.len().saturating_sub(1)))
        .copied()
        .unwrap_or(max_ms);
    let p99_ms = samples_ms
        .get(p99_idx.min(samples_ms.len().saturating_sub(1)))
        .copied()
        .unwrap_or(max_ms);
    let avg_primitives = (total_primitives as f64) / (MEASURED_FRAMES as f64);
    let passed = mean_ms < MAX_MEAN_MS;

    let report = BenchUi60HzReport {
        target_hz: 60.0,
        frame_budget_ms: FRAME_BUDGET_MS,
        viewport_px: [1240, 800],
        warmup_frames: WARMUP_FRAMES,
        measured_frames: MEASURED_FRAMES,
        min_ms,
        mean_ms,
        p95_ms,
        p99_ms,
        max_ms,
        budget_pct: (mean_ms / FRAME_BUDGET_MS) * 100.0,
        avg_primitives,
        passed,
    };

    let json = serde_json::to_string_pretty(&report).map_err(|err| err.to_string())?;
    println!("{json}");
    if passed {
        Ok(())
    } else {
        Err(format!(
            "UI 60Hz frame mean {mean_ms:.3} ms exceeded {MAX_MEAN_MS:.1} ms target"
        ))
    }
}
