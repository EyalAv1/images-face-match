import { cookies } from "next/headers";
import { config } from "./config";
import { getSession, SESSION_COOKIE } from "./sessions";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

export async function currentSession() {
  const store = await cookies();
  const id = store.get(SESSION_COOKIE)?.value;
  return { id, session: getSession(id) };
}

export function isAdmin(req: Request): boolean {
  const token = config.adminToken;
  if (!token) return false;
  const header = req.headers.get("authorization") ?? "";
  return header === `Bearer ${token}`;
}

/** Strip anything that could break a Content-Disposition header. */
export function safeFileName(name: string): string {
  return name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "photo.jpg";
}
