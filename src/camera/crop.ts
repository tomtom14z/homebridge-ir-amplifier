import { CameraRoi, CropPoint } from '../types';

function roundCrop(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function asPoint(value: unknown): CropPoint | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const point = value as Partial<CropPoint>;
  const x = Number(point.x);
  const y = Number(point.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  if (x < -0.02 || y < -0.02 || x > 1.02 || y > 1.02) {
    return null;
  }
  return { x: roundCrop(x), y: roundCrop(y) };
}

function area(corners: CropPoint[]): number {
  let sum = 0;
  for (let index = 0; index < corners.length; index += 1) {
    const current = corners[index];
    const next = corners[(index + 1) % corners.length];
    sum += current.x * next.y - next.x * current.y;
  }
  return Math.abs(sum) / 2;
}

function fromCorners(corners: CropPoint[]): CameraRoi | null {
  if (area(corners) < 0.003) {
    return null;
  }
  const xs = corners.map(point => point.x);
  const ys = corners.map(point => point.y);
  const x = Math.max(0, Math.min(...xs));
  const y = Math.max(0, Math.min(...ys));
  const right = Math.min(1, Math.max(...xs));
  const bottom = Math.min(1, Math.max(...ys));
  const width = right - x;
  const height = bottom - y;
  if (width < 0.02 || height < 0.02) {
    return null;
  }
  return {
    x: roundCrop(x),
    y: roundCrop(y),
    width: roundCrop(width),
    height: roundCrop(height),
    corners,
  };
}

function fromRect(box: Partial<CameraRoi>): CameraRoi | null {
  const x = Number(box.x);
  const y = Number(box.y);
  const width = Number(box.width);
  const height = Number(box.height);
  if (![x, y, width, height].every(number => Number.isFinite(number))) {
    return null;
  }
  if (width < 0.02 || height < 0.02 || width > 1 || height > 1) {
    return null;
  }
  if (x < 0 || y < 0 || x + width > 1.001 || y + height > 1.001) {
    return null;
  }
  return {
    x: roundCrop(x),
    y: roundCrop(y),
    width: roundCrop(width),
    height: roundCrop(height),
  };
}

/** Accepts the old rectangle, or four corners in upright order. */
export function normalizeCrop(value: unknown): CameraRoi | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const box = value as Partial<CameraRoi>;
  if (box.corners !== undefined) {
    if (!Array.isArray(box.corners) || box.corners.length !== 4) {
      return null;
    }
    const corners: CropPoint[] = [];
    for (const item of box.corners) {
      const point = asPoint(item);
      if (!point) {
        return null;
      }
      corners.push(point);
    }
    return fromCorners(corners);
  }
  return fromRect(box);
}

/** Args for crop-display.py and read-display-volume.py. Corners win over the box. */
export function pythonCropArgs(crop: CameraRoi): string[] {
  if (crop.corners?.length === 4) {
    return ['--corners', ...crop.corners.flatMap(point => [String(point.x), String(point.y)])];
  }
  return ['--crop', String(crop.x), String(crop.y), String(crop.width), String(crop.height)];
}
