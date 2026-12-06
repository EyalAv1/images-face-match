import crypto from "node:crypto";
import { cookies } from "next/headers";

export const AUTH_COOKIE = "fy_auth";

/** The guest password from APP_PASSWORD. Empty = no password screen. */
export function appPassword(): string {
  return process.env.APP_PASSWORD ?? "";
}

/**
 * Cookie value proving the password was entered. Derived from the password,
 * so it survives restarts and stops working if the password changes.
 */
function token(password: string): string {
  return crypto.createHmac("sha256", password).update("findyou-guest-v1").digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function checkPassword(attempt: string): boolean {
  const pw = appPassword();
  return !!pw && safeEqual(attempt.trim(), pw);
}

export async function isGuestAllowed(): Promise<boolean> {
  const pw = appPassword();
  if (!pw) return true;
  const value = (await cookies()).get(AUTH_COOKIE)?.value ?? "";
  return safeEqual(value, token(pw));
}

export async function grantGuest() {
  (await cookies()).set(AUTH_COOKIE, token(appPassword()), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
}

/** Use at the top of every guest API route. */
export async function requireGuest(): Promise<Response | null> {
  if (await isGuestAllowed()) return null;
  return new Response(JSON.stringify({ error: "Please enter the password.", locked: true }), {
    status: 401,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
