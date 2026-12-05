import path from "node:path";
import fs from "node:fs";
import * as ort from "onnxruntime-node";
import sharp from "sharp";
import {
  ALIGNED_LANDMARKS_112,
  DetectedFace,
  l2normalize,
  makeTiles,
  nms,
  Point,
  similarityTransform,
  warpSimilarityToCHW,
} from "./geometry";

export const DETECTOR_FILE = "face_detection_yunet_2023mar.onnx";
export const RECOGNIZER_FILE = "face_recognition_sface_2021dec.onnx";
/** InsightFace ArcFace R50 (WebFace600K): far more accurate in big galleries. */
export const ARCFACE_FILE = "w600k_r50.onnx";

export type RecognizerKind = "arcface" | "sface";

/** Which recognizer to use: RECOGNIZER env, else ArcFace when its model is present. */
export function recognizerKind(dir: string): RecognizerKind {
  const want = process.env.RECOGNIZER;
  if (want === "sface" || want === "arcface") return want;
  return fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, ARCFACE_FILE)) ? "arcface" : "sface";
}

// Keep memory low on small servers: no libvips cache, one image at a time.
sharp.cache(false);
sharp.concurrency(1);

const DET_SIZE = 640; // YuNet ONNX model has a fixed 640x640 input
const STRIDES = [8, 16, 32] as const;

export interface RawImage {
  data: Uint8Array; // interleaved RGB
  width: number;
  height: number;
}

export interface FaceWithEmbedding extends DetectedFace {
  embedding: Float32Array; // L2-normalized, 128-d
}

export interface DetectOptions {
  scoreThreshold?: number;
  nmsThreshold?: number;
  /** Also scan overlapping tiles (better for small faces in group photos). */
  tiles?: boolean;
  /** Ignore faces smaller than this (in working-image pixels). */
  minFaceSize?: number;
}

/** Decode any image (JPEG/PNG/HEIC-if-supported/WebP), fix EXIF rotation, cap size. */
export async function decodeImage(input: Buffer, maxSide: number): Promise<RawImage> {
  const { data, info } = await sharp(input, { failOn: "none" })
    .rotate()
    .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}

export class FaceEngine {
  private constructor(
    private detector: ort.InferenceSession,
    private recognizer: ort.InferenceSession,
    readonly kind: RecognizerKind,
  ) {}

  static async load(modelDir: string, kind: RecognizerKind = recognizerKind(modelDir)): Promise<FaceEngine> {
    const detPath = path.join(modelDir, DETECTOR_FILE);
    const recPath = path.join(modelDir, kind === "arcface" ? ARCFACE_FILE : RECOGNIZER_FILE);
    for (const p of [detPath, recPath]) {
      if (!fs.existsSync(/*turbopackIgnore: true*/ p)) {
        throw new Error(`Face model missing: ${p}. Run "npm run models" to download the models.`);
      }
    }
    const opts: ort.InferenceSession.SessionOptions = { logSeverityLevel: 3, enableCpuMemArena: false };
    const [detector, recognizer] = await Promise.all([
      ort.InferenceSession.create(detPath, opts),
      ort.InferenceSession.create(recPath, opts),
    ]);
    return new FaceEngine(detector, recognizer, kind);
  }

  /** Run YuNet on one square region of the image (scaled to fit 640x640). */
  private async detectRegion(
    img: RawImage,
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    scoreThreshold: number,
  ): Promise<DetectedFace[]> {
    const scale = Math.min(DET_SIZE / rw, DET_SIZE / rh);
    const sw = Math.max(1, Math.round(rw * scale));
    const sh = Math.max(1, Math.round(rh * scale));

    let pipeline = sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.length), {
      raw: { width: img.width, height: img.height, channels: 3 },
    });
    if (rx !== 0 || ry !== 0 || rw !== img.width || rh !== img.height) {
      pipeline = pipeline.extract({ left: rx, top: ry, width: rw, height: rh });
    }
    const resized = await pipeline.resize(sw, sh, { fit: "fill" }).raw().toBuffer();

    // BGR, CHW, raw 0..255, zero padded to 640x640 (same as OpenCV blobFromImage defaults).
    const plane = DET_SIZE * DET_SIZE;
    const input = new Float32Array(3 * plane);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const s = (y * sw + x) * 3;
        const d = y * DET_SIZE + x;
        input[d] = resized[s + 2];
        input[plane + d] = resized[s + 1];
        input[2 * plane + d] = resized[s];
      }
    }
    const out = await this.detector.run({ input: new ort.Tensor("float32", input, [1, 3, DET_SIZE, DET_SIZE]) });

    const faces: DetectedFace[] = [];
    for (const stride of STRIDES) {
      const cls = out[`cls_${stride}`].data as Float32Array;
      const obj = out[`obj_${stride}`].data as Float32Array;
      const bbox = out[`bbox_${stride}`].data as Float32Array;
      const kps = out[`kps_${stride}`].data as Float32Array;
      const cols = DET_SIZE / stride;
      const rows = DET_SIZE / stride;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          const clsScore = Math.min(1, Math.max(0, cls[idx]));
          const objScore = Math.min(1, Math.max(0, obj[idx]));
          const score = Math.sqrt(clsScore * objScore);
          if (score < scoreThreshold) continue;
          const cx = (c + bbox[idx * 4]) * stride;
          const cy = (r + bbox[idx * 4 + 1]) * stride;
          const w = Math.exp(bbox[idx * 4 + 2]) * stride;
          const h = Math.exp(bbox[idx * 4 + 3]) * stride;
          const landmarks: Point[] = [];
          for (let n = 0; n < 5; n++) {
            landmarks.push([
              rx + ((kps[idx * 10 + 2 * n] + c) * stride) / scale,
              ry + ((kps[idx * 10 + 2 * n + 1] + r) * stride) / scale,
            ]);
          }
          faces.push({
            x: rx + (cx - w / 2) / scale,
            y: ry + (cy - h / 2) / scale,
            w: w / scale,
            h: h / scale,
            landmarks,
            score,
          });
        }
      }
    }
    return faces;
  }

  async detect(img: RawImage, opts: DetectOptions = {}): Promise<DetectedFace[]> {
    const scoreThreshold = opts.scoreThreshold ?? 0.8;
    const nmsThreshold = opts.nmsThreshold ?? 0.3;
    let faces = await this.detectRegion(img, 0, 0, img.width, img.height, scoreThreshold);
    if (opts.tiles) {
      // Tiles of ~half the long side give small faces ~2x more pixels in the detector.
      const tileSize = Math.max(DET_SIZE, Math.round(Math.max(img.width, img.height) / 2));
      for (const t of makeTiles(img.width, img.height, tileSize, Math.round(tileSize / 4))) {
        const tw = Math.min(t.size, img.width - t.x);
        const th = Math.min(t.size, img.height - t.y);
        faces = faces.concat(await this.detectRegion(img, t.x, t.y, tw, th, scoreThreshold));
      }
    }
    const minSize = opts.minFaceSize ?? 0;
    return nms(faces, nmsThreshold).filter((f) => Math.min(f.w, f.h) >= minSize);
  }

  /** Align a detected face to 112x112 and compute its normalized SFace embedding. */
  async embed(img: RawImage, face: DetectedFace): Promise<Float32Array> {
    const m = similarityTransform(face.landmarks, ALIGNED_LANDMARKS_112);
    const chw = warpSimilarityToCHW(img.data, img.width, img.height, m, 112, 112); // RGB planes, 0..255
    if (this.kind === "arcface") for (let i = 0; i < chw.length; i++) chw[i] = (chw[i] - 127.5) / 127.5;
    const input = this.recognizer.inputNames[0];
    const out = await this.recognizer.run({ [input]: new ort.Tensor("float32", chw, [1, 3, 112, 112]) });
    return l2normalize(out[this.recognizer.outputNames[0]].data as Float32Array);
  }

  async analyze(img: RawImage, opts: DetectOptions = {}): Promise<FaceWithEmbedding[]> {
    const faces = await this.detect(img, opts);
    const result: FaceWithEmbedding[] = [];
    for (const f of faces) result.push({ ...f, embedding: await this.embed(img, f) });
    return result;
  }
}

let enginePromise: Promise<FaceEngine> | null = null;

export function modelDir(): string {
  return process.env.MODEL_DIR || path.join(process.cwd(), "models");
}

/** Process-wide singleton (models are ~40MB, load once). */
export function getEngine(): Promise<FaceEngine> {
  if (!enginePromise) {
    enginePromise = FaceEngine.load(modelDir()).catch((e) => {
      enginePromise = null;
      throw e;
    });
  }
  return enginePromise;
}
