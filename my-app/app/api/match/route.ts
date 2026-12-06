import { requireGuest } from "@/lib/auth";
import { cookies } from "next/headers";
import { config } from "@/lib/config";
import { decodeImage, getEngine } from "@/lib/face/engine";
import { yawScore } from "@/lib/face/geometry";
import { findMatches, getIndexStatus, getPhoto, loadIndex } from "@/lib/face-index";
import { json } from "@/lib/http";
import { allow, clientIp } from "@/lib/rate-limit";
import { createSession, deleteSession, SESSION_COOKIE } from "@/lib/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 8 * 1024 * 1024;
const ACCEPTED = ["image/jpeg", "image/webp", "image/png"];

/**
 * Receives the selfie the browser just captured from the camera, finds every
 * photo with that face, and starts a short-lived private session that grants
 * access to those photos only. The selfie itself is never stored.
 */
export async function POST(req: Request) {
  const denied = await requireGuest();
  if (denied) return denied;
  if (!allow(`match:${clientIp(req)}`, config.matchRateLimit, 10 * 60_000)) {
    return json({ error: "Too many tries. Please wait a few minutes and try again." }, 429);
  }
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!ACCEPTED.includes(type)) return json({ error: "Expected a camera capture." }, 415);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return json({ error: "Image too large." }, 413);

  const body = Buffer.from(await req.arrayBuffer());
  if (body.length === 0 || body.length > MAX_BYTES) return json({ error: "Image too large or empty." }, 413);

  if (!loadIndex()) {
    const status = getIndexStatus();
    return json(
      { error: status.state === "running" ? "Photos are still being prepared. Please try again in a few minutes." : "The photo gallery isn't ready yet." },
      503,
    );
  }

  let faces;
  try {
    const engine = await getEngine();
    const img = await decodeImage(body, 1280);
    faces = await engine.analyze(img, { scoreThreshold: 0.8 });
  } catch (err) {
    console.error("[match] failed to analyze selfie", err);
    return json({ error: "We couldn't read that picture. Please try again." }, 400);
  }

  if (faces.length === 0) {
    return json({ error: "We couldn't see a face. Make sure your face is well lit and fills the oval." }, 422);
  }
  // The person taking the selfie is the biggest face in the frame.
  const me = faces.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
  if (Math.min(me.w, me.h) < 90) {
    return json({ error: "Please move closer so your face fills the oval." }, 422);
  }
  if (yawScore(me.landmarks) > 0.3) {
    return json({ error: "Please look straight at the camera and try again." }, 422);
  }

  const keys = findMatches(me.embedding);
  const store = await cookies();
  deleteSession(store.get(SESSION_COOKIE)?.value);
  const { id, session } = createSession(keys);
  store.set(SESSION_COOKIE, id, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: config.sessionTtlMinutes * 60,
  });

  return json({
    count: keys.length,
    view: session.view,
    photos: keys.map((key, n) => {
      const p = getPhoto(key)!;
      return { n, width: p.width, height: p.height };
    }),
  });
}

/** "Start over": forget this guest's match. */
export async function DELETE() {
  const denied = await requireGuest();
  if (denied) return denied;
  const store = await cookies();
  deleteSession(store.get(SESSION_COOKIE)?.value);
  store.delete(SESSION_COOKIE);
  return json({ ok: true });
}
