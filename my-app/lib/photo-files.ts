import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { getPhoto, IndexedPhoto, previewPath, thumbPath } from "./face-index";
import { getStorage } from "./storage";

export type PhotoSize = "thumb" | "preview";

const inflight = new Map<string, Promise<Buffer>>();

async function makePreview(photo: IndexedPhoto): Promise<Buffer> {
  const bytes = await getStorage().read(photo.id);
  const out = await sharp(bytes, { failOn: "none" })
    .rotate()
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
  const file = previewPath(photo.key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, out);
  return out;
}

/** Small JPEGs for the gallery and viewer, cached on the server's disk. */
export async function readSized(key: string, size: PhotoSize): Promise<Buffer> {
  const photo = getPhoto(key);
  if (!photo) throw new Error("Unknown photo");
  if (size === "thumb" && fs.existsSync(thumbPath(key))) return fs.readFileSync(thumbPath(key));
  if (fs.existsSync(previewPath(key))) return fs.readFileSync(previewPath(key));
  let p = inflight.get(key);
  if (!p) {
    p = makePreview(photo).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

/** The untouched original file, for downloads. */
export async function readOriginal(key: string): Promise<{ photo: IndexedPhoto; bytes: Buffer }> {
  const photo = getPhoto(key);
  if (!photo) throw new Error("Unknown photo");
  return { photo, bytes: await getStorage().read(photo.id) };
}
