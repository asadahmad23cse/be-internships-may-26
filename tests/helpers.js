import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

export async function startServer(t, env = {}) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'signals-test-'));
  const port = env.PORT || String(await getFreePort());
  const proc = spawn(process.execPath, ['src/server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      API_KEY: 'k',
      DATABASE_URL: path.join(tmpDir, 'signals.db'),
      PORT: port,
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let output = '';
  proc.stdout.on('data', (chunk) => {
    output += chunk;
  });
  proc.stderr.on('data', (chunk) => {
    output += chunk;
  });

  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill();
      await Promise.race([once(proc, 'exit'), wait(1000)]);
    }
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  await waitForHealth(`http://127.0.0.1:${port}`, proc, () => output);
  return { base: `http://127.0.0.1:${port}` };
}

export async function postJson(url, { headers = {}, body }) {
  const { statusCode, json } = await requestJson(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body
  });
  return { statusCode, body: json };
}

export async function getJson(url, { headers = {} } = {}) {
  const { statusCode, json } = await requestJson(url, {
    method: 'GET',
    headers
  });
  return { statusCode, body: json };
}

async function requestJson(url, { method, headers, body }) {
  return new Promise((resolve, reject) => {
    const data = typeof body === 'undefined' ? null : JSON.stringify(body);
    const req = http.request(url, { method, headers }, (res) => {
      let chunks = '';
      res.on('data', (chunk) => {
        chunks += chunk;
      });
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          json: chunks ? JSON.parse(chunks) : {}
        });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitForHealth(base, proc, getOutput) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    assert.equal(proc.exitCode, null, `server exited early:\n${getOutput()}`);
    try {
      const res = await getJson(`${base}/healthz`);
      if (res.statusCode === 200 && res.body.ok) return;
    } catch {
      await wait(50);
    }
  }
  throw new Error(`server did not become healthy:\n${getOutput()}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
    server.on('error', reject);
  });
}
