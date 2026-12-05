import { Readable } from "node:stream";
import archiver from "archiver";
import { currentSession, json, safeFileName } from "@/lib/http";
import { readOriginal } from "@/lib/photo-files";
import { resolveSelection } from "@/lib/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Downloads original photos from this guest's matches only.
 *   /api/download            -> all matched photos
 *   /api/download?select=0,4 -> just those (positions outside the match are ignored)
 * One photo comes back as the file itself, several as a ZIP.
 */
export async function GET(req: Request) {
  const { session } = await currentSession();
  if (!session) return json({ error: "Your session expired. Please take a new selfie." }, 401);

  const keys = resolveSelection(session, new URL(req.url).searchParams.get("select"));
  if (keys.length === 0) return json({ error: "No photos selected." }, 400);

  if (keys.length === 1) {
    try {
      const { photo, bytes } = await readOriginal(keys[0]);
      return new Response(new Uint8Array(bytes), {
        headers: {
          "content-type": photo.mimeType,
          "content-disposition": `attachment; filename="${safeFileName(photo.name)}"`,
          "cache-control": "no-store",
        },
      });
    } catch (err) {
      console.error("[download] failed", err);
      return json({ error: "Couldn't download this photo." }, 502);
    }
  }

  const zip = archiver("zip", { store: true }); // JPEGs are already compressed
  const used = new Set<string>();
  (async () => {
    try {
      for (const key of keys) {
        const { photo, bytes } = await readOriginal(key);
        let name = safeFileName(photo.name);
        for (let i = 2; used.has(name.toLowerCase()); i++) name = name.replace(/(\.[^.]*)?$/, `-${i}$1`);
        used.add(name.toLowerCase());
        zip.append(bytes, { name });
      }
      await zip.finalize();
    } catch (err) {
      console.error("[download] zip failed", err);
      zip.abort();
    }
  })();

  return new Response(Readable.toWeb(zip) as ReadableStream, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="my-photos.zip"`,
      "cache-control": "no-store",
    },
  });
}
