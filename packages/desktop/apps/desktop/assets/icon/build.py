"""Build CheapCode's theme-aware icon assets from the light/dark source pair in each channel.

Sources per channel (icon-prod, icon-dev and the base icon/ folder):
  art-512.png       light: white rounded square + black mark
  art-512-dark.png  dark:  black rounded square + white mark (same geometry/alpha)

Derived files per channel:
  icon.png, 32x32.png, 64x64.png, 128x128.png, 128x128@2x.png, 32x32-dark.png,
  dock-512.png / dock-512-dark.png (runtime macOS Dock pair, Apple grid + shadow),
  icon.ico (light; BMP entries for <256 px, PNG at 256), icon.icns (light; Apple grid + shadow),
  linux/<size>.png (light), and icon-1024.png / icon.icon/Assets/icon.png (light, 2x).

The base icon/ channel also writes ../icon.ico and ../icon.icns. The web PWA icons use the
stable (icon-prod) light/dark pair; the static manifest carries the light variant while the HTML
links pick favicon-32/96 dark under prefers-color-scheme: dark.

Run from anywhere: python build.py
Needs: pillow, numpy, scipy.
"""
import io
import os
import struct

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.dirname(HERE)
APPS = os.path.dirname(ASSETS)
WEB_ICONS = os.path.join(os.path.dirname(APPS), "web", "pwa", "icons")

ICNS_TYPES = (
    ("icp4", 16), ("icp5", 32), ("icp6", 64), ("ic07", 128),
    ("ic08", 256), ("ic09", 512), ("ic10", 1024),
    ("ic11", 32), ("ic12", 64), ("ic13", 256), ("ic14", 512),
)
ICO_SIZES = (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)
LINUX_SIZES = (16, 22, 24, 32, 48, 64, 128, 256)


def save_png(image, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    image.save(path, format="PNG", optimize=True)
    print("  wrote", os.path.relpath(path, APPS), image.size, os.path.getsize(path))


def png_bytes(image):
    out = io.BytesIO()
    image.save(out, format="PNG", optimize=True)
    return out.getvalue()


def scale_to(image, size):
    return image.resize((size, size), Image.LANCZOS)


def double_size(image):
    return image.resize((image.width * 2, image.height * 2), Image.NEAREST)


def ico_bmp_entry(image, size):
    rgba = np.asarray(scale_to(image, size)).astype(np.uint8)
    xor = b"".join(rgba[y][:, [2, 1, 0, 3]].tobytes() for y in range(size - 1, -1, -1))
    stride = ((size + 31) // 32) * 4
    mask = bytearray()
    for y in range(size - 1, -1, -1):
        row = bytearray(stride)
        for x in range(size):
            if rgba[y, x, 3] == 0:
                row[x // 8] |= 0x80 >> (x % 8)
        mask.extend(row)
    header = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, len(xor) + len(mask), 0, 0, 0, 0)
    return header + xor + bytes(mask)


def write_ico(path, image):
    blobs = []
    for size in ICO_SIZES:
        blob = png_bytes(scale_to(image, size)) if size == 256 else ico_bmp_entry(image, size)
        blobs.append((size, blob))
    offset = 6 + 16 * len(blobs)
    entries = bytearray()
    data = bytearray()
    for size, blob in blobs:
        dim = 0 if size >= 256 else size
        entries.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(blob), offset))
        data.extend(blob)
        offset += len(blob)
    payload = struct.pack("<HHH", 0, 1, len(blobs)) + bytes(entries) + bytes(data)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(payload)
    print("  wrote", os.path.relpath(path, APPS), "ico", len(payload))


def render_grid(art, size):
    body = round(size * 824 / 1024)
    image = art.resize((body, body), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    off = (size - body) // 2
    alpha = np.zeros((size, size))
    alpha[off:off + body, off:off + body] = np.asarray(image)[..., 3] / 255
    shadow = ndi.gaussian_filter(ndi.shift(alpha, (12 * size / 1024, 0), order=1), 12 * size / 1024) * 0.35
    out.putalpha(Image.fromarray((shadow * 255 + 0.5).astype(np.uint8)))
    out.alpha_composite(image, (off, off))
    return out


def write_icns(path, art):
    cache = {}
    chunks = bytearray()
    for kind, size in ICNS_TYPES:
        if size not in cache:
            cache[size] = png_bytes(render_grid(art, size))
        blob = cache[size]
        chunks.extend(kind.encode("ascii") + struct.pack(">I", len(blob) + 8) + blob)
    payload = b"icns" + struct.pack(">I", len(chunks) + 8) + bytes(chunks)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(payload)
    print("  wrote", os.path.relpath(path, APPS), "icns", len(payload))


def flatten(image, rgb):
    out = Image.new("RGBA", image.size, rgb + (255,))
    out.alpha_composite(image)
    return out.convert("RGB")


def load_pair(channel):
    folder = os.path.join(ASSETS, channel)
    light = Image.open(os.path.join(folder, "art-512.png")).convert("RGBA")
    dark = Image.open(os.path.join(folder, "art-512-dark.png")).convert("RGBA")
    if light.size != (512, 512) or dark.size != (512, 512):
        raise SystemExit(f"{channel}: expected 512x512 light/dark sources")
    return folder, light, dark


def build_channel(channel, full):
    folder, light, dark = load_pair(channel)
    if full:
        save_png(light, os.path.join(folder, "icon.png"))
        for size, name in ((32, "32x32.png"), (64, "64x64.png"), (128, "128x128.png"), (256, "128x128@2x.png")):
            save_png(scale_to(light, size), os.path.join(folder, name))
        save_png(scale_to(dark, 32), os.path.join(folder, "32x32-dark.png"))
        save_png(render_grid(light, 512), os.path.join(folder, "dock-512.png"))
        save_png(render_grid(dark, 512), os.path.join(folder, "dock-512-dark.png"))
        write_ico(os.path.join(folder, "icon.ico"), light)
        write_icns(os.path.join(folder, "icon.icns"), light)
    for size in LINUX_SIZES:
        save_png(scale_to(light, size), os.path.join(folder, "linux", f"{size}.png"))
    if channel == "icon-prod":
        save_png(double_size(light), os.path.join(folder, "icon.icon", "Assets", "icon.png"))
    else:
        save_png(double_size(light), os.path.join(folder, "icon-1024.png"))
    if channel == "icon":
        write_ico(os.path.join(ASSETS, "icon.ico"), light)
        write_icns(os.path.join(ASSETS, "icon.icns"), light)


def build_web():
    folder = os.path.join(ASSETS, "icon-prod")
    light = Image.open(os.path.join(folder, "art-512.png")).convert("RGBA")
    dark = Image.open(os.path.join(folder, "art-512-dark.png")).convert("RGBA")
    save_png(light, os.path.join(WEB_ICONS, "icon-512.png"))
    icon192 = scale_to(light, 192)
    save_png(icon192, os.path.join(WEB_ICONS, "icon-192.png"))
    save_png(flatten(light, (255, 255, 255)), os.path.join(WEB_ICONS, "maskable-512.png"))
    save_png(flatten(icon192, (255, 255, 255)), os.path.join(WEB_ICONS, "maskable-192.png"))
    save_png(flatten(scale_to(light, 180), (255, 255, 255)), os.path.join(WEB_ICONS, "apple-touch-icon.png"))
    for size, suffix in ((32, "32"), (96, "96")):
        save_png(scale_to(light, size), os.path.join(WEB_ICONS, f"favicon-{suffix}.png"))
        save_png(scale_to(dark, size), os.path.join(WEB_ICONS, f"favicon-{suffix}-dark.png"))


def main():
    build_channel("icon-prod", full=True)
    build_channel("icon-dev", full=True)
    build_channel("icon", full=False)
    build_web()


if __name__ == "__main__":
    main()
