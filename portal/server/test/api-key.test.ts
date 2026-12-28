/**
 * Optional API-key gate (feature C). Exercised DB-free via Hono `app.request()`,
 * toggling `config.apiKeys` between cases (the middleware reads it at request
 * time). The probe is `POST /api/ingest/run` — it returns synchronously and its
 * request path touches no DB/R2 — and we assert `status !== 401` for allowed
 * cases (the exact success code varies with the ingest debounce/limiter, which
 * is irrelevant here). The point under test is the gate, not the handler.
 */
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { app } from '../src/api/index';
import { createClientApp } from '../src/api/client';
import { parseClientKeys } from '../src/api/joy-api';
import { config } from '../src/config';
import { pool } from '../src/db/client';

const original = [...config.apiKeys];
const KEY = 'a1b2c3-secret-key';

// A non-Bearer Authorization header ("user:pass" base64) used to prove it never
// short-circuits the X-API-Key path.
const BASIC = 'Basic dXNlcjpwYXNz';

function probe(headers?: Record<string, string>) {
  return app.request('/api/ingest/run', { method: 'POST', headers });
}

afterEach(() => {
  config.apiKeys = [...original];
});

afterAll(async () => {
  // A backgrounded ingest pass (fired by the allowed probes) may have opened a
  // pool client; close it so the test run exits cleanly.
  await pool.end().catch(() => {});
});

describe('API-key gate — disabled (no keys configured)', () => {
  it('passes /api/* through untouched', async () => {
    config.apiKeys = [];
    expect([401, 403]).not.toContain((await probe({ 'Sec-Fetch-Site': 'same-origin' })).status);
  });

  it('rejects form-like writes submitted by other sites', async () => {
    config.apiKeys = [];
    for (const site of ['cross-site', 'same-site']) {
      const headers = { 'Sec-Fetch-Site': site, Origin: 'https://other.example' };
      expect((await probe(headers)).status).toBe(403);
      expect((await probe({ ...headers, 'Content-Type': 'text/plain' })).status).toBe(403);
    }
  });
});

describe('API-key gate — enabled', () => {
  it('401s when no key is presented', async () => {
    config.apiKeys = [KEY];
    const res = await probe();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: 'unauthorized',
      message: 'invalid or missing API key',
    });
  });

  it('401s on a wrong key', async () => {
    config.apiKeys = [KEY];
    expect((await probe({ 'X-API-Key': 'wrong' })).status).toBe(401);
  });

  it('401s on an empty or whitespace-only key', async () => {
    config.apiKeys = [KEY];
    expect((await probe({ 'X-API-Key': '' })).status).toBe(401);
    expect((await probe({ 'X-API-Key': '   ' })).status).toBe(401);
  });

  it('accepts a valid key via X-API-Key', async () => {
    config.apiKeys = [KEY];
    expect((await probe({ 'X-API-Key': KEY })).status).not.toBe(401);
  });

  it('accepts a valid key via Authorization: Bearer (scheme case-insensitive)', async () => {
    config.apiKeys = [KEY];
    expect((await probe({ Authorization: `Bearer ${KEY}` })).status).not.toBe(401);
    expect((await probe({ Authorization: `bearer ${KEY}` })).status).not.toBe(401);
  });

  it('does not let a non-Bearer Authorization short-circuit a valid X-API-Key', async () => {
    config.apiKeys = [KEY];
    expect((await probe({ Authorization: BASIC, 'X-API-Key': KEY })).status).not.toBe(401);
  });

  it('401s on a non-Bearer Authorization with no X-API-Key', async () => {
    config.apiKeys = [KEY];
    expect((await probe({ Authorization: BASIC })).status).toBe(401);
  });

  it('accepts any one of several configured keys', async () => {
    config.apiKeys = ['other-key', KEY];
    expect((await probe({ 'X-API-Key': KEY })).status).not.toBe(401);
  });

  it('leaves /healthz open even with keys configured', async () => {
    config.apiKeys = [KEY];
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe('client listener', () => {
  const client = createClientApp(parseClientKeys('script:test-token'));
  const headers = { Authorization: 'Bearer test-token' };

  it.each(['unnamed', 'name:', ':token', 'name:a,name:b', 'name:a,'])(
    'rejects malformed client configuration %s', raw => {
      expect(() => parseClientKeys(raw)).toThrow(/CLIENT_API_KEYS/);
    },
  );

  // Startup parses CLIENT_API_KEYS at import, so a sample that drifts from the
  // parser takes the whole portal down for anyone who copies it.
  it.each(['../../../.env.example', '../../../deploy/k8s/secret.example.yaml'])(
    'accepts the CLIENT_API_KEYS sample in %s', path => {
      const text = readFileSync(new URL(path, import.meta.url), 'utf8');
      const sample = /^\s*#\s*CLIENT_API_KEYS\s*[=:]\s*"?([^"\n]*)"?\s*$/m.exec(text)?.[1];
      expect(sample).toBeTruthy();
      expect(parseClientKeys(sample!).size).toBeGreaterThan(0);
    },
  );

  it('requires a client Bearer key independent of API_KEYS', async () => {
    config.apiKeys = [KEY];
    for (const auth of [{ Authorization: 'Bearer wrong' }, { Authorization: 'Bearer ' + KEY },
      { 'X-API-Key': 'test-token' }]) {
      const res = await client.request('/v1/mails', { headers: auth });
      expect(res.status).toBe(401);
      expect(res.headers.get('WWW-Authenticate')).toBe('Bearer');
    }
    expect((await probe(headers)).status).toBe(401);
    expect((await app.request('/v1/mails', { headers })).status).toBe(404);
  });

  it('isolates the allowlist even after path normalization', async () => {
    for (const [method, path] of [
      ['GET', '/api/openapi.json'], ['GET', '/healthz'], ['GET', '/readyz'], ['GET', '/'],
      ['GET', '/v1/../api/openapi.json'], ['GET', '/v1/%2e%2e/api/openapi.json'],
      ['GET', '/v1'], ['GET', '/v1/unknown'], ['GET', '/%761/unknown'],
      ['GET', '/v1/settings'], ['PUT', '/v1/settings'], ['GET', '/v1/block-rules'],
      ['POST', '/v1/ingest/run'], ['POST', '/v1/signal'], ['POST', '/openapi.json'],
      ['DELETE', '/v1/mails/00000000-0000-4000-8000-000000000000'],
    ]) {
      const res = await client.request(path, { method, headers });
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found', message: 'Not found' });
    }
  });
});
