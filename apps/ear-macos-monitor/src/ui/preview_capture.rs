use std::env;
use std::fs::{self, File};
use std::io::BufWriter;
use std::path::{Path, PathBuf};

use egui::{ColorImage, Context, Event, ViewportCommand};

pub struct PreviewCaptureState {
    target_path: Option<PathBuf>,
    demo_preset: String,
    warmup_frames: u32,
    frame_count: u32,
    requested: bool,
    captured: bool,
}

impl PreviewCaptureState {
    pub fn from_env() -> Self {
        let target_path = env::var_os("EAR_CAPTURE_SCREENSHOT")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let demo_preset = env::var("EAR_CAPTURE_DEMO").unwrap_or_default();
        let warmup_frames = env::var("EAR_CAPTURE_FRAMES")
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(45)
            .clamp(4, 240);
        Self {
            target_path,
            demo_preset,
            warmup_frames,
            frame_count: 0,
            requested: false,
            captured: false,
        }
    }

    pub fn is_active(&self) -> bool {
        self.target_path.is_some()
    }

    pub fn demo_preset(&self) -> &str {
        &self.demo_preset
    }

    pub fn step(&mut self, ctx: &Context) {
        let Some(path) = self.target_path.clone() else {
            return;
        };
        if self.captured {
            ctx.send_viewport_cmd(ViewportCommand::Close);
            return;
        }
        let mut received: Option<std::sync::Arc<ColorImage>> = None;
        ctx.input(|i| {
            for event in &i.raw.events {
                if let Event::Screenshot { image, .. } = event {
                    received = Some(std::sync::Arc::clone(image));
                }
            }
        });
        if let Some(image) = received {
            let _ = write_color_image_png(&path, &image);
            self.captured = true;
            ctx.send_viewport_cmd(ViewportCommand::Close);
            return;
        }
        self.frame_count = self.frame_count.saturating_add(1);
        if !self.requested && self.frame_count >= self.warmup_frames {
            self.requested = true;
            ctx.send_viewport_cmd(ViewportCommand::Screenshot);
        }
    }
}

pub fn write_color_image_png(path: &Path, image: &ColorImage) -> Result<(), String> {
    let width = image.size[0];
    let height = image.size[1];
    if width == 0 || height == 0 {
        return Err("empty image".to_string());
    }
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let file = File::create(path).map_err(|err| err.to_string())?;
    let writer = BufWriter::new(file);
    let mut encoder = png::Encoder::new(writer, width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut png_writer = encoder.write_header().map_err(|err| err.to_string())?;
    let mut rgba = Vec::with_capacity(width * height * 4);
    for px in &image.pixels {
        rgba.extend_from_slice(&px.to_srgba_unmultiplied());
    }
    png_writer
        .write_image_data(&rgba)
        .map_err(|err| err.to_string())
}
