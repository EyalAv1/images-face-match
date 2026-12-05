const g = globalThis as unknown as { __rate?: Map<string, number[]> };
const hits: Map<string, number[]> = (g.__rate ??= new Map());

/** Sliding-window limiter, in memory (fine for a single server). */
export function allow(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t: number) => t > now - windowMs);
  if (list.length >= limit) {
    hits.set(key, list);
    return false;
  }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 10_000) {
    for (const [k, v] of hits) if (!v.some((t: number) => t > now - windowMs)) hits.delete(k);
  }
  return true;
}

export function clientIp(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip"); // set by Cloudflare tunnels
  if (cf) return cf.trim();
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "unknown").trim();
}
