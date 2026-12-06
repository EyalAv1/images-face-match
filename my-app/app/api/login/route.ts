import { appPassword, checkPassword, grantGuest, isGuestAllowed } from "@/lib/auth";
import { json } from "@/lib/http";
import { allow, clientIp } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Whether a password is needed and whether this browser already entered it. */
export async function GET() {
  return json({ required: !!appPassword(), ok: await isGuestAllowed() });
}

export async function POST(req: Request) {
  if (!allow(`login:${clientIp(req)}`, 10, 10 * 60_000)) {
    return json({ error: "Too many tries. Please wait a few minutes." }, 429);
  }
  let password = "";
  try {
    password = String((await req.json())?.password ?? "");
  } catch {
    // empty
  }
  if (!checkPassword(password)) return json({ error: "Wrong password. Please try again." }, 401);
  await grantGuest();
  return json({ ok: true });
}
