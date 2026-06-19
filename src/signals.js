import { setTimeout as wait } from 'node:timers/promises';
import { insertSignal, getByIdemKey, listSignals, isUniqueConstraintError } from './db.js';
import { checkAndConsume } from './rateLimit.js';

const RETRY_ATTEMPTS = Number(process.env.DB_RETRY_ATTEMPTS || 5);
const RETRY_BASE_MS = Number(process.env.DB_RETRY_BASE_MS || 10);
const RETRY_MAX_MS = Number(process.env.DB_RETRY_MAX_MS || 250);

function nowMs() {
  return Date.now();
}

function isRetryableDbError(err) {
  return (
    err?.code === 'SQLITE_BUSY' ||
    err?.code === 'SQLITE_LOCKED' ||
    err?.code === 'SQLITE_IOERR' ||
    err?.message === 'simulated_db_failure'
  );
}

async function withDbRetry(operation) {
  let lastErr;

  for (let attempt = 0; attempt < RETRY_ATTEMPTS; attempt += 1) {
    try {
      return operation();
    } catch (err) {
      if (isUniqueConstraintError(err) || !isRetryableDbError(err) || attempt === RETRY_ATTEMPTS - 1) {
        throw err;
      }

      lastErr = err;
      const cap = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
      await wait(Math.floor(Math.random() * cap));
    }
  }

  throw lastErr;
}

async function getExistingByIdempotencyKey(idem) {
  if (!idem) return null;
  return withDbRetry(() => getByIdemKey(idem));
}

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  try {
    const existing = await getExistingByIdempotencyKey(idem);
    if (existing) return existing;
  } catch (e) {
    req.log.error({ err: e, ctx: 'getByIdemKey' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }

  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());
  if (!ok) return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });

  try {
    const t = nowMs();
    const info = await withDbRetry(() => insertSignal(userId, type, payload, idem, t));
    return { id: info.lastInsertRowid, userId, type, payload: String(payload), idempotencyKey: idem, createdAt: t };
  } catch (e) {
    if (idem && isUniqueConstraintError(e)) {
      try {
        const existing = await getExistingByIdempotencyKey(idem);
        if (existing) return existing;
      } catch (lookupErr) {
        req.log.error({ err: lookupErr, ctx: 'getByIdemKey_after_conflict' });
      }
    }

    req.log.error({ err: e, ctx: 'insertSignal' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};
  if (!userId) return reply.code(400).send({ error: 'missing_userId' });
  const lim = Math.min(Number(limit) || 20, 100);
  try {
    const rows = await withDbRetry(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
