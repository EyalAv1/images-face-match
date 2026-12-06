import { requireGuest } from "@/lib/auth";
import { Readable } from "node:stream";
import archiver from "archiver";
import { currentSession, json, safeFileName } from "@/lib/http";
import { readOriginal } from "@/lib/photo-files";
import { resolveSelection } from "@/lib/sessions";
import { resolveDownloadLink } from "@/lib/download-links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Downloads original photos from this guest's matches only.
 *   /api/download            -> all matched photos
 *   /api/download?select=0,4 -> just those (positions outside the match are ignored)
 *   /api/download?t=TOKEN    -> a link made by /api/download-link (no cookies needed)
 * One photo comes back as the file itself, several as a ZIP.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  let keys: string[];
  if (params.has("t")) {
    const linked = resolveDownloadLink(params.get("t"));
    if (!linked) return json({ error: "This download link expired. Please go back and tap Download again." }, 410);
    keys = linked;
  } else {
    const denied = await requireGuest();
    if (denied) return denied;
    const { session } = await currentSession();
    if (!session) return json({ error: "Your session expired. Please take a new selfie." }, 401);
    keys = resolveSelection(session, params.get("select"));
  }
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
      // Download up to 4 originals from Drive at once, but add them in order.
      const AHEAD = 4;
      const fetchOne = (k: string) => {
        const p = readOriginal(k);
        p.catch(() => {}); // a failure is handled where it's awaited
        return p;
      };
      const pending = keys.slice(0, AHEAD).map(fetchOne);
      for (let i = 0; i < keys.length; i++) {
        if (i + AHEAD < keys.length) pending.push(fetchOne(keys[i + AHEAD]));
        const { photo, bytes } = await pending[i];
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
