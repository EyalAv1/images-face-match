import fs from "node:fs/promises";
import path from "node:path";
import { IMAGE_EXTENSIONS, PhotoStorage, StoredPhoto } from "./types";

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".heic": "image/heic", ".heif": "image/heif", ".tif": "image/tiff", ".tiff": "image/tiff",
};

/** Photos in a folder on the server's own disk (handy for local testing). */
export class LocalFolderStorage implements PhotoStorage {
  readonly kind = "local";
  private root: string;
  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async list(): Promise<StoredPhoto[]> {
    const out: StoredPhoto[] = [];
    const walk = async (dir: string) => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile() && IMAGE_EXTENSIONS.test(entry.name)) {
          const st = await fs.stat(full);
          const rel = path.relative(this.root, full);
          out.push({
            id: rel,
            name: entry.name,
            mimeType: MIME[path.extname(entry.name).toLowerCase()] ?? "application/octet-stream",
            version: `${st.size}-${st.mtimeMs}`,
          });
        }
      }
    };
    await walk(this.root);
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  async read(id: string): Promise<Buffer> {
    const full = path.resolve(this.root, id);
    if (!full.startsWith(this.root + path.sep)) throw new Error("Invalid photo id");
    return fs.readFile(full);
  }
}
