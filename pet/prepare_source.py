"""Turns an illustration with a flat background into a transparent PNG.

Users rarely know whether their file really is transparent, so the plugin repairs it instead of
rejecting it. The picture is decomposed like this:

  1. estimate the background colour from the border band, ignoring a dark frame and near-white
     decorations;
  2. a chroma-green background is keyed globally (that is what a green screen is for); any other
     flat colour is removed only where it is CONNECTED to the border, so white that belongs to
     the character survives;
  3. a dark border frame (screenshots often have one) becomes transparent as well;
  4. the alpha edge is feathered slightly.

Usage: python prepare_source.py <input.png> <output.png>
Prints `already-transparent`, `background-removed <percent>` or `background-removed <percent> chroma`.
"""

import sys

import numpy as np
from PIL import Image, ImageFilter

DISTANCE = 42       # generic flat colour
CHROMA_DISTANCE = 70  # a green screen can be keyed wider
FEATHER = 0.6
MAX_GROW = 600


def border_ring(rgb, fraction=50):
    h, w = rgb.shape[:2]
    band = max(2, min(h, w) // fraction)
    return np.concatenate([
        rgb[:band, :, :].reshape(-1, 3),
        rgb[-band:, :, :].reshape(-1, 3),
        rgb[:, :band, :].reshape(-1, 3),
        rgb[:, -band:, :].reshape(-1, 3),
    ], axis=0)


def estimate_background(rgb):
    """Median border colour, ignoring a dark frame and near-white decorations."""
    ring = border_ring(rgb).astype(np.float32)
    luminance = 0.299 * ring[:, 0] + 0.587 * ring[:, 1] + 0.114 * ring[:, 2]
    useful = ring[(luminance > 45) & (luminance < 235)]
    pool = useful if len(useful) > max(64, len(ring) // 10) else ring
    return np.median(pool, axis=0)


def is_chroma_green(colour):
    r, g, b = float(colour[0]), float(colour[1]), float(colour[2])
    return g > 110 and (g - max(r, b)) > 35


def already_transparent(image):
    alpha = np.array(image.convert("RGBA"))[:, :, 3]
    border = np.concatenate([alpha[0, :], alpha[-1, :], alpha[:, 0], alpha[:, -1]])
    return float((border < 32).mean()) > 0.25


def flood_from_border(mask):
    """True where a True pixel of `mask` is connected to the image border."""
    try:
        import cv2
    except ImportError:
        return grow_from_border(mask)

    canvas = mask.astype(np.uint8) * 255
    h, w = canvas.shape
    seed_points = []
    for x in range(w):
        seed_points.append((x, 0))
        seed_points.append((x, h - 1))
    for y in range(h):
        seed_points.append((0, y))
        seed_points.append((w - 1, y))
    filled = np.zeros_like(mask)
    for x, y in seed_points:
        if canvas[y, x] != 255:
            continue  # never seed on a non-background pixel: that would eat the subject
        buffer = np.zeros((h + 2, w + 2), np.uint8)
        cv2.floodFill(canvas, buffer, (x, y), 128, 0, 0, 4 | cv2.FLOODFILL_FIXED_RANGE)
    return canvas == 128


def grow_from_border(mask):
    filled = np.zeros_like(mask, dtype=bool)
    filled[0, :] = mask[0, :]
    filled[-1, :] = mask[-1, :]
    filled[:, 0] = mask[:, 0]
    filled[:, -1] = mask[:, -1]
    for _ in range(MAX_GROW):
        grown = filled.copy()
        grown[1:, :] |= filled[:-1, :]
        grown[:-1, :] |= filled[1:, :]
        grown[:, 1:] |= filled[:, :-1]
        grown[:, :-1] |= filled[:, 1:]
        grown &= mask
        if grown.sum() == filled.sum():
            break
        filled = grown
    return filled


def keep_main_subject(outside, min_ratio=0.01):
    """Keep the character and anything attached to it; drop stray frame lines and decorations.

    Screenshots carry panel borders and loose decorations. Anything that does not touch the main
    component is removed, which is what makes those thin lines disappear.
    """
    try:
        import cv2
    except ImportError:
        return outside
    keep = (~outside).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(keep, connectivity=8)
    if count <= 1:
        return outside
    largest = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    main = labels == largest
    near_main = cv2.dilate(main.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    drop = np.zeros_like(keep, dtype=bool)
    for index in range(1, count):
        if index == largest:
            continue
        component = labels == index
        area = int(component.sum())
        if area < stats[largest, cv2.CC_STAT_AREA] * min_ratio:
            drop |= component
            continue
        # Touching the character keeps it (detached hair, a ribbon); a frame line does not.
        if float((component & near_main).sum()) / max(1, area) < 0.2:
            drop |= component
    return outside | drop


def upscale(image, target_height=1000):
    """The rigger needs detail; a small upload is enlarged instead of being rejected."""
    width, height = image.size
    if height >= 800 and width >= 400:
        return image
    scale = max(target_height / height, 400 / width)
    size = (max(width, round(width * scale)), max(height, round(height * scale)))
    return image.resize(size, Image.LANCZOS)


def remove_background(image):
    arr = np.array(image.convert("RGBA"))
    rgb = arr[:, :, :3].astype(np.int16)
    alpha = arr[:, :, 3]
    luminance = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]

    background = estimate_background(rgb)
    distance = np.sqrt(((rgb - background) ** 2).sum(axis=2))
    chroma = is_chroma_green(background)

    if chroma:
        # A green screen is meant to be keyed everywhere, not only where it touches the border.
        outside = distance < CHROMA_DISTANCE
    else:
        outside = flood_from_border(distance < DISTANCE)

    # Screenshots usually carry a thin dark frame; drop the part of it that touches the border.
    frame = flood_from_border(luminance < 50)
    outside = outside | frame
    outside = keep_main_subject(outside)

    removed = float(outside.mean())
    # What matters is whether anything survived, not how much was removed.
    if (1.0 - removed) < 0.06:
        return None, removed

    new_alpha = np.where(alpha < 8, 0, np.where(outside, 0, 255)).astype(np.uint8)
    out = arr.copy()
    out[:, :, 3] = new_alpha
    if FEATHER > 0:
        soft = Image.fromarray(out[:, :, 3], "L").filter(ImageFilter.GaussianBlur(FEATHER))
        out[:, :, 3] = np.array(soft)
    return Image.fromarray(out, "RGBA"), removed


def main():
    if len(sys.argv) < 3:
        print("usage: prepare_source.py <input.png> <output.png>", file=sys.stderr)
        return 2
    source, target = sys.argv[1], sys.argv[2]
    image = Image.open(source)
    image = upscale(image.convert("RGBA"))
    if already_transparent(image):
        image.save(target)
        print("already-transparent")
        return 0
    result, removed = remove_background(image)
    if result is None:
        print(f"background-only: {removed * 100:.0f}% would be removed (subject and background "
              f"share a colour)", file=sys.stderr)
        return 1
    if removed < 0.15:
        # Almost nothing looked like a background: usually a screenshot of the pet itself, with a
        # page behind it. Refuse rather than build an avatar that keeps that rectangle.
        print(f"background-not-clean: only {removed * 100:.0f}% looked like background", file=sys.stderr)
        return 1
    result.save(target)
    background = estimate_background(np.array(image.convert("RGB")).astype(np.int16))
    kind = 'chroma' if is_chroma_green(background) else ''
    print(f"background-removed {removed * 100:.1f}% {kind}".strip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
