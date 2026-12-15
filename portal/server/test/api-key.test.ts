/**
 * Optional API-key gate (feature C). Exercised DB-free via Hono `app.request()`,
 * toggling `config.apiKeys` between cases (the middleware reads it at request
 * time). The probe is `POST /api/ingest/run` — it returns synchronously and its
 * request path touches no DB/R2 — and we assert `status !== 401` for allowed
 * cases (the exact success code varies with the ingest debounce/limiter, which
 * is irrelevant here). The point under test is the gate, not the handler.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { app, clientApp } from '../src/api/index';
import { config } from '../src/config';
import { pool } from '../src/db/client';

const original = [...config.apiKeys];
const originalClientKeys = [...config.clientApiKeys];
const KEY = 'a1b2c3-secret-key';

// A non-Bearer Authorization header ("user:pass" base64) used to prove it never
// short-circuits the X-API-Key path.
const BASIC = 'Basic dXNlcjpwYXNz';

function probe(headers?: Record<string, string>) {
  return app.request('/api/ingest/run', { method: 'POST', headers });
}

afterEach(() => {
  config.apiKeys = [...original];
  config.clientApiKeys = [...originalClientKeys];
});

afterAll(async () => {
  // A backgrounded ingest pass (fired by the allowed probes) may have opened a
  // pool client; close it so the test run exits cleanly.
  await pool.end().catch(() => {});
});

describe('API-key gate — disabled (no keys configured)', () => {
  it('passes /api/* through untouched', async () => {
    config.apiKeys = [];
    expect((await probe()).status).not.toBe(401);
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

describe('client API gate (/v1, CLIENT_API_KEYS)', () => {
  const CLIENT_KEY = 'client-secret-key';
  const v1 = (headers?: Record<string, string>) =>
    app.request('/v1/ingest/run', { method: 'POST', headers });

  it('hides /v1 (404) while no client key is configured, even with a key presented', async () => {
    config.clientApiKeys = [];
    expect((await v1({ 'X-API-Key': CLIENT_KEY })).status).toBe(404);
  });

  it('401s without a key or with a wrong one', async () => {
    config.clientApiKeys = [CLIENT_KEY];
    expect((await v1()).status).toBe(401);
    expect((await v1({ 'X-API-Key': 'wrong' })).status).toBe(401);
  });

  it('accepts a client key via X-API-Key or Authorization: Bearer', async () => {
    config.clientApiKeys = [CLIENT_KEY];
    for (const headers of [{ 'X-API-Key': CLIENT_KEY }, { Authorization: `Bearer ${CLIENT_KEY}` }]) {
      const status = (await v1(headers)).status;
      expect(status).not.toBe(401);
      expect(status).not.toBe(404);
    }
  });

  it('is independent of API_KEYS in both directions', async () => {
    config.clientApiKeys = [CLIENT_KEY];
    config.apiKeys = [KEY];
    // An API_KEYS key does not open /v1, and a client key does not open /api.
    expect((await v1({ 'X-API-Key': KEY })).status).toBe(401);
    expect((await probe({ 'X-API-Key': CLIENT_KEY })).status).toBe(401);
    // With API_KEYS off, /api stays open no matter what CLIENT_API_KEYS holds.
    config.apiKeys = [];
    expect((await probe()).status).not.toBe(401);
  });
});

describe('client listener (CLIENT_PORT, behind the public Ingress)', () => {
  const CLIENT_KEY = 'client-secret-key';
  const withKey = { headers: { 'X-API-Key': CLIENT_KEY } };

  it('serves the keyed /v1 routes', async () => {
    config.clientApiKeys = [CLIENT_KEY];
    expect((await clientApp.request('/v1/openapi.json', withKey)).status).toBe(200);
    expect((await clientApp.request('/v1/openapi.json')).status).toBe(401);
  });

  it('serves nothing outside /v1, including dot-segment paths that resolve there', async () => {
    config.clientApiKeys = [CLIENT_KEY];
    for (const path of [
      '/api/openapi.json',
      '/healthz',
      '/',
      '/v1/../api/openapi.json',
      '/v1/%2e%2e/api/openapi.json',
      // Keyed, but no such route: must not fall back to the SPA (when it is built).
      '/v1',
      '/v1/unknown',
      '/%761/unknown',
    ]) {
      const res = await clientApp.request(path, withKey);
      expect(res.status, path).toBe(404);
    }
  });
});
