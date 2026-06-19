import test from 'node:test';
import assert from 'node:assert/strict';
import { getJson, postJson, startServer } from './helpers.js';

test('idempotency returns same resource for same key', async (t) => {
  const { base } = await startServer(t);
  const idem = 'same-key';

  const a = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
    body: { userId: 'u1', type: 'note', payload: 'x' }
  });
  const b = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
    body: { userId: 'u1', type: 'note', payload: 'x' }
  });

  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  assert.equal(a.body.id, b.body.id);
  assert.equal(a.body.idempotencyKey, b.body.idempotencyKey);

  const listed = await getJson(`${base}/v1/signals?userId=u1&limit=20`, {
    headers: { 'x-api-key': 'k' }
  });
  assert.equal(listed.body.items.length, 1);
});

test('idempotency is safe for concurrent duplicate requests', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '100' });
  const idem = 'concurrent-key';

  const results = await Promise.all(
    Array.from({ length: 25 }, () =>
      postJson(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
        body: { userId: 'u1', type: 'note', payload: 'x' }
      })
    )
  );

  assert.ok(results.every((res) => res.statusCode === 200));
  assert.equal(new Set(results.map((res) => res.body.id)).size, 1);
  assert.equal(new Set(results.map((res) => res.body.idempotencyKey)).size, 1);

  const listed = await getJson(`${base}/v1/signals?userId=u1&limit=100`, {
    headers: { 'x-api-key': 'k' }
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.items.length, 1);
});

test('transient DB failures are retried with backoff', async (t) => {
  const { base } = await startServer(t, {
    DB_FAIL_SEQUENCE: '1,1,0',
    DB_RETRY_BASE_MS: '1',
    DB_RETRY_MAX_MS: '5'
  });

  const res = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k' },
    body: { userId: 'retry-user', type: 'note', payload: 'event' }
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.userId, 'retry-user');
  assert.equal(res.body.payload, 'event');
});

test('persistent DB failures return 503 after retry attempts', async (t) => {
  const { base } = await startServer(t, {
    DB_FAIL_RATE: '1',
    DB_RETRY_ATTEMPTS: '2',
    DB_RETRY_BASE_MS: '1',
    DB_RETRY_MAX_MS: '5'
  });

  const res = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k' },
    body: { userId: 'retry-user', type: 'note', payload: 'event' }
  });

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'db_unavailable');
});
