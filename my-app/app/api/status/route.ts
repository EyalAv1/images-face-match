import { requireGuest } from "@/lib/auth";
import { getIndexStatus } from "@/lib/face-index";
import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Public: whether the gallery is ready, plus scan progress so the page never
 * looks stuck. No photo names, ids or error details.
 */
export async function GET() {
  const denied = await requireGuest();
  if (denied) return denied;
  const s = getIndexStatus();
  const indexing = s.state === "running";
  let problem: "no-photos" | "error" | null = null;
  if (s.state === "error") problem = "error";
  else if (!indexing && s.finishedAt && s.photos === 0) problem = "no-photos";
  return json({
    ready: s.photos > 0,
    indexing,
    progress: indexing ? { done: s.processed, total: s.total } : null,
    problem,
  });
}
