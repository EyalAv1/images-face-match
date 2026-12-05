import { getIndexStatus } from "@/lib/face-index";
import { isAdmin, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isAdmin(req)) return json({ error: "Not found" }, 404);
  return json(getIndexStatus());
}
