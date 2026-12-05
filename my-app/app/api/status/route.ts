import { getIndexStatus } from "@/lib/face-index";
import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: only whether the gallery is ready. No counts, names or ids. */
export async function GET() {
  const s = getIndexStatus();
  return json({ ready: s.photos > 0, indexing: s.state === "running" });
}
