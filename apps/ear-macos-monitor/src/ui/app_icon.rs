use std::io::Cursor;

use egui::{ColorImage, Context, IconData, TextureHandle, TextureOptions};

const EAR_AUDIO_PNG_BYTES: &[u8] = include_bytes!("../../../../ear_audio.png");
const MACOS_APP_ICON_PNG_BYTES: &[u8] = include_bytes!("../../assets/macos_app_icon_1024.png");

pub struct DecodedAppIcon {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

fn decode_png_rgba(png_bytes: &[u8]) -> Option<DecodedAppIcon> {
    let mut decoder = png::Decoder::new(Cursor::new(png_bytes));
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

pub fn decode_official_app_icon() -> Option<DecodedAppIcon> {
    decode_png_rgba(EAR_AUDIO_PNG_BYTES)
}

pub fn decode_macos_hig_app_icon() -> Option<DecodedAppIcon> {
    decode_png_rgba(MACOS_APP_ICON_PNG_BYTES)
}

pub fn viewport_icon_data() -> Option<IconData> {
    let decoded = decode_macos_hig_app_icon().or_else(decode_official_app_icon)?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_viewport_icon_has_apple_hig_dimensions_and_padding() {
        let icon = viewport_icon_data();
        assert!(icon.is_some());
        if let Some(data) = icon {
            assert_eq!(data.width, 1024);
            assert_eq!(data.height, 1024);
            assert_eq!(data.rgba.len(), 1024 * 1024 * 4);
            let alpha_at = |x: usize, y: usize| data.rgba[(y * 1024 + x) * 4 + 3];
            assert_eq!(alpha_at(0, 0), 0);
            assert_eq!(alpha_at(512, 40), 0);
            assert_eq!(alpha_at(40, 512), 0);
            assert_eq!(alpha_at(512, 512), 255);
        }
    }
}
