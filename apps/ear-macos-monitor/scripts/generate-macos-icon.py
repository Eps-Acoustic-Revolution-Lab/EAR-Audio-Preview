#!/usr/bin/env python3
import math
import os
import sys
from PIL import Image, ImageFilter

CANVAS = 1024
BODY = 824
PAD = (CANVAS - BODY) // 2
CORNER_RADIUS = 185.4
CORNER_CONTINUITY_P = 2.55
SHADOW_OFFSET_Y = 12
SHADOW_BLUR_RADIUS = 25
SHADOW_OPACITY = 0.40


def squircle_sdf(x: float, y: float, half: float, corner_r: float) -> float:
    bx = half - corner_r
    qx = abs(x) - bx
    qy = abs(y) - bx
    if qx > 0.0 and qy > 0.0:
        nx = qx / corner_r
        ny = qy / corner_r
        norm = (nx ** CORNER_CONTINUITY_P + ny ** CORNER_CONTINUITY_P) ** (1.0 / CORNER_CONTINUITY_P)
        return (norm - 1.0) * corner_r
    return max(qx, qy) - corner_r


def build_squircle_masks(body_size: int) -> tuple[Image.Image, Image.Image]:
    half = body_size * 0.5
    corner_r = CORNER_RADIUS * (body_size / float(BODY))
    outer_mask = Image.new("L", (body_size, body_size), 0)
    rim_mask = Image.new("L", (body_size, body_size), 0)
    outer_px = outer_mask.load()
    rim_px = rim_mask.load()

    aa_px = 1.15
    rim_px_w = 1.6

    for y in range(body_size):
        py = (y + 0.5) - half
        for x in range(body_size):
            px = (x + 0.5) - half
            dist_px = squircle_sdf(px, py, half, corner_r)
            if dist_px <= -aa_px:
                outer_a = 255
            elif dist_px >= aa_px:
                outer_a = 0
            else:
                t = (aa_px - dist_px) / (2.0 * aa_px)
                outer_a = int(round(t * t * (3.0 - 2.0 * t) * 255.0))
            outer_px[x, y] = outer_a

            if outer_a > 0 and dist_px > -(rim_px_w + 1.5):
                inner_edge = (-dist_px) / rim_px_w
                if inner_edge <= 0.0:
                    rim_cov = 0.0
                elif inner_edge >= 1.0:
                    rim_cov = max(0.0, 1.0 - (inner_edge - 1.0) * 1.35)
                else:
                    rim_cov = inner_edge
                v_grad = 1.0 - (y / max(1, body_size - 1))
                top_weight = 0.28 + 0.72 * (v_grad ** 1.35)
                rim_px[x, y] = int(round(rim_cov * top_weight * (outer_a / 255.0) * 58.0))

    return outer_mask, rim_mask


def make_gradient_backdrop(size: int) -> Image.Image:
    bg = Image.new("RGBA", (size, size))
    px = bg.load()
    top = (14, 20, 17)
    bot = (6, 9, 7)
    denom = max(1, size - 1)
    for y in range(size):
        t = y / denom
        r = int(round(top[0] * (1.0 - t) + bot[0] * t))
        g = int(round(top[1] * (1.0 - t) + bot[1] * t))
        b = int(round(top[2] * (1.0 - t) + bot[2] * t))
        col = (r, g, b, 255)
        for x in range(size):
            px[x, y] = col
    return bg


def generate_macos_icon(src_path: str, dst_path: str) -> None:
    src = Image.open(src_path).convert("RGBA")
    bbox = src.getbbox()
    if bbox is None:
        raise RuntimeError(f"source icon is completely transparent: {src_path}")
    left, top, right, bottom = bbox
    inset = 2 if (right - left) > 64 and (bottom - top) > 64 else 0
    cropped = src.crop((left + inset, top + inset, right - inset, bottom - inset))
    artwork = cropped.resize((BODY, BODY), Image.Resampling.LANCZOS)

    body_img = make_gradient_backdrop(BODY)
    body_img.alpha_composite(artwork)

    outer_mask, rim_mask = build_squircle_masks(BODY)

    rim_overlay = Image.new("RGBA", (BODY, BODY), (218, 255, 232, 0))
    rim_overlay.putalpha(rim_mask)
    body_img.alpha_composite(rim_overlay)
    body_img.putalpha(outer_mask)

    canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))

    shadow_alpha = Image.new("L", (CANVAS, CANVAS), 0)
    shadow_alpha.paste(outer_mask, (PAD, PAD + SHADOW_OFFSET_Y))
    shadow_alpha = shadow_alpha.filter(ImageFilter.GaussianBlur(radius=SHADOW_BLUR_RADIUS))
    shadow_alpha = shadow_alpha.point(lambda a: int(round(a * SHADOW_OPACITY)))
    shadow_layer = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    shadow_layer.putalpha(shadow_alpha)

    canvas.alpha_composite(shadow_layer)
    canvas.alpha_composite(body_img, (PAD, PAD))

    os.makedirs(os.path.dirname(os.path.abspath(dst_path)), exist_ok=True)
    canvas.save(dst_path, format="PNG", optimize=True)


def main() -> int:
    if len(sys.argv) != 3:
        sys.stderr.write("Usage: generate-macos-icon.py <source_png> <output_1024_png>\n")
        return 2
    generate_macos_icon(sys.argv[1], sys.argv[2])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
