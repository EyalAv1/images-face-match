import { requireGuest } from "@/lib/auth";
import { createDownloadLink, directBaseUrl } from "@/lib/download-links";
import { currentSession, json } from "@/lib/http";
import { resolveSelection } from "@/lib/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Returns where to download this guest's photos from.
 *   POST { select?: "0,4" }  -> { url }
 * While `npm run share` is running, the URL points straight at the tunnel
 * (skipping Netlify's 26 s limit) with a short-lived token; otherwise it's the
 * normal /api/download URL.
 */
export async function POST(req: Request) {
  const denied = await requireGuest();
  if (denied) return denied;
  const { session } = await currentSession();
  if (!session) return json({ error: "Your session expired. Please take a new selfie." }, 401);

  let select: string | null = null;
  try {
    const body = await req.json();
    if (body?.select) select = String(body.select);
  } catch {
    // no body = all photos
  }
  const keys = resolveSelection(session, select);
  if (keys.length === 0) return json({ error: "No photos selected." }, 400);

  const direct = directBaseUrl();
  if (direct) {
    return json({ url: `${direct}/api/download?t=${createDownloadLink(keys)}` });
  }
  return json({ url: select ? `/api/download?select=${encodeURIComponent(select)}` : "/api/download" });
}
