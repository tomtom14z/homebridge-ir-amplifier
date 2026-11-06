#!/usr/bin/env python3
"""Crop a camera frame to the amplifier VFD glass and rotate it upright.

The glass is dark and cool (purple), not pure black. Wood is warm and the
chrome bezel is bright, so a luminance threshold alone grabs both.
"""

import argparse
import sys

from PIL import Image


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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("dest")
    parser.add_argument("--rotate", type=int, default=90)
    parser.add_argument("--upsample", type=int, default=1)
    args = parser.parse_args()

    image = Image.open(args.source)
    box = find_glass(image)
    if box is None:
        print("no display glass found", file=sys.stderr)
        return 3

    x0, y0, x1, y1 = box
    cropped = image.crop((x0, y0, x1, y1))
    if args.rotate % 360:
        cropped = cropped.rotate(args.rotate, expand=True)
    if args.upsample > 1:
        cropped = cropped.resize(
            (cropped.size[0] * args.upsample, cropped.size[1] * args.upsample),
            Image.NEAREST,
        )
    cropped.save(args.dest, quality=95)
    print(f"crop {x0} {y0} {x1 - x0} {y1 - y0} -> {cropped.size[0]}x{cropped.size[1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
