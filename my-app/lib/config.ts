import path from "node:path";

function num(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  get dataDir() {
    return process.env.DATA_DIR || path.join(process.cwd(), "data");
  },
  /**
   * Cosine similarity needed to count a face as "you". Raise it if you see
   * wrong matches, lower it if people are missing photos.
   */
  /** Override for the per-model default in lib/face-index.ts (ArcFace 0.40, SFace 0.48). */
  get matchThresholdOverride(): number | null {
    const n = Number(process.env.MATCH_THRESHOLD);
    return process.env.MATCH_THRESHOLD && Number.isFinite(n) ? n : null;
  },
  get sessionTtlMinutes() {
    return num("SESSION_TTL_MINUTES", 30);
  },
  /** Max selfie match attempts per IP per 10 minutes. */
  get matchRateLimit() {
    return num("MATCH_RATE_LIMIT", 20);
  },
  get indexMaxSide() {
    return num("INDEX_MAX_SIDE", 1600);
  },
  get indexConcurrency() {
    return Math.max(1, num("INDEX_CONCURRENCY", 1));
  },
  get adminToken() {
    return process.env.ADMIN_TOKEN || "";
  },
};
