import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config";

/**
 * Short-lived download links that work without cookies.
 *
 * When guests use the Netlify link, every request is forwarded to this
 * computer, and Netlify cuts forwarded requests off after ~26 seconds. A big
 * ZIP takes longer than that, so downloads skip Netlify and go straight to the
 * Cloudflare tunnel address. That address is a different site, so the guest's
 * cookies don't go with it; instead the link carries a random token that maps
 * to exactly the photos this guest picked from their own matches.
 */
interface DownloadLink {
  keys: string[];
  expiresAt: number;
}

const TTL_MS = 15 * 60_000;
const g = globalThis as unknown as { __downloadLinks?: Map<string, DownloadLink> };
const links = (g.__downloadLinks ??= new Map());

export function createDownloadLink(keys: string[]): string {
  const now = Date.now();
  for (const [t, l] of links) if (l.expiresAt <= now) links.delete(t);
  const token = crypto.randomBytes(32).toString("base64url");
  links.set(token, { keys, expiresAt: now + TTL_MS });
  return token;
}

export function resolveDownloadLink(token: string | null): string[] | null {
  if (!token) return null;
  const l = links.get(token);
  if (!l) return null;
  if (l.expiresAt <= Date.now()) {
    links.delete(token);
    return null;
  }
  return l.keys;
}

/** The tunnel address written by `npm run share`, or null when not sharing. */
export function directBaseUrl(): string | null {
  try {
    const url = fs.readFileSync(path.join(config.dataDir, "public-url.txt"), "utf8").trim();
    return /^https:\/\/[a-z0-9.-]+$/i.test(url) ? url : null;
  } catch {
    return null;
  }
}
