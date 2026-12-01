"""Measure an illustration and write a draft rig without a human tracing anything.

The repository's own flow (tools/new-project.py) only guesses proportions and leaves the eye
polygons empty for an agent to trace. This script replaces that step with image analysis:

  * skin-coloured pixels give the face box;
  * the darkest pixels inside the face box, split around its centre, give the two eyes;
  * reddish pixels in the lower face give the mouth;
  * the alpha silhouette gives the head ellipse and the shoulders.

Output: <project>/rig.draft.json, ready for tools/build-layers.py.

Usage: python auto_rig.py <image.png> <out.json> [--name <project>]
"""

import argparse
import json
import math
import sys
from pathlib import Path

from collections import deque

import numpy as np
from PIL import Image

EYE_POINTS = 22
LID_SAMPLES = 24


def load(path):
    image = Image.open(path).convert("RGBA")
    return np.asarray(image).astype(np.float32)


def masks(rgba):
    r, g, b, a = rgba[..., 0], rgba[..., 1], rgba[..., 2], rgba[..., 3]
    solid = a > 40
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    skin = solid & (r > 95) & (g > 40) & (b > 20) & (r > g) & (r > b) & ((r - g) > 12) & (lum > 60)
    dark = solid & (lum < 110)
    red = solid & (r > 110) & ((r - np.maximum(g, b)) > 22)
    return solid, skin, dark, red, lum


def box_of(mask, box=None):
    """Bounding box of the pixels in mask, optionally limited to box=(x0,y0,x1,y1)."""
    region = mask
    if box is not None:
        x0, y0, x1, y1 = box
        region = np.zeros_like(mask)
        region[y0:y1, x0:x1] = mask[y0:y1, x0:x1]
    ys, xs = np.nonzero(region)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def percentile_box(ys, xs, low=2, high=98, pad=0):
    x0, x1 = np.percentile(xs, low), np.percentile(xs, high)
    y0, y1 = np.percentile(ys, low), np.percentile(ys, high)
    return (int(x0) - pad, int(y0) - pad, int(x1) + pad, int(y1) + pad)


def ellipse_mask(shape, cx, cy, rx, ry):
    height, width = shape
    ys, xs = np.mgrid[0:height, 0:width]
    return (((xs - cx) / max(rx, 1)) ** 2 + ((ys - cy) / max(ry, 1)) ** 2) <= 1.0


def components(mask, stride=3, min_cells=8):
    """Connected components on a downsampled boolean mask, without scipy."""
    small = mask[::stride, ::stride]
    height, width = small.shape
    labels = np.zeros((height, width), np.int32)
    found = []
    for y in range(height):
        row = small[y]
        for x in range(width):
            if not row[x] or labels[y, x]:
                continue
            queue = deque([(y, x)])
            labels[y, x] = len(found) + 1
            cells = []
            while queue:
                cy, cx = queue.popleft()
                cells.append((cy, cx))
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        ny, nx = cy + dy, cx + dx
                        if 0 <= ny < height and 0 <= nx < width and small[ny, nx] and not labels[ny, nx]:
                            labels[ny, nx] = len(found) + 1
                            queue.append((ny, nx))
            if len(cells) >= min_cells:
                found.append(cells)
    out = []
    for cells in found:
        ys = np.array([c[0] for c in cells]) * stride
        xs = np.array([c[1] for c in cells]) * stride
        out.append({
            "area": len(cells),
            "cx": int(xs.mean()),
            "cy": int(ys.mean()),
            "x0": int(xs.min()),
            "y0": int(ys.min()),
            "x1": int(xs.max()) + stride,
            "y1": int(ys.max()) + stride,
        })
    return out


def dense_band(profile, threshold=0.35):
    """Largest contiguous run of profile values above threshold*max; returns (start, end)."""
    top = float(profile.max()) if profile.size else 0.0
    if top <= 0:
        return None
    keep = profile > top * threshold
    best = (0, 0)
    start = None
    for index, flag in enumerate(keep):
        if flag and start is None:
            start = index
        elif not flag and start is not None:
            if index - start > best[1] - best[0]:
                best = (start, index)
            start = None
    if start is not None and len(keep) - start > best[1] - best[0]:
        best = (start, len(keep))
    return best if best[1] > best[0] else None


def face_box(skin, region):
    """The face is the densest skin band, not the bounding box of every skin pixel."""
    x0, y0, x1, y1 = region
    sub = skin[y0:y1, x0:x1]
    if not sub.any():
        return None
    cols = dense_band(sub.sum(axis=0))
    rows = dense_band(sub.sum(axis=1))
    if cols is None or rows is None:
        return None
    return (x0 + cols[0], y0 + rows[0], x0 + cols[1], y0 + rows[1])


def holes_of(solid, skin, box, stride=2, min_cells=10):
    """Non-skin pockets enclosed by skin: eyes, mouth, nostrils.

    Flood-fills the non-skin area from the border of the face box; whatever stays unvisited is
    enclosed by skin and is therefore a facial feature.
    """
    x0, y0, x1, y1 = box
    sub_solid = solid[y0:y1, x0:x1][::stride, ::stride]
    sub_skin = skin[y0:y1, x0:x1][::stride, ::stride]
    height, width = sub_solid.shape
    if height < 3 or width < 3:
        return []
    candidate = sub_solid & ~sub_skin
    outside = np.zeros((height, width), bool)
    queue = deque()
    for x in range(width):
        for y in (0, height - 1):
            if candidate[y, x] and not outside[y, x]:
                outside[y, x] = True
                queue.append((y, x))
    for y in range(height):
        for x in (0, width - 1):
            if candidate[y, x] and not outside[y, x]:
                outside[y, x] = True
                queue.append((y, x))
    while queue:
        cy, cx = queue.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < height and 0 <= nx < width and candidate[ny, nx] and not outside[ny, nx]:
                outside[ny, nx] = True
                queue.append((ny, nx))
    inside = candidate & ~outside
    scaled = []
    for blob in components(inside, stride=1, min_cells=min_cells):
        scaled.append({
            "area": blob["area"],
            "cx": x0 + blob["cx"] * stride,
            "cy": y0 + blob["cy"] * stride,
            "x0": x0 + blob["x0"] * stride,
            "y0": y0 + blob["y0"] * stride,
            "x1": x0 + blob["x1"] * stride,
            "y1": y0 + blob["y1"] * stride,
        })
    return scaled


def ellipse_points(cx, cy, rx, ry, count=EYE_POINTS, upper_only=False):
    points = []
    start = math.pi if upper_only else 0.0
    span = math.pi if upper_only else 2 * math.pi
    for index in range(count):
        angle = start + span * index / (count if upper_only else count - 1)
        points.append([round(cx + rx * math.cos(angle)), round(cy + ry * math.sin(angle))])
    return points


def lid_curves(opening, columns=LID_SAMPLES):
    """Sample the top and bottom edge of an opening polygon, the way build-layers reads it."""
    xs = [p[0] for p in opening]
    x0, x1 = min(xs), max(xs)
    if x1 <= x0:
        x1 = x0 + 1
    top, bot = [], []
    for index in range(columns):
        x = x0 + (x1 - x0) * index / (columns - 1)
        hits = []
        for i in range(len(opening)):
            ax, ay = opening[i]
            bx, by = opening[(i + 1) % len(opening)]
            if (ax <= x <= bx) or (bx <= x <= ax):
                if ax == bx:
                    hits.extend([ay, by])
                else:
                    t = (x - ax) / (bx - ax)
                    hits.append(ay + t * (by - ay))
        if hits:
            top.append(round(min(hits), 2))
            bot.append(round(max(hits), 2))
        else:
            top.append(round(min(p[1] for p in opening), 2))
            bot.append(round(max(p[1] for p in opening), 2))
    return x0, x1, top, bot


def analyse(path):
    rgba = load(path)
    height, width = rgba.shape[:2]
    solid, skin, dark, red, lum = masks(rgba)

    sil = box_of(solid)
    if sil is None:
        raise SystemExit("图片没有可见像素（alpha 全透明？）")
    sx0, sy0, sx1, sy1 = sil
    sil_w, sil_h = sx1 - sx0, sy1 - sy0

    # --- face: the densest skin band inside the upper 78% of the silhouette ---------------
    head_region = (sx0, sy0, sx1, sy0 + int(sil_h * 0.78))
    face = face_box(skin, head_region) or box_of(skin, head_region)
    if face is None:
        face = (int(sx0 + sil_w * 0.18), int(sy0 + sil_h * 0.08), int(sx1 - sil_w * 0.18), int(sy0 + sil_h * 0.62))
    fx0, fy0, fx1, fy1 = face
    fw, fh = max(1, fx1 - fx0), max(1, fy1 - fy0)
    fcx, fcy = (fx0 + fx1) / 2, (fy0 + fy1) / 2

    # --- eyes: the two matched dark blobs inside the face box ----------------------------
    # The box is grown upward because a lash line usually starts above the skin band.
    grow = int(fh * 0.22)
    eye_box = [
        max(0, fx0 - int(fw * 0.02)),
        max(0, fy0 - grow),
        min(width, fx1 + int(fw * 0.02)),
        min(height, fy0 + int(fh * 0.72)),
    ]
    eye_area = np.zeros_like(dark)
    eye_area[eye_box[1]:eye_box[3], eye_box[0]:eye_box[2]] = dark[eye_box[1]:eye_box[3], eye_box[0]:eye_box[2]]
    blobs = [
        blob for blob in components(eye_area, stride=3, min_cells=25)
        if (blob["x1"] - blob["x0"]) <= fw * 0.42
        and (blob["y1"] - blob["y0"]) <= fh * 0.85
        and (blob["x1"] - blob["x0"]) >= fw * 0.06
    ]
    face_ellipse = ellipse_mask((height, width), fcx, fcy, fw * 0.7, fh * 0.9)
    left_candidates = [b for b in blobs if b["cx"] < fcx]
    right_candidates = [b for b in blobs if b["cx"] > fcx]
    best_pair, best_score = None, -1.0
    for left_blob in left_candidates:
        for right_blob in right_candidates:
            ratio = min(left_blob["area"], right_blob["area"]) / max(left_blob["area"], right_blob["area"])
            if ratio < 0.45:
                continue
            if abs(left_blob["cy"] - right_blob["cy"]) > fh * 0.18:
                continue
            # Symmetry about the face centre, then size: real eyes are a matched, centred pair.
            symmetry = 1 - abs((fcx - left_blob["cx"]) - (right_blob["cx"] - fcx)) / max(1.0, fw)
            size = min(left_blob["area"], right_blob["area"]) / max(1.0, fw * fh * 0.004)
            score = ratio * 2 + symmetry + min(size, 1.5)
            if score > best_score:
                best_score, best_pair = score, (left_blob, right_blob)
    left, right = best_pair if best_pair else (None, None)
    eyes = []
    for blob in (left, right):
        eyes.append(None if blob is None else (blob["cx"], blob["cy"], blob["x0"], blob["y0"], blob["x1"], blob["y1"]))

    if eyes[0] is None and eyes[1] is None:
        # Nothing dark enough: fall back to proportional eyes.
        for side in (0, 1):
            cx = fx0 + fw * (0.32 if side == 0 else 0.68)
            cy = fy0 + fh * 0.52
            rx, ry = fw * 0.115, fh * 0.13
            eyes[side] = (int(cx), int(cy), int(cx - rx), int(cy - ry), int(cx + rx), int(cy + ry))
    elif eyes[0] is None or eyes[1] is None:
        good = eyes[0] or eyes[1]
        cx, cy = good[0], good[1]
        mirror = int(2 * fcx - cx)
        rx = max(4, (good[4] - good[2]) / 2)
        ry = max(4, (good[5] - good[3]) / 2)
        eyes[0 if eyes[0] is None else 1] = (mirror, cy, int(mirror - rx), int(cy - ry), int(mirror + rx), int(cy + ry))

    # --- mouth: anchor the search to the EYE SPAN, not the face box ---------------------------
    # The face box easily includes neck and chest, so a fraction of its height lands on the
    # necklace. Two-eye distance is a stable unit for a drawn face: the mouth sits roughly
    # 0.25–0.8 spans below the eyes, on the eye axis, and is about a third of the span wide.
    eye_mid_x = (eyes[0][0] + eyes[1][0]) / 2
    eye_mid_y = (eyes[0][1] + eyes[1][1]) / 2
    eye_bottom = max((e[5] for e in eyes if e), default=int(eye_mid_y))
    span = max(24.0, abs(eyes[1][0] - eyes[0][0]))
    mouth_low = eye_mid_y + span * 0.25
    mouth_high = eye_mid_y + span * 0.85
    lower = face_ellipse.copy()
    lower[: int(max(0, mouth_low - span * 0.15)), :] = False
    mouth_blobs = [
        blob for blob in components(red & lower, stride=2, min_cells=8)
        if abs(blob["cx"] - eye_mid_x) <= span * 0.22
        and mouth_low - span * 0.15 <= blob["cy"] <= mouth_high
        and span * 0.12 <= (blob["x1"] - blob["x0"]) <= span * 0.85
    ]
    best = min(
        mouth_blobs,
        key=lambda blob: abs(blob["cx"] - eye_mid_x) / span + abs(blob["cy"] - (eye_mid_y + span * 0.5)) / span,
        default=None,
    )
    if best is not None:
        mx0, my0, mx1, my1 = best["x0"], best["y0"], best["x1"], best["y1"]
        mouth_cx = int((mx0 + mx1) / 2)
        mouth_cy = int(my0)
        half = max(6, int((mx1 - mx0) / 2))
        area_rx = max(8, int((mx1 - mx0) / 2))
        area_ry = max(6, int((my1 - my0) / 2))
        area_cy = int((my0 + my1) / 2)
    else:
        # No usable blob: eye axis, half a span under the eyes — the usual drawn proportion.
        mouth_cx = int(eye_mid_x)
        mouth_cy = int(eye_mid_y + span * 0.5)
        half = int(span * 0.18)
        area_rx, area_ry, area_cy = int(span * 0.18), int(span * 0.12), int(mouth_cy + span * 0.06)

    # --- head ellipse over the top of the silhouette -------------------------------------
    head_y1 = sy0 + int(sil_h * 0.52)
    head_solid = np.zeros_like(solid)
    head_solid[sy0:head_y1, sx0:sx1] = solid[sy0:head_y1, sx0:sx1]
    hy, hx = np.nonzero(head_solid)
    head_cx = int(np.median(hx)) if len(hx) else int(fcx)
    head_cy = int(sy0 + sil_h * 0.26)
    head_rx = int(max(fw * 0.78, (np.percentile(hx, 96) - np.percentile(hx, 4)) / 2)) if len(hx) else int(fw * 0.8)
    head_ry = int(max(fh * 0.95, sil_h * 0.3))

    # --- body: shoulders at 82% of the silhouette ----------------------------------------
    shoulder_y = int(sy0 + sil_h * 0.82)
    row = solid[max(sy0, shoulder_y - 6):min(height, shoulder_y + 6), :]
    cols = np.nonzero(row.any(axis=0))[0]
    if len(cols):
        left_x, right_x = int(cols.min()), int(cols.max())
    else:
        left_x, right_x = int(sx0 + sil_w * 0.05), int(sx1 - sil_w * 0.05)
    span = max(40, right_x - left_x)
    shoulder_rx = int(span * 0.16)
    shoulder_ry = int(max(30, sil_h * 0.065))
    shoulders = [
        {"cx": int(left_x + span * 0.28), "cy": shoulder_y, "rx": shoulder_rx, "ry": shoulder_ry},
        {"cx": int(left_x + span * 0.72), "cy": shoulder_y, "rx": shoulder_rx, "ry": shoulder_ry},
    ]
    chest_cx = int((left_x + right_x) / 2)
    chest_cy = int(sy0 + sil_h * 0.9)

    eyes_out = []
    for cx, cy, ex0, ey0, ex1, ey1 in eyes:
        # The dark blob is the iris and lash line; the visible opening is a little wider.
        rx = max(6.0, (ex1 - ex0) / 2 * 1.3)
        ry = max(6.0, (ey1 - ey0) / 2 * 1.15)
        opening = ellipse_points(cx, cy, rx, ry)
        roi = ellipse_points(cx, cy, rx * 1.18, ry * 1.18)
        x0, x1, top, bot = lid_curves(opening)
        eyes_out.append({"opening": opening, "roi": roi, "x0": x0, "x1": x1, "top": top, "bot": bot})

    # A measured eye that lands on empty pixels means the measurement went wrong (usually a
    # background that was removed together with the character). Fail here with a readable
    # reason instead of letting build-layers crash on `opening has no source pixels`.
    for index, eye in enumerate(eyes_out):
        xs = [point[0] for point in eye["opening"]]
        ys = [point[1] for point in eye["opening"]]
        x0, x1 = max(0, min(xs)), min(width - 1, max(xs))
        y0, y1 = max(0, min(ys)), min(height - 1, max(ys))
        region = solid[y0:y1 + 1, x0:x1 + 1]
        coverage = float(region.mean()) if region.size else 0.0
        if coverage < 0.25:
            print(f"eyes-not-found: eye[{index}] opening covers {coverage * 100:.0f}% opaque pixels", file=sys.stderr)
            return None

    rig = {
        "version": 1,
        "image": {"width": width, "height": height},
        "head": {
            "cx": head_cx, "cy": head_cy, "rx": head_rx, "ry": head_ry,
            "shiftX": int(fcx - head_cx), "shiftY": int(fcy - head_cy),
            "pivotX": chest_cx, "pivotY": int(sy0 + sil_h * 0.86),
            "maxRoll": 0.15, "weightBand": [0.15, 0.55], "turnBand": [0.35, 1.0],
        },
        "body": {
            "pivotX": chest_cx, "pivotY": int(sy0 + sil_h * 1.02),
            "maxRoll": 0.035, "breathBand": [0.0, 0.02], "rollBand": [-0.012, 0.012],
            "chest": {"cx": chest_cx, "cy": chest_cy, "rx": int(span * 0.32), "ry": int(sil_h * 0.09)},
            "shoulders": shoulders,
        },
        "face": {
            "nose": {"cx": int(fcx), "cy": int(fcy + fh * 0.18), "rx": int(fw * 0.05), "ry": int(fh * 0.05)},
            "mouth": {"cx": mouth_cx, "cy": int(area_cy), "rx": int(area_rx * 1.15), "ry": int(area_ry * 1.35)},
            "eyeA": {"cx": eyes[0][0], "cy": eyes[0][1], "rx": int((eyes[0][4] - eyes[0][2]) / 2), "ry": int((eyes[0][5] - eyes[0][3]) / 2)},
            "eyeB": {"cx": eyes[1][0], "cy": eyes[1][1], "rx": int((eyes[1][4] - eyes[1][2]) / 2), "ry": int((eyes[1][5] - eyes[1][3]) / 2)},
            "earL": {"cx": int(sx0 + sil_w * 0.12), "cy": int(sy0 + sil_h * 0.55), "rx": int(sil_w * 0.1), "ry": int(sil_h * 0.08)},
            "earR": {"cx": int(sx1 - sil_w * 0.12), "cy": int(sy0 + sil_h * 0.55), "rx": int(sil_w * 0.1), "ry": int(sil_h * 0.08)},
            "brow": {"cx": int(fcx), "cy": int(eyes[0][1] - fh * 0.18), "rx": int(fw * 0.42), "ry": int(fh * 0.04), "band": [0.3, 0.7]},
            "jaw": {"cx": int(fcx), "cy": int(fy1 - fh * 0.08), "rx": int(fw * 0.34), "ry": int(fh * 0.12), "band": [int(fy1 - fh * 0.22), int(fy1 - fh * 0.02)]},
        },
        "eyes": eyes_out,
        "mouth": {
            "cx": mouth_cx, "cy": mouth_cy, "angle": 0.0, "halfLen": half, "bow": 0,
            "area": {"cx": mouth_cx, "cy": area_cy, "rx": area_rx, "ry": area_ry, "angle": 0},
        },
        "cheeks": [[int(fcx - fw * 0.26), int(fy0 + fh * 0.72)], [int(fcx + fw * 0.26), int(fy0 + fh * 0.72)]],
        "strands": [],
        "mesh": {
            "baseCell": 14,
            "fine": {"x0": int(fx0 - fw * 0.1), "y0": int(fy0 - fh * 0.1), "x1": int(fx1 + fw * 0.1), "y1": int(fy1 + fh * 0.1), "cell": 7},
            "handCell": 9, "tasselCell": 6, "eyeBallCell": 4, "eyeCell": 3, "spriteCell": 4,
        },
        "view": {
            "padTop": -0.07, "padSide": 0,
            "gazeCenter": [int((eyes[0][0] + eyes[1][0]) / 2), int((eyes[0][1] + eyes[1][1]) / 2)],
            "irisTravel": int(max(6, (eyes[0][4] - eyes[0][2]) * 0.18)),
        },
    }
    return rig


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("image")
    parser.add_argument("out")
    args = parser.parse_args()
    rig = analyse(args.image)
    if rig is None:
        return 3  # eyes-not-found; the message is already on stderr
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rig, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    eye_a, eye_b = rig["face"]["eyeA"], rig["face"]["eyeB"]
    print(f"rig written: {out}")
    print(f"  face  mouth=({rig['mouth']['cx']},{rig['mouth']['cy']}) halfLen={rig['mouth']['halfLen']}")
    print(f"  eyes  A=({eye_a['cx']},{eye_a['cy']}) r={eye_a['rx']}  B=({eye_b['cx']},{eye_b['cy']}) r={eye_b['rx']}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as error:  # keep the host's stderr useful
        print(f"auto_rig failed: {error}", file=sys.stderr)
        raise
        raise
