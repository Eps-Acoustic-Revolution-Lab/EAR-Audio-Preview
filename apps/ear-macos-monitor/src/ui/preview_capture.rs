use std::env;
use std::fs;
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
    let bytes = encode_rgba_png(width as u32, height as u32, &image.pixels)?;
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(path, bytes).map_err(|err| err.to_string())
}

fn encode_rgba_png(width: u32, height: u32, pixels: &[egui::Color32]) -> Result<Vec<u8>, String> {
    let expected = (width as usize).saturating_mul(height as usize);
    if pixels.len() < expected {
        return Err("pixel buffer shorter than dimensions".to_string());
    }
    let row_bytes = (width as usize).saturating_mul(4);
    let mut raw = Vec::with_capacity((row_bytes + 1).saturating_mul(height as usize));
    for y in 0..(height as usize) {
        raw.push(0_u8);
        let row = &pixels[y * (width as usize)..(y + 1) * (width as usize)];
        for px in row {
            let rgba = px.to_srgba_unmultiplied();
            raw.extend_from_slice(&rgba);
        }
    }
    let zlib_data = build_stored_zlib(&raw);
    let mut out = Vec::with_capacity(zlib_data.len() + 64);
    out.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    let mut ihdr = [0_u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 8;
    ihdr[9] = 6;
    append_png_chunk(&mut out, *b"IHDR", &ihdr);
    append_png_chunk(&mut out, *b"IDAT", &zlib_data);
    append_png_chunk(&mut out, *b"IEND", &[]);
    Ok(out)
}

fn build_stored_zlib(raw: &[u8]) -> Vec<u8> {
    const MAX_BLOCK: usize = 65_535;
    let blocks = raw.len().div_ceil(MAX_BLOCK).max(1);
    let mut out = Vec::with_capacity(raw.len() + blocks * 5 + 6);
    out.push(0x78);
    out.push(0x01);
    let mut offset = 0_usize;
    let mut idx = 0_usize;
    while idx < blocks {
        let end = (offset + MAX_BLOCK).min(raw.len());
        let chunk = &raw[offset..end];
        let is_final = if idx + 1 == blocks { 1_u8 } else { 0_u8 };
        let len = chunk.len() as u16;
        let nlen = !len;
        out.push(is_final);
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&nlen.to_le_bytes());
        out.extend_from_slice(chunk);
        offset = end;
        idx += 1;
    }
    let adler = adler32(raw);
    out.extend_from_slice(&adler.to_be_bytes());
    out
}

fn append_png_chunk(out: &mut Vec<u8>, tag: [u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(&tag);
    out.extend_from_slice(data);
    let crc = crc32_tag_and_data(&tag, data);
    out.extend_from_slice(&crc.to_be_bytes());
}

fn adler32(data: &[u8]) -> u32 {
    let mut a = 1_u32;
    let mut b = 0_u32;
    for &byte in data {
        a = (a + u32::from(byte)) % 65_521;
        b = (b + a) % 65_521;
    }
    (b << 16) | a
}

fn crc32_tag_and_data(tag: &[u8; 4], data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFF_u32;
    for &byte in tag.iter().chain(data.iter()) {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}
