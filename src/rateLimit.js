const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;
const buckets = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
  let entry = buckets.get(userId);

  if (!entry || entry.windowStart !== windowStart) {
    entry = { windowStart, count: 0 };
  }

  entry.count += 1;
  buckets.set(userId, entry);

  const ok = entry.count <= RATE;
  const resetMs = windowStart + WINDOW_MS;
  const remaining = Math.max(RATE - entry.count, 0);
  return { ok, remaining, resetMs };
}

export function resetRateLimitForTests() {
  buckets.clear();
}
