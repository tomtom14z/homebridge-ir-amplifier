#!/usr/bin/env python3
"""Crop a camera frame to the amplifier VFD glass and rotate it upright.

The glass is dark and cool (purple), not pure black. Wood is warm and the
chrome bezel is bright, so a luminance threshold alone grabs both.
"""

import argparse
import os
import sys

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from display_geometry import straighten_fractions


def glass_columns(pixels, width, height):
    scores = [0] * width
    for y in range(height):
        row = y * width * 3
        for x in range(width):
            i = row + x * 3
            r = pixels[i]
            g = pixels[i + 1]
            b = pixels[i + 2]
            if (r + g + b) < 240 and r < 110 and g < 100 and (b + 10) >= r:
                scores[x] += 1
    return scores


def expand_peak(scores, ratio):
    peak_at = max(range(len(scores)), key=scores.__getitem__)
    peak = scores[peak_at]
    if peak <= 0:
        return None
    threshold = peak * ratio
    start = peak_at
    while start > 0 and scores[start - 1] >= threshold:
        start -= 1
    end = peak_at + 1
    while end < len(scores) and scores[end] >= threshold:
        end += 1
    return start, end


def longest_run(scores, threshold):
    best = None
    start = None
    for index, score in enumerate(scores):
        if score >= threshold:
            if start is None:
                start = index
        elif start is not None:
            if best is None or (index - start) > (best[1] - best[0]):
                best = (start, index)
            start = None
    if start is not None and (best is None or (len(scores) - start) > (best[1] - best[0])):
        best = (start, len(scores))
    return best


def find_glass(image):
    rgb = image.convert("RGB")
    width, height = rgb.size
    pixels = rgb.tobytes()
    columns = glass_columns(pixels, width, height)
    span = expand_peak(columns, 0.82)
    if span is None:
        return None
    x0, x1 = span
    glass_width = x1 - x0
    if glass_width < 8:
        return None

    rows = [0] * height
    for y in range(height):
        row = y * width * 3
        count = 0
        for x in range(x0, x1):
            i = row + x * 3
            r = pixels[i]
            g = pixels[i + 1]
            b = pixels[i + 2]
            if (r + g + b) < 240 and r < 110 and g < 100 and (b + 10) >= r:
                count += 1
        rows[y] = count

    run = longest_run(rows, glass_width * 0.55)
    if run is None:
        return None
    y0, y1 = run
    inset = 3
    if (x1 - x0) > inset * 4 and (y1 - y0) > inset * 4:
        x0 += inset
        y0 += inset
        x1 -= inset
        y1 -= inset

    box_w = x1 - x0
    box_h = y1 - y0
    if min(box_w, box_h) < 8 or max(box_w, box_h) / min(box_w, box_h) < 3:
        return None
    return x0, y0, x1, y1


def crop_fractions(image, x, y, width, height):
    """Manual rectangle, fractions of the raw frame, stood upright."""
    rgb = image.convert("RGB")
    frame_w, frame_h = rgb.size
    x0 = max(0, min(frame_w - 2, int(round(x * frame_w))))
    y0 = max(0, min(frame_h - 2, int(round(y * frame_h))))
    x1 = max(x0 + 2, min(frame_w, int(round((x + width) * frame_w))))
    y1 = max(y0 + 2, min(frame_h, int(round((y + height) * frame_h))))
    return rgb.crop((x0, y0, x1, y1)).rotate(90, expand=True)


def prepare_ocr(rgb):
    """Black VFD glyphs on white, tight around the lit line."""
    width, height = rgb.size
    pixels = rgb.load()
    # The lit segments sit well above the dark glass. 100 keeps the strokes
    # without pulling in the bezel.
    threshold = 100
    ink = [[0] * width for _ in range(height)]
    for y in range(height):
        for x in range(width):
            red, green, blue = pixels[x, y]
            bright = (red + green + blue) / 3
            if bright >= threshold and blue + 10 >= red and green + 5 >= red:
                ink[y][x] = 1

    best = None
    start = None
    counts = [sum(ink[y]) for y in range(height)]
    for y, count in enumerate(counts + [0]):
        on = count > 12
        if on and start is None:
            start = y
        elif not on and start is not None:
            if y - start >= 8 and (best is None or (y - start) > (best[1] - best[0])):
                best = (start, y)
            start = None
    if best is None:
        return None
    y0, y1 = best
    columns = [sum(ink[y][x] for y in range(y0, y1)) for x in range(width)]
    xs = [x for x, count in enumerate(columns) if count >= 2]
    if len(xs) < 8:
        return None

    pad = 8
    left = max(0, xs[0] - pad)
    right = min(width, xs[-1] + 1 + pad)
    top = max(0, y0 - pad)
    bottom = min(height, y1 + pad)
    out = Image.new("L", (right - left, bottom - top), 255)
    dest = out.load()
    for y in range(y0, y1):
        for x in range(xs[0], xs[-1] + 1):
            if ink[y][x]:
                dest[x - left, y - top] = 0
    return out.resize((out.size[0] * 4, out.size[1] * 4), Image.NEAREST)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("dest")
    parser.add_argument("--rotate", type=int, default=90)
    parser.add_argument("--upsample", type=int, default=1)
    parser.add_argument("--crop", nargs=4, type=float, metavar=("X", "Y", "W", "H"))
    parser.add_argument(
        "--corners",
        nargs=8,
        type=float,
        metavar=("X1", "Y1", "X2", "Y2", "X3", "Y3", "X4", "Y4"),
        help="Upright order: top-left, top-right, bottom-right, bottom-left, as fractions",
    )
    parser.add_argument("--ocr", action="store_true")
    args = parser.parse_args()

    image = Image.open(args.source)
    if args.corners is not None:
        cropped = straighten_fractions(image, args.corners)
        if cropped is None:
            print("cadre impossible à redresser", file=sys.stderr)
            return 3
    elif args.crop is not None:
        cropped = crop_fractions(image, *args.crop)
    else:
        box = find_glass(image)
        if box is None:
            print("no display glass found", file=sys.stderr)
            return 3
        x0, y0, x1, y1 = box
        cropped = image.convert("RGB").crop((x0, y0, x1, y1))
        if args.rotate % 360:
            cropped = cropped.rotate(args.rotate, expand=True)

    if args.ocr:
        prepared = prepare_ocr(cropped)
        if prepared is None:
            print("no lit text", file=sys.stderr)
            return 3
        prepared.save(args.dest)
        print(f"ocr {prepared.size[0]}x{prepared.size[1]}")
        return 0

    if args.upsample > 1:
        cropped = cropped.resize(
            (cropped.size[0] * args.upsample, cropped.size[1] * args.upsample),
            Image.NEAREST,
        )
    cropped.save(args.dest, quality=95)
    print(f"crop -> {cropped.size[0]}x{cropped.size[1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
