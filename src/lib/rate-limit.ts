// Best-effort per-IP limiter. Public demo has no auth wall, so this protects the API key budget.
// In-memory = per function instance; good enough for a demo. Production: Redis/Upstash or gateway limits.
const hits = new Map<string, number[]>();

export function rateLimit(ip: string, limit = 20, windowMs = 60_000): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  hits.set(ip, recent);
  return true;
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
}
