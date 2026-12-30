"""Derive the light/dark full-bleed 512 px source pair from the original color art.

Usage: python recolor.py <original-512.png> <art-512.png> <art-512-dark.png>

The original color artwork is white mark on a recolored rounded square (prod/dev/base).
This separates the mark coverage from the local background colour and writes a neutral pair:
  light: white square + black mark
  dark:  black square + white mark
Geometry and alpha stay byte-for-byte identical to the source. Only run this on the original
color art; running it on an already recolored light/dark file would invert the mark.
"""
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage as ndi


def recolor(src_path, light_path, dark_path):
    src = Image.open(src_path).convert("RGBA")
    a = np.asarray(src).astype(np.float32)
    rgb, alpha = a[..., :3], a[..., 3]
    opaque = alpha > 0
    mark_core = opaque & (rgb.min(axis=2) >= 200)
    near = ndi.binary_dilation(mark_core, iterations=6)
    bg_seed = opaque & ~ndi.binary_dilation(mark_core, iterations=8)
    inds = ndi.distance_transform_edt(~bg_seed, return_indices=True, return_distances=False)
    bg = rgb[inds[0], inds[1]]
    white = np.full_like(rgb, 255.0)
    v = white - bg
    denom = (v * v).sum(axis=2)
    m = np.zeros(alpha.shape, dtype=np.float32)
    valid = near & opaque & (denom > 1.0)
    proj = ((rgb - bg) * v).sum(axis=2)
    m[valid] = np.clip(proj[valid] / denom[valid], 0.0, 1.0)
    m[mark_core] = 1.0
    m[(m < 0.02) & ~mark_core] = 0.0
    m[alpha < 255] = 0.0
    out = {}
    for mode, bgc, markc, path in (("light", 255.0, 0.0, light_path), ("dark", 0.0, 255.0, dark_path)):
        val = (1.0 - m) * bgc + m * markc
        arr = np.zeros_like(a)
        arr[..., 0] = val
        arr[..., 1] = val
        arr[..., 2] = val
        arr[..., 3] = alpha
        arr[alpha == 0] = 0
        image = Image.fromarray(np.clip(arr + 0.5, 0, 255).astype(np.uint8), "RGBA")
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        image.save(path, format="PNG", optimize=True)
        out[mode] = image
        print("wrote", path, image.size, os.path.getsize(path))
    return out


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit("usage: python recolor.py <original-512.png> <art-512.png> <art-512-dark.png>")
    recolor(sys.argv[1], sys.argv[2], sys.argv[3])
