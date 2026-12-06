import { requireGuest } from "@/lib/auth";
import { currentSession, json } from "@/lib/http";
import { readSized } from "@/lib/photo-files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serves photo number n of *this guest's* matches. There is no way to name a
 * photo outside the match: the browser never learns storage ids.
 */
export async function GET(req: Request, ctx: { params: Promise<{ n: string }> }) {
  const denied = await requireGuest();
  if (denied) return denied;
  const { session } = await currentSession();
  if (!session) return json({ error: "Your session expired. Please take a new selfie." }, 401);

  const n = Number((await ctx.params).n);
  if (!Number.isInteger(n) || n < 0 || n >= session.photos.length) return json({ error: "Not found" }, 404);

  const params = new URL(req.url).searchParams;
  // The URL must name this match; a stale URL from an earlier selfie is refused.
  if (params.get("v") !== session.view) return json({ error: "Not found" }, 404);
  const size = params.get("size") === "preview" ? "preview" : "thumb";
  try {
    const bytes = await readSized(session.photos[n], size);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "private, max-age=1800",
        vary: "Cookie",
        "content-disposition": "inline",
      },
    });
  } catch (err) {
    console.error("[photos] failed", err);
    return json({ error: "Couldn't load this photo." }, 502);
  }
}
