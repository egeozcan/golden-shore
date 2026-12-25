"""
Processes raw Nano Banana photorealistic albedo textures into:
 - Seamless 1024x1024 tileable albedo (using toroidal offset + diamond cross-fade blending)
 - Crisp tangent-space Sobel normal map (multi-scale micro + meso detail)
 - Physically plausible roughness map (derived from local luminance & micro-contrast)
Saved as crisp WebP in public/textures/ for fast web loading.
"""
import os
import math
from PIL import Image, ImageFilter

RAW_DIR = "/mnt/fourtibi/code/golden-shore/raw_textures"
OUT_DIR = "/mnt/fourtibi/code/golden-shore/public/textures"
SIZE = 1024


def make_seamless(img: Image.Image) -> Image.Image:
    """Make an image seamlessly tileable via 50% wrap + diamond feathered blend."""
    img = img.convert("RGB").resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    w, h = img.size

    # Shift image by half width & height so original seams move to center
    shifted = Image.new("RGB", (w, h))
    hw, hh = w // 2, h // 2
    shifted.paste(img.crop((hw, hh, w, h)), (0, 0))
    shifted.paste(img.crop((0, hh, hw, h)), (hw, 0))
    shifted.paste(img.crop((hw, 0, w, hh)), (0, hh))
    shifted.paste(img.crop((0, 0, hw, hh)), (hw, hh))

    # Build smooth diamond/cosine mask that is 255 in the center and 0 at edges
    # Using a raised cosine window preserves maximum interior detail while removing seams
    mask = Image.new("L", (w, h))
    mpx = mask.load()
    for y in range(h):
        ny = abs((y - hh) / hh)  # 0 at center, 1 at edge
        wy = 0.5 * (1.0 + math.cos(math.pi * min(1.0, max(0.0, (ny - 0.55) / 0.45)))) if ny > 0.55 else 1.0
        for x in range(w):
            nx = abs((x - hw) / hw)
            wx = 0.5 * (1.0 + math.cos(math.pi * min(1.0, max(0.0, (nx - 0.55) / 0.45)))) if nx > 0.55 else 1.0
            mpx[x, y] = int(round(wx * wy * 255))

    # Composite original (which has clean center) over shifted (which has clean edges)
    seamless = Image.composite(img, shifted, mask)
    return seamless


def generate_normal_and_roughness(
    img: Image.Image,
    normal_strength: float,
    rough_min: float,
    rough_max: float,
    invert_rough: bool = False,
):
    """Generate multi-scale tangent-space normal map and roughness map from tileable albedo."""
    w, h = img.size
    gray = img.convert("L")

    # Fine + medium height layers (toroidally approximated via mild blur)
    med = gray.filter(ImageFilter.GaussianBlur(radius=2.0))
    g_px = gray.load()
    m_px = med.load()

    # Combine fine micro-grain (70%) + medium relief (30%)
    hf = [[0.0] * w for _ in range(h)]
    for y in range(h):
        row = hf[y]
        for x in range(w):
            row[x] = (g_px[x, y] * 0.65 + m_px[x, y] * 0.35) / 255.0

    norm_img = Image.new("RGB", (w, h))
    rough_img = Image.new("L", (w, h))
    npx = norm_img.load()
    rpx = rough_img.load()

    for y in range(h):
        ym = (y - 1) % h
        yp = (y + 1) % h
        row_m = hf[ym]
        row_c = hf[y]
        row_p = hf[yp]
        for x in range(w):
            xm = (x - 1) % w
            xp = (x + 1) % w

            # Sobel 3x3 gradient with seamless wrap
            dx = (
                (row_m[xp] + 2.0 * row_c[xp] + row_p[xp])
                - (row_m[xm] + 2.0 * row_c[xm] + row_p[xm])
            ) * normal_strength
            dy = (
                (row_p[xm] + 2.0 * row_p[x] + row_p[xp])
                - (row_m[xm] + 2.0 * row_m[x] + row_m[xp])
            ) * normal_strength

            nz = 1.0
            inv_len = 1.0 / math.sqrt(dx * dx + dy * dy + nz * nz)
            nx = -dx * inv_len
            ny = -dy * inv_len
            nz = nz * inv_len

            npx[x, y] = (
                int(max(0, min(255, round((nx * 0.5 + 0.5) * 255)))),
                int(max(0, min(255, round((ny * 0.5 + 0.5) * 255)))),
                int(max(0, min(255, round((nz * 0.5 + 0.5) * 255)))),
            )

            # Roughness from height & micro-slope
            val = row_c[x]
            if invert_rough:
                val = 1.0 - val
            r = rough_min + (rough_max - rough_min) * val
            rpx[x, y] = int(max(0, min(255, round(r * 255))))

    return norm_img, rough_img


CONFIGS = [
    # (name, normal_strength, rough_min, rough_max, invert_rough)
    ("sand_dry", 3.6, 0.78, 0.96, True),
    ("sand_wet", 2.4, 0.14, 0.34, True),
    ("rock_granite", 5.2, 0.62, 0.92, True),
    ("driftwood", 4.5, 0.65, 0.94, True),
    ("shell_nacre", 2.8, 0.20, 0.45, True),
]


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, strength, rmin, rmax, inv in CONFIGS:
        src = os.path.join(RAW_DIR, f"{name}_albedo.png")
        if not os.path.exists(src):
            print(f"[SKIP] Missing {src}")
            continue
        print(f"[PROC] {name}...")
        raw = Image.open(src)
        albedo = make_seamless(raw)
        normal, rough = generate_normal_and_roughness(albedo, strength, rmin, rmax, inv)

        albedo.save(os.path.join(OUT_DIR, f"{name}_albedo.webp"), "WEBP", quality=92, method=5)
        normal.save(os.path.join(OUT_DIR, f"{name}_normal.webp"), "WEBP", quality=92, method=5)
        rough.save(os.path.join(OUT_DIR, f"{name}_roughness.webp"), "WEBP", quality=88, method=5)
        print(f"  -> saved {name}_(albedo|normal|roughness).webp")


if __name__ == "__main__":
    main()
