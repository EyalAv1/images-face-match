import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { config } from "./config";
import { decodeImage, FaceEngine, getEngine, modelDir, recognizerKind, RecognizerKind } from "./face/engine";
import { dot, yawScore } from "./face/geometry";
import { getStorage, PhotoStorage, StoredPhoto } from "./storage";

export interface IndexedFace {
  box: [number, number, number, number]; // x, y, w, h as fractions of the photo
  e: string; // base64 Float32Array (normalized fingerprint)
  px?: number; // face width in pixels of the analyzed image
  yaw?: number; // 0 = frontal, ~0.5+ = profile
}

export interface IndexedPhoto {
  key: string; // sha1 of storage id; used for cache file names
  id: string; // storage id, server-side only
  name: string;
  mimeType: string;
  version: string;
  width: number;
  height: number;
  faces: IndexedFace[];
  error?: string;
}

export interface FaceIndex {
  version: 1;
  /** Fingerprints from different models can't be compared; a change forces a full re-scan. */
  recognizer?: RecognizerKind;
  storage: string;
  updatedAt: string;
  photos: IndexedPhoto[];
}

export interface IndexStatus {
  state: "idle" | "running" | "error";
  total: number;
  processed: number;
  failed: number;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

interface LoadedIndex {
  index: FaceIndex;
  byKey: Map<string, IndexedPhoto>;
  embeddings: { key: string; e: Float32Array; penalty: number }[];
}

/** Default match thresholds per model, tuned to avoid showing strangers' photos. */
export const DEFAULT_THRESHOLDS: Record<RecognizerKind, number> = { arcface: 0.4, sface: 0.48 };

export function matchThreshold(): number {
  return config.matchThresholdOverride ?? DEFAULT_THRESHOLDS[recognizerKind(modelDir())];
}

/**
 * Small or turned-away faces give noisy fingerprints that can look like
 * anyone, so they need a stronger match to count.
 */
export function facePenalty(px?: number, yaw?: number): number {
  let p = 0;
  if (px !== undefined && px < 64) p += 0.05;
  if (yaw !== undefined && yaw > 0.35) p += 0.05;
  return p;
}

// Survive Next.js module re-evaluation in dev.
const g = globalThis as unknown as {
  __faceIndex?: LoadedIndex | null;
  __indexStatus?: IndexStatus;
  __indexRun?: Promise<void> | null;
};
g.__indexStatus ??= { state: "idle", total: 0, processed: 0, failed: 0 };

export const keyFor = (id: string) => crypto.createHash("sha1").update(id).digest("hex");

export const indexPath = () => path.join(config.dataDir, "face-index.json");
export const thumbPath = (key: string) => path.join(config.dataDir, "thumbs", `${key}.jpg`);
export const previewPath = (key: string) => path.join(config.dataDir, "previews", `${key}.jpg`);

export function encodeEmbedding(e: Float32Array): string {
  return Buffer.from(e.buffer, e.byteOffset, e.byteLength).toString("base64");
}

export function decodeEmbedding(s: string): Float32Array {
  const b = Buffer.from(s, "base64");
  const copy = new Uint8Array(b); // aligned copy
  return new Float32Array(copy.buffer);
}

function hydrate(index: FaceIndex): LoadedIndex {
  const byKey = new Map<string, IndexedPhoto>();
  const embeddings: LoadedIndex["embeddings"] = [];
  for (const p of index.photos) {
    byKey.set(p.key, p);
    for (const f of p.faces) embeddings.push({ key: p.key, e: decodeEmbedding(f.e), penalty: facePenalty(f.px, f.yaw) });
  }
  return { index, byKey, embeddings };
}

export function loadIndex(): LoadedIndex | null {
  if (g.__faceIndex !== undefined && g.__faceIndex !== null) return g.__faceIndex;
  const file = indexPath();
  if (!fs.existsSync(file)) return null;
  const index = JSON.parse(fs.readFileSync(file, "utf8")) as FaceIndex;
  // An index built with another face model is useless for matching: ignore it until re-scanned.
  if ((index.recognizer ?? "sface") !== recognizerKind(modelDir())) return null;
  g.__faceIndex = hydrate(index);
  return g.__faceIndex;
}

function saveIndex(index: FaceIndex) {
  fs.mkdirSync(path.dirname(indexPath()), { recursive: true });
  const tmp = `${indexPath()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index));
  fs.renameSync(tmp, indexPath());
  g.__faceIndex = hydrate(index);
}

export function getPhoto(key: string): IndexedPhoto | undefined {
  return loadIndex()?.byKey.get(key);
}

export function getIndexStatus(): IndexStatus & { photos: number; faces: number } {
  const idx = loadIndex();
  return {
    ...g.__indexStatus!,
    photos: idx?.index.photos.length ?? 0,
    faces: idx?.embeddings.length ?? 0,
  };
}

/** Keys of photos containing a face similar to `embedding`, in photo-name order. */
export function findMatches(embedding: Float32Array, threshold = matchThreshold()): string[] {
  const idx = loadIndex();
  if (!idx) return [];
  const best = new Map<string, number>();
  for (const { key, e, penalty } of idx.embeddings) {
    const s = dot(embedding, e);
    if (s >= threshold + penalty && s > (best.get(key) ?? -1)) best.set(key, s);
  }
  return idx.index.photos.filter((p) => best.has(p.key)).map((p) => p.key);
}

async function indexOne(engine: FaceEngine, storage: PhotoStorage, f: StoredPhoto): Promise<IndexedPhoto> {
  const key = keyFor(f.id);
  const base = { key, id: f.id, name: f.name, mimeType: f.mimeType, version: f.version };
  try {
    const bytes = await storage.read(f.id);
    const img = await decodeImage(bytes, config.indexMaxSide);
    const faces = await engine.analyze(img, { tiles: true, minFaceSize: 32, scoreThreshold: 0.8 });

    // Save the gallery thumbnail and the full-screen preview now, while the photo
    // is already downloaded, so guests never wait for Google Drive.
    fs.mkdirSync(path.dirname(thumbPath(key)), { recursive: true });
    fs.mkdirSync(path.dirname(previewPath(key)), { recursive: true });
    const raw = () =>
      sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.length), {
        raw: { width: img.width, height: img.height, channels: 3 },
      });
    await raw().resize({ width: 480, height: 480, fit: "inside" }).jpeg({ quality: 78, mozjpeg: true }).toFile(thumbPath(key));
    await raw().jpeg({ quality: 82, mozjpeg: true }).toFile(previewPath(key));

    return {
      ...base,
      width: img.width,
      height: img.height,
      faces: faces.map((x) => ({
        box: [x.x / img.width, x.y / img.height, x.w / img.width, x.h / img.height],
        e: encodeEmbedding(x.embedding),
        px: Math.round(x.w),
        yaw: Math.round(yawScore(x.landmarks) * 100) / 100,
      })),
    };
  } catch (err) {
    return { ...base, width: 0, height: 0, faces: [], error: String((err as Error)?.message ?? err) };
  }
}

/**
 * Photos scanned by older versions have no saved preview yet. Make them in the
 * background once, so opening a photo is instant instead of a Drive download.
 */
async function warmPreviews(storage: PhotoStorage, log: (m: string) => void) {
  const photos = (loadIndex()?.index.photos ?? []).filter((p) => !p.error && !fs.existsSync(previewPath(p.key)));
  if (photos.length === 0) return;
  log(`preparing ${photos.length} full-size previews in the background`);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < photos.length) {
      const p = photos[next++];
      try {
        const out = await sharp(await storage.read(p.id), { failOn: "none" })
          .rotate()
          .resize({ width: config.indexMaxSide, height: config.indexMaxSide, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 82, mozjpeg: true })
          .toBuffer();
        fs.mkdirSync(path.dirname(previewPath(p.key)), { recursive: true });
        fs.writeFileSync(previewPath(p.key), out);
      } catch {
        // made on demand later instead
      }
      if (++done % 100 === 0) log(`previews ${done}/${photos.length}`);
    }
  };
  await Promise.all(Array.from({ length: config.indexConcurrency }, worker));
  log("previews ready");
}

/**
 * Bring the index up to date with storage. Only new or changed photos are
 * analyzed; removed photos are dropped. Safe to call repeatedly: concurrent
 * calls share one run.
 */
export function syncIndex(opts: { full?: boolean; log?: (msg: string) => void } = {}): Promise<void> {
  if (g.__indexRun) return g.__indexRun;
  const log = opts.log ?? ((m: string) => console.log(`[index] ${m}`));
  const status = g.__indexStatus!;

  g.__indexRun = (async () => {
    Object.assign(status, { state: "running", total: 0, processed: 0, failed: 0, startedAt: new Date().toISOString(), finishedAt: undefined, error: undefined });
    try {
      const storage = getStorage();
      const engine = await getEngine();
      const existing = opts.full ? new Map<string, IndexedPhoto>() : new Map((loadIndex()?.index.photos ?? []).map((p) => [p.id, p]));
      const files = await storage.list();
      const todo = files.filter((f) => {
        const old = existing.get(f.id);
        return !old || old.version !== f.version || !!old.error;
      });
      status.total = todo.length;
      log(`${files.length} photos in ${storage.kind}, ${todo.length} to analyze`);
      if (files.length === 0) log(storage.emptyHint?.() ?? "No photos found in the photo folder.");

      const results = new Map<string, IndexedPhoto>();
      for (const f of files) {
        const old = existing.get(f.id);
        if (old && !todo.includes(f)) results.set(f.id, old);
      }
      const build = (): FaceIndex => ({
        version: 1,
        recognizer: engine.kind,
        storage: storage.kind,
        updatedAt: new Date().toISOString(),
        photos: files.map((f) => results.get(f.id)).filter((p): p is IndexedPhoto => !!p),
      });

      let next = 0;
      let sinceSave = 0;
      const worker = async () => {
        while (next < todo.length) {
          const f = todo[next++];
          const photo = await indexOne(engine, storage, f);
          results.set(f.id, photo);
          status.processed++;
          if (photo.error) {
            status.failed++;
            log(`failed ${f.name}: ${photo.error}`);
          }
          if (++sinceSave >= 10) {
            sinceSave = 0;
            saveIndex(build());
            log(`${status.processed}/${status.total}`);
          }
        }
      };
      await Promise.all(Array.from({ length: config.indexConcurrency }, worker));

      // Remove cached images of photos that are gone.
      const live = new Set(files.map((f) => keyFor(f.id)));
      for (const p of existing.values()) {
        if (!live.has(p.key)) {
          fs.rmSync(thumbPath(p.key), { force: true });
          fs.rmSync(previewPath(p.key), { force: true });
        }
      }
      saveIndex(build());
      Object.assign(status, { state: "idle", finishedAt: new Date().toISOString() });
      log(`done: ${status.processed} analyzed, ${status.failed} failed`);
      await warmPreviews(storage, log);
    } catch (err) {
      Object.assign(status, { state: "error", error: String((err as Error)?.message ?? err), finishedAt: new Date().toISOString() });
      log(`error: ${status.error}`);
    } finally {
      g.__indexRun = null;
    }
  })();
  return g.__indexRun;
}

/** For tests. */
export function resetIndexCache() {
  g.__faceIndex = undefined;
}
