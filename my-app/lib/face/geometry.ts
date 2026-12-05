/**
 * Pure math helpers for face detection post-processing and alignment.
 * No native dependencies, so these are easy to unit test.
 */

export type Point = [number, number];

export interface DetectedFace {
  /** Bounding box in source-image pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 5 landmarks: right eye, left eye, nose tip, right mouth corner, left mouth corner. */
  landmarks: Point[];
  score: number;
}

export function iou(a: DetectedFace, b: DetectedFace): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union <= 0 ? 0 : inter / union;
}

/** Greedy non-maximum suppression, highest score first. */
export function nms(faces: DetectedFace[], iouThreshold: number): DetectedFace[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const kept: DetectedFace[] = [];
  for (const f of sorted) {
    if (kept.every((k) => iou(k, f) <= iouThreshold)) kept.push(f);
  }
  return kept;
}

/** Reference landmark positions for a 112x112 aligned face (ArcFace / SFace standard). */
export const ALIGNED_LANDMARKS_112: Point[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/**
 * Least-squares similarity transform (rotation + uniform scale + translation)
 * mapping `src` points onto `dst` points (Umeyama, 2D, no reflection).
 * Returns the 2x3 matrix [a, -b, tx; b, a, ty] as [a, b, tx, ty].
 */
export function similarityTransform(src: Point[], dst: Point[]): [number, number, number, number] {
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    sx += src[i][0]; sy += src[i][1];
    dx += dst[i][0]; dy += dst[i][1];
  }
  sx /= n; sy /= n; dx /= n; dy /= n;

  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - sx, py = src[i][1] - sy;
    const qx = dst[i][0] - dx, qy = dst[i][1] - dy;
    num1 += px * qx + py * qy;
    num2 += px * qy - py * qx;
    den += px * px + py * py;
  }
  if (den === 0) return [1, 0, dx - sx, dy - sy];
  const a = num1 / den;
  const b = num2 / den;
  const tx = dx - (a * sx - b * sy);
  const ty = dy - (b * sx + a * sy);
  return [a, b, tx, ty];
}

/**
 * Warp an interleaved RGB image with a similarity transform into an
 * outW x outH image, using bilinear sampling (out-of-bounds = black).
 * Returns planar float32 data in CHW order (R, G, B planes), values 0..255.
 */
export function warpSimilarityToCHW(
  rgb: Uint8Array,
  width: number,
  height: number,
  m: [number, number, number, number],
  outW: number,
  outH: number,
): Float32Array {
  const [a, b, tx, ty] = m;
  // Inverse of [a -b; b a] is 1/(a^2+b^2) * [a b; -b a]
  const det = a * a + b * b;
  const ia = a / det, ib = b / det;
  const out = new Float32Array(3 * outW * outH);
  const plane = outW * outH;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const u = x - tx, v = y - ty;
      const srcX = ia * u + ib * v;
      const srcY = -ib * u + ia * v;
      const x0 = Math.floor(srcX), y0 = Math.floor(srcY);
      const fx = srcX - x0, fy = srcY - y0;
      const o = y * outW + x;
      for (let c = 0; c < 3; c++) {
        let val = 0;
        for (let j = 0; j < 2; j++) {
          const yy = y0 + j;
          if (yy < 0 || yy >= height) continue;
          const wy = j === 0 ? 1 - fy : fy;
          for (let i = 0; i < 2; i++) {
            const xx = x0 + i;
            if (xx < 0 || xx >= width) continue;
            const wx = i === 0 ? 1 - fx : fx;
            val += wx * wy * rgb[(yy * width + xx) * 3 + c];
          }
        }
        out[c * plane + o] = val;
      }
    }
  }
  return out;
}

export function l2normalize(v: Float32Array): Float32Array {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const n = Math.sqrt(s) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** Cosine similarity of two already-normalized vectors. */
export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export interface Tile {
  x: number;
  y: number;
  size: number;
}

/**
 * Overlapping square tiles that cover a width x height image. Used so small
 * faces in big group photos still get detected by a fixed 640px model.
 */
export function makeTiles(width: number, height: number, size: number, overlap: number): Tile[] {
  if (width <= size && height <= size) return [];
  const step = Math.max(1, size - overlap);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let x = 0; ; x += step) {
    if (x + size >= width) { xs.push(Math.max(0, width - size)); break; }
    xs.push(x);
  }
  for (let y = 0; ; y += step) {
    if (y + size >= height) { ys.push(Math.max(0, height - size)); break; }
    ys.push(y);
  }
  const tiles: Tile[] = [];
  for (const y of ys) for (const x of xs) tiles.push({ x, y, size });
  return tiles;
}

/**
 * Rough head-turn measure from landmarks: 0 = looking straight at the camera,
 * around 0.5 or more = strong profile. Profile faces give unreliable fingerprints.
 */
export function yawScore(landmarks: Point[]): number {
  if (landmarks.length < 3) return 0;
  const [re, le, nose] = landmarks;
  const eyeDist = Math.hypot(le[0] - re[0], le[1] - re[1]) || 1;
  const midX = (re[0] + le[0]) / 2;
  return Math.abs(nose[0] - midX) / eyeDist;
}
