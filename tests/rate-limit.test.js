import test from 'node:test';
import assert from 'node:assert/strict';
import { getJson, postJson, startServer } from './helpers.js';

test('rate limit: allow 5 per minute, 6th is 429', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '5' });
  const statuses = [];

  for (let i = 0; i < 6; i += 1) {
    const res = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note', payload: String(i) }
    });
    statuses.push(res.statusCode);
  }

  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

test('rate limit is safe under concurrent bursts for one user', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '5' });

  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      postJson(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'burst-user', type: 'note', payload: String(i) }
      })
    )
  );

  const counts = results.reduce((acc, res) => {
    acc[res.statusCode] = (acc[res.statusCode] || 0) + 1;
    return acc;
  }, {});

  assert.equal(counts[200], 5);
  assert.equal(counts[429], 5);

  const listed = await getJson(`${base}/v1/signals?userId=burst-user&limit=20`, {
    headers: { 'x-api-key': 'k' }
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.items.length, 5);
});

test('rate limit is scoped per userId', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '1' });

  const first = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k' },
    body: { userId: 'u1', type: 'note', payload: 'a' }
  });
  const second = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k' },
    body: { userId: 'u2', type: 'note', payload: 'b' }
  });
  const limited = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k' },
    body: { userId: 'u1', type: 'note', payload: 'c' }
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(limited.statusCode, 429);
});
