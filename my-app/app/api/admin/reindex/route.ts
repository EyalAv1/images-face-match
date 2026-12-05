import { syncIndex, getIndexStatus } from "@/lib/face-index";
import { isAdmin, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Re-scan the photo folder. `?full=1` re-analyzes every photo. Needs ADMIN_TOKEN. */
export async function POST(req: Request) {
  if (!isAdmin(req)) return json({ error: "Not found" }, 404);
  const full = new URL(req.url).searchParams.get("full") === "1";
  void syncIndex({ full });
  return json({ started: true, status: getIndexStatus() }, 202);
}
