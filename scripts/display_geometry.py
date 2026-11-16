"""Flatten a photographed VFD into an upright rectangle."""

import math


def solve(matrix, target):
    rows = [row[:] + [target[index]] for index, row in enumerate(matrix)]
    size = len(target)
    for col in range(size):
        pivot = max(range(col, size), key=lambda row: abs(rows[row][col]))
        rows[col], rows[pivot] = rows[pivot], rows[col]
        if abs(rows[col][col]) < 1e-10:
            return None
        scale = rows[col][col]
        for col_index in range(col, size + 1):
            rows[col][col_index] /= scale
        for row in range(size):
            if row == col:
                continue
            factor = rows[row][col]
            for col_index in range(col, size + 1):
                rows[row][col_index] -= factor * rows[col][col_index]
    return [rows[row][size] for row in range(size)]


def perspective_coeffs(source, dest):
    """Map output pixels (dest) back onto the photo (source)."""
    matrix = []
    values = []
    for (sx, sy), (dx, dy) in zip(source, dest):
        matrix.append([dx, dy, 1, 0, 0, 0, -sx * dx, -sx * dy])
        matrix.append([0, 0, 0, dx, dy, 1, -sy * dx, -sy * dy])
        values.extend((sx, sy))
    return solve(matrix, values)


def _distance(a, b):
    return math.hypot(b[0] - a[0], b[1] - a[1])


def straighten(image, corners):
    """corners: top-left, top-right, bottom-right, bottom-left, in photo pixels."""
    from PIL import Image

    top_left, top_right, bottom_right, bottom_left = corners
    width = max(2, int(round(max(_distance(top_left, top_right), _distance(bottom_left, bottom_right)))))
    height = max(2, int(round(max(_distance(top_left, bottom_left), _distance(top_right, bottom_right)))))
    dest = [(0, 0), (width - 1, 0), (width - 1, height - 1), (0, height - 1)]
    coeffs = perspective_coeffs(corners, dest)
    if coeffs is None:
        return None
    return image.transform((width, height), Image.PERSPECTIVE, coeffs, Image.BICUBIC)


def corners_from_rect(x, y, width, height, frame_w, frame_h):
    """Axis-aligned box, upright order matching Image.rotate(90)."""
    left = x * frame_w
    top = y * frame_h
    right = (x + width) * frame_w
    bottom = (y + height) * frame_h
    return [
        (right, top),
        (right, bottom),
        (left, bottom),
        (left, top),
    ]


def straighten_fractions(image, fractions):
    """fractions: eight numbers, top-left, top-right, bottom-right, bottom-left."""
    rgb = image.convert("RGB")
    width, height = rgb.size
    if len(fractions) != 8:
        return None
    points = [
        (fractions[index] * width, fractions[index + 1] * height)
        for index in range(0, 8, 2)
    ]
    return straighten(rgb, points)
