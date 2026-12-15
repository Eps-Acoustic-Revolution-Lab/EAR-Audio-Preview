use std::io::Cursor;

use egui::{ColorImage, Context, IconData, TextureHandle, TextureOptions};

const EAR_AUDIO_PNG_BYTES: &[u8] = include_bytes!("../../../../ear_audio.png");

pub struct DecodedAppIcon {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

pub fn decode_official_app_icon() -> Option<DecodedAppIcon> {
    let mut decoder = png::Decoder::new(Cursor::new(EAR_AUDIO_PNG_BYTES));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let buf_size = reader.output_buffer_size()?;
    let mut buf = vec![0_u8; buf_size];
    let info = reader.next_frame(&mut buf).ok()?;
    let bytes = &buf[..info.buffer_size()];
    let rgba = match info.color_type {
        png::ColorType::Rgba => bytes.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((info.width as usize) * (info.height as usize) * 4);
            for &[r, g, b] in bytes.as_chunks::<3>().0 {
                out.extend_from_slice(&[r, g, b, 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity((info.width as usize) * (info.height as usize) * 4);
            for &[g, a] in bytes.as_chunks::<2>().0 {
                out.extend_from_slice(&[g, g, g, a]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity((info.width as usize) * (info.height as usize) * 4);
            for &g in bytes {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        png::ColorType::Indexed => return None,
    };
    Some(DecodedAppIcon {
        width: info.width,
        height: info.height,
        rgba,
    })
}

pub fn viewport_icon_data() -> Option<IconData> {
    let decoded = decode_official_app_icon()?;
    Some(IconData {
        rgba: decoded.rgba,
        width: decoded.width,
        height: decoded.height,
    })
}

pub fn load_toolbar_icon_texture(ctx: &Context) -> Option<TextureHandle> {
    let decoded = decode_official_app_icon()?;
    let color_image = ColorImage::from_rgba_unmultiplied(
        [decoded.width as usize, decoded.height as usize],
        &decoded.rgba,
    );
    Some(ctx.load_texture("ear_official_app_icon", color_image, TextureOptions::LINEAR))
}
