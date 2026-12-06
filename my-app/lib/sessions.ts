import crypto from "node:crypto";
import { config } from "./config";

export const SESSION_COOKIE = "fy_session";

export interface MatchSession {
  /** Photo keys this guest is allowed to see, in display order. */
  photos: string[];
  /**
   * Public, per-match id put in every image URL. Photo URLs are positions
   * ("photo 0, 1, 2..."), so without it the browser would show cached photos
   * from an earlier selfie on the same device.
   */
  view: string;
  expiresAt: number;
}

const g = globalThis as unknown as { __sessions?: Map<string, MatchSession> };
const sessions = (g.__sessions ??= new Map());

function sweep() {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expiresAt <= now) sessions.delete(id);
}

/** A selfie match result. The browser only ever sees the random id and photo positions. */
export function createSession(photos: string[]): { id: string; session: MatchSession } {
  sweep();
  const id = crypto.randomBytes(32).toString("base64url");
  const session = {
    photos,
    view: crypto.randomBytes(12).toString("base64url"),
    expiresAt: Date.now() + config.sessionTtlMinutes * 60_000,
  };
  sessions.set(id, session);
  return { id, session };
}

export function getSession(id: string | undefined): MatchSession | null {
  if (!id) return null;
  const s = sessions.get(id);
  if (!s) return null;
  if (s.expiresAt <= Date.now()) {
    sessions.delete(id);
    return null;
  }
  return s;
}

export function deleteSession(id: string | undefined) {
  if (id) sessions.delete(id);
}

/**
 * Resolve photo positions from the browser (e.g. "0,3,7") to keys, keeping
 * only positions inside this session. Nothing outside the match can leak.
 */
export function resolveSelection(session: MatchSession, selection: string | null): string[] {
  if (!selection) return session.photos;
  const picked = new Set<number>();
  for (const part of selection.split(",")) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n >= 0 && n < session.photos.length) picked.add(n);
  }
  return [...picked].sort((a, b) => a - b).map((n) => session.photos[n]);
}
