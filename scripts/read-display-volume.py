#!/usr/bin/env python3
"""Read the number shown on the right of a VOLUME screen.

The first IR pulse only recalls the current level. This script reads that
digit from a full camera frame. It prints the integer, or nothing when the
frame is not a volume screen (VIDEO 2, power-off, unreadable).
"""

import argparse
import os
import sys

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from display_geometry import straighten_fractions

# 8x12 bitmaps taken from the real VFD (9 and 2) and the same stroke style.
DIGITS = {
    "0": (
        "..####..",
        ".######.",
        "##....##",
        "##....##",
        "##....##",
        "##....##",
        "##....##",
        "##....##",
        "##....##",
        "##....##",
        ".######.",
        "..####..",
    ),
    "1": (
        "...##...",
        "..###...",
        ".####...",
        "...##...",
        "...##...",
        "...##...",
        "...##...",
        "...##...",
        "...##...",
        "...##...",
        "..####..",
        ".######.",
    ),
    "2": (
        "..####..",
        ".######.",
        "#######.",
        "##....##",
        "##....##",
        "......##",
        "......##",
        "...#####",
        "...####.",
        "..#.###.",
        ".###....",
        "..#.....",
    ),
    "3": (
        "..####..",
        ".######.",
        "##....##",
        "......##",
        "......##",
        "..#####.",
        "..#####.",
        "......##",
        "......##",
        "##....##",
        ".######.",
        "..####..",
    ),
    "4": (
        "##....##",
        "##....##",
        "##....##",
        "##....##",
        "########",
        ".#######",
        "......##",
        "......##",
        "......##",
        "......##",
        "......##",
        "......##",
    ),
    "5": (
        "########",
        "########",
        "##......",
        "##......",
        "######..",
        ".######.",
        "......##",
        "......##",
        "......##",
        "##....##",
        ".######.",
        "..####..",
    ),
    "6": (
        "..####..",
        ".######.",
        "##......",
        "##......",
        "#######.",
        "########",
        "##....##",
        "##....##",
        "##....##",
        "##....##",
        ".######.",
        "..####..",
    ),
    "7": (
        "########",
        "########",
        "......##",
        ".....##.",
        "....##..",
        "...##...",
        "...##...",
        "..##....",
        "..##....",
        ".##.....",
        ".##.....",
        ".##.....",
    ),
    "8": (
        "..####..",
        ".######.",
        "##....##",
        "##....##",
        "##....##",
        ".######.",
        ".######.",
        "##....##",
        "##....##",
        "##....##",
        ".######.",
        "..####..",
    ),
    "9": (
        "..####..",
        ".#####..",
        "######..",
        "##....##",
        "##....##",
        "##....##",
        "##....##",
        "..######",
        ".#######",
        "..######",
        "......##",
        "......##",
    ),
}


def bits(rows):
    return [1 if ch == "#" else 0 for row in rows for ch in row]


TEMPLATES = {name: bits(rows) for name, rows in DIGITS.items()}


def glass_box(image):
    """Raw-frame box (x0, y0, x1, y1) around the VFD glass, or None."""
    rgb = image.convert("RGB") if image.mode != "RGB" else image
    width, height = rgb.size
    px = rgb.load()
    samples = 0
    mean_r = [0.0] * width
    mean_b = [0.0] * width
    glass = [0] * width
    for y in range(0, height, 3):
        samples += 1
        for x in range(width):
            r, g, b = px[x, y]
            mean_r[x] += r
            mean_b[x] += b
            if (r + g + b) < 240 and r < 110 and g < 100 and (b + 10) >= r:
                glass[x] += 1
    if samples == 0 or max(glass) < height * 0.15:
        return None

    peak_at = max(range(width), key=glass.__getitem__)
    threshold = glass[peak_at] * 0.82
    x0 = peak_at
    while x0 > 0 and glass[x0 - 1] >= threshold:
        x0 -= 1
    x1 = peak_at + 1
    while x1 < width and glass[x1] >= threshold:
        x1 += 1
    core0, core1 = x0, x1

    while x0 > 2:
        red = mean_r[x0 - 1] / samples
        blue = mean_b[x0 - 1] / samples
        if red > blue + 28 and red > 90:
            break
        if (red + blue) / 2 > 175:
            break
        x0 -= 1
    while x1 < width - 2:
        red = mean_r[x1] / samples
        blue = mean_b[x1] / samples
        if (red + blue) / 2 > 120:
            break
        x1 += 1

    span = core1 - core0
    best = None
    start = None
    for y in range(height + 1):
        if y < height:
            count = 0
            for x in range(core0, core1):
                r, g, b = px[x, y]
                if (r + g + b) < 240 and r < 110 and g < 100 and (b + 10) >= r:
                    count += 1
            inside = count >= span * 0.5
        else:
            inside = False
        if inside and start is None:
            start = y
        elif not inside and start is not None:
            if best is None or (y - start) > (best[1] - best[0]):
                best = (start, y)
            start = None
    if best is None or best[1] - best[0] < 40:
        return None
    y0, y1 = best
    return x0, y0, x1, y1


def display_crop(image):
    """Return the upright VFD, including the lit glyphs and not only the dark glass."""
    rgb = image.convert("RGB")
    box = glass_box(rgb)
    if box is None:
        return None
    x0, y0, x1, y1 = box
    return rgb.crop((x0, y0, x1, y1)).rotate(90, expand=True)


def crop_fractions(image, x, y, width, height):
    """Crop a manual rectangle (fractions of the raw frame) and stand it upright."""
    rgb = image.convert("RGB")
    frame_w, frame_h = rgb.size
    x0 = max(0, min(frame_w - 2, int(round(x * frame_w))))
    y0 = max(0, min(frame_h - 2, int(round(y * frame_h))))
    x1 = max(x0 + 2, min(frame_w, int(round((x + width) * frame_w))))
    y1 = max(y0 + 2, min(frame_h, int(round((y + height) * frame_h))))
    return rgb.crop((x0, y0, x1, y1)).rotate(90, expand=True)


def text_glyphs(crop):
    width, height = crop.size
    px = crop.load()
    median = []
    flags = []
    for y in range(height):
        values = [(px[x, y][0] + px[x, y][1] + px[x, y][2]) / 3 for x in range(width)]
        ordered = sorted(values)
        med = ordered[len(ordered) // 2]
        p98 = ordered[int(len(ordered) * 0.98)]
        bright = sum(value > 120 for value in values)
        median.append(med)
        flags.append(med < 80 and p98 > 110 and bright < width * 0.4)

    best = None
    start = None
    for y, flag in enumerate(flags + [False]):
        if flag and start is None:
            start = y
        elif not flag and start is not None:
            if best is None or (y - start) > (best[1] - best[0]):
                best = (start, y)
            start = None
    if best is None or best[1] - best[0] < 12:
        return None
    y0, y1 = best
    ink = []
    for y in range(y0, y1):
        ink.append([
            1 if (px[x, y][0] + px[x, y][1] + px[x, y][2]) / 3 > median[y] + 48 else 0
            for x in range(width)
        ])
    columns = [sum(row[x] for row in ink) for x in range(width)]
    groups = []
    start = None
    for x, count in enumerate(columns + [0]):
        if count >= 2 and start is None:
            start = x
        elif count < 2 and start is not None:
            if x - start >= 2:
                groups.append([start, x - 1])
            start = None
    merged = []
    for group in groups:
        if merged and group[0] - merged[-1][1] <= 5:
            merged[-1][1] = group[1]
        else:
            merged.append(group)
    if len(merged) < 2:
        return None
    return ink, merged, width


def grid_of(ink, box):
    x0, x1 = box
    rows = len(ink)
    ys = [y for y in range(rows) if any(ink[y][x] for x in range(x0, x1 + 1))]
    if not ys:
        return None
    y0, y1 = ys[0], ys[-1]
    glyph_w = x1 - x0 + 1
    glyph_h = y1 - y0 + 1
    if glyph_h < 8 or glyph_w > 50:
        return None
    # A slim stroke stretched across the cell is the digit 1.
    if glyph_w / glyph_h < 0.45:
        return "1", None
    cells = []
    for gy in range(12):
        for gx in range(8):
            sy0 = y0 + int(gy * glyph_h / 12)
            sy1 = max(sy0 + 1, y0 + int((gy + 1) * glyph_h / 12))
            sx0 = x0 + int(gx * glyph_w / 8)
            sx1 = max(sx0 + 1, x0 + int((gx + 1) * glyph_w / 8))
            hit = 0
            total = 0
            for y in range(sy0, min(rows, sy1)):
                for x in range(sx0, min(len(ink[0]), sx1)):
                    total += 1
                    hit += ink[y][x]
            cells.append(1 if total and hit / total > 0.25 else 0)
    return None, cells


def classify(cells):
    best_name = None
    best_dist = 1
    second = 1
    for name, template in TEMPLATES.items():
        if name == "1":
            continue
        dist = sum(a != b for a, b in zip(cells, template)) / len(template)
        if dist < best_dist:
            second = best_dist
            best_dist = dist
            best_name = name
        elif dist < second:
            second = dist
    if best_name is None or best_dist > 0.28 or (second - best_dist) < 0.06:
        return None
    return best_name


def read_volume(image, crop_box=None, corners=None):
    if corners is not None:
        crop = straighten_fractions(image, corners)
    elif crop_box is not None:
        crop = crop_fractions(image, *crop_box)
    else:
        crop = display_crop(image)
    if crop is None:
        return None
    found = text_glyphs(crop)
    if found is None:
        return None
    ink, merged, width = found
    gaps = [merged[i + 1][0] - merged[i][1] for i in range(len(merged) - 1)]
    split = max(range(len(gaps)), key=gaps.__getitem__)
    # VOLUME leaves a wide hole before the number. VIDEO 2 does not.
    if gaps[split] < width * 0.09:
        return None
    number_boxes = merged[split + 1:]
    if not 1 <= len(number_boxes) <= 2:
        return None
    chars = []
    for box in number_boxes:
        slim, cells = grid_of(ink, box)
        if slim:
            chars.append(slim)
            continue
        if cells is None:
            return None
        digit = classify(cells)
        if digit is None:
            return None
        chars.append(digit)
    value = int("".join(chars))
    if value > 100:
        return None
    return value


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("image")
    parser.add_argument("--suggest", action="store_true")
    parser.add_argument("--crop", nargs=4, type=float, metavar=("X", "Y", "W", "H"))
    parser.add_argument("--corners", nargs=8, type=float)
    args = parser.parse_args()
    image = Image.open(args.image)
    if args.suggest:
        box = glass_box(image)
        if box is None:
            return 1
        x0, y0, x1, y1 = box
        frame_w, frame_h = image.size
        print(f"{x0 / frame_w:.4f} {y0 / frame_h:.4f} {(x1 - x0) / frame_w:.4f} {(y1 - y0) / frame_h:.4f}")
        return 0
    value = read_volume(
        image,
        tuple(args.crop) if args.crop is not None else None,
        args.corners,
    )
    if value is None:
        return 1
    print(value)
    return 0


if __name__ == "__main__":
    sys.exit(main())
