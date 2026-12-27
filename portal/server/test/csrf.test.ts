/**
 * CSRF protection middleware tests — exercises Fetch Metadata (`Sec-Fetch-Site`),
 * `Origin` matching (including reverse-proxy headers), and JSON `Content-Type`
 * enforcement DB-free via Hono `app.request()`.
 */
import { Hono } from 'hono';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const runIngestPassMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('../src/ingestor', () => ({
  isIngestRunning: () => false,
  runIngestPass: runIngestPassMock,
}));

import { app, clientApp } from '../src/api/index';
import { csrfProtection } from '../src/api/middleware';
import { config } from '../src/config';
import { pool } from '../src/db/client';

const MAIL_ID = '00000000-0000-4000-8000-000000000000';
const RULE_ID = '00000000-0000-4000-8000-000000000001';
const originalApiKeys = [...config.apiKeys];
const originalSignalKey = config.signalKey;

afterEach(() => {
  config.apiKeys = [...originalApiKeys];
  config.signalKey = originalSignalKey;
  runIngestPassMock.mockClear();
});

afterAll(async () => {
  await pool.end().catch(() => {});
});

describe('CSRF middleware — Sec-Fetch-Site', () => {
  it('rejects cross-site POST /api/ingest/run with 403 and does not call runIngestPass', async () => {
    config.apiKeys = [];
    const res = await app.request('http://127.0.0.1:8787/api/ingest/run', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:8787',
        Origin: 'https://untrusted.invalid',
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(runIngestPassMock).not.toHaveBeenCalled();
  });

  it.each(['cross-site', 'same-site', '', 'invalid'])(
    'rejects Sec-Fetch-Site=%j with 403 on state-changing requests',
    async (secFetchSite) => {
      config.apiKeys = [];
      const res = await app.request('http://127.0.0.1:8787/api/block-rules', {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:8787',
          'Sec-Fetch-Site': secFetchSite,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ruleType: 'domain', action: 'block', value: 'evil.invalid' }),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden' });
    },
  );

  it.each([
    ['POST', '/api/ingest/run'],
    ['POST', '/api/block-rules'],
    ['PUT', '/api/settings'],
    ['PUT', `/api/mails/${MAIL_ID}/favorite`],
    ['PUT', `/api/mails/${MAIL_ID}/spam`],
    ['DELETE', `/api/mails/${MAIL_ID}`],
    ['DELETE', `/api/block-rules/${RULE_ID}`],
  ])('rejects cross-site %s %s with 403 before handler runs', async (method, path) => {
    config.apiKeys = [];
    const res = await app.request(`http://127.0.0.1:8787${path}`, {
      method,
      headers: {
        Host: '127.0.0.1:8787',
        'Sec-Fetch-Site': 'cross-site',
        'Content-Type': 'application/json',
      },
      body: method === 'POST' || method === 'PUT' ? '{}' : undefined,
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
  });

  it.each(['same-origin', 'none', 'SAME-ORIGIN'])(
    'allows Sec-Fetch-Site=%j on POST /api/ingest/run',
    async (secFetchSite) => {
      config.apiKeys = [];
      const res = await app.request('http://127.0.0.1:8787/api/ingest/run', {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:8787',
          'Sec-Fetch-Site': secFetchSite,
          'X-Forwarded-For': `sec-fetch-${secFetchSite}`,
        },
      });
      expect(res.status).toBe(200);
      expect(runIngestPassMock).toHaveBeenCalledTimes(1);
    },
  );
});

describe('CSRF middleware — Origin validation', () => {
  it.each([
    ['mismatched host', 'https://untrusted.invalid', { Host: '127.0.0.1:8787' }],
    ['mismatched port', 'http://127.0.0.1:9999', { Host: '127.0.0.1:8787' }],
    ['mismatched scheme (http vs https)', 'http://mail.test4x.com', { Host: 'mail.test4x.com', 'X-Forwarded-Proto': 'https' }],
    ['null origin', 'null', { Host: '127.0.0.1:8787' }],
    ['empty origin', '', { Host: '127.0.0.1:8787' }],
    ['origin with path', 'http://127.0.0.1:8787/evil', { Host: '127.0.0.1:8787' }],
    ['origin with trailing slash', 'http://127.0.0.1:8787/', { Host: '127.0.0.1:8787' }],
  ])('rejects %s with 403', async (_label, origin, extraHeaders) => {
    config.apiKeys = [];
    const res = await app.request('http://127.0.0.1:8787/api/ingest/run', {
      method: 'POST',
      headers: {
        ...extraHeaders,
        Origin: origin,
      },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect(runIngestPassMock).not.toHaveBeenCalled();
  });

  it('rejects mismatched Origin even when Sec-Fetch-Site is same-origin', async () => {
    config.apiKeys = [];
    const res = await app.request('http://127.0.0.1:8787/api/ingest/run', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:8787',
        Origin: 'https://untrusted.invalid',
        'Sec-Fetch-Site': 'same-origin',
      },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect(runIngestPassMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      'direct HTTP Host',
      { Host: '127.0.0.1:8787', Origin: 'http://127.0.0.1:8787', 'Sec-Fetch-Site': 'same-origin' },
    ],
    [
      'HTTPS behind TLS termination (X-Forwarded-Proto + Host)',
      {
        Host: 'mail.test4x.com',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://mail.test4x.com',
        'Sec-Fetch-Site': 'same-origin',
      },
    ],
    [
      'HTTPS behind reverse proxy (X-Forwarded-Proto + X-Forwarded-Host)',
      {
        Host: 'mailhub:8787',
        'X-Forwarded-Host': 'mail.test4x.com',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://mail.test4x.com',
        'Sec-Fetch-Site': 'same-origin',
      },
    ],
    [
      'default HTTPS port normalized (:443)',
      {
        Host: 'mail.test4x.com:443',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://mail.test4x.com',
        'Sec-Fetch-Site': 'same-origin',
      },
    ],
  ])('allows matching Origin for %s', async (label, headers) => {
    config.apiKeys = [];
    const res = await app.request('http://127.0.0.1:8787/api/ingest/run', {
      method: 'POST',
      headers: { ...headers, 'X-Forwarded-For': `origin-ok-${label}` },
    });
    expect(res.status).toBe(200);
    expect(runIngestPassMock).toHaveBeenCalledTimes(1);
  });
});

describe('CSRF middleware — JSON Content-Type enforcement', () => {
  it.each([
    ['POST', '/api/block-rules'],
    ['PUT', '/api/settings'],
    ['PUT', `/api/mails/${MAIL_ID}/favorite`],
    ['PUT', `/api/mails/${MAIL_ID}/spam`],
  ])('rejects text/plain on %s %s with 415 before parsing JSON', async (method, path) => {
    config.apiKeys = [];
    const res = await app.request(`http://127.0.0.1:8787${path}`, {
      method,
      headers: {
        Host: '127.0.0.1:8787',
        Origin: 'http://127.0.0.1:8787',
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': 'text/plain',
      },
      body: '{"ruleType":"domain","action":"block","value":"example-csrf-marker.invalid"}',
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
  });

  it('rejects missing Content-Type on POST /api/block-rules with 415', async () => {
    config.apiKeys = [];
    const res = await app.request('http://127.0.0.1:8787/api/block-rules', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:8787',
        Origin: 'http://127.0.0.1:8787',
      },
      body: '{"ruleType":"domain","action":"block","value":"example.invalid"}',
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
  });

  it('rejects application/x-www-form-urlencoded on PUT /api/settings with 415', async () => {
    config.apiKeys = [];
    const res = await app.request('http://127.0.0.1:8787/api/settings', {
      method: 'PUT',
      headers: {
        Host: '127.0.0.1:8787',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'showRemoteImages=true',
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
  });

  it('rejects cross-site text/plain POST /api/block-rules with 403 or 415', async () => {
    config.apiKeys = [];
    const res = await app.request('http://127.0.0.1:8787/api/block-rules', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:8787',
        Origin: 'https://untrusted.invalid',
        'Sec-Fetch-Site': 'cross-site',
        'Content-Type': 'text/plain',
      },
      body: '{"ruleType":"domain","action":"block","value":"example-csrf-marker.invalid"}',
    });
    expect([403, 415]).toContain(res.status);
  });

  it('accepts application/json with charset parameter and reaches route handler', async () => {
    config.apiKeys = [];
    const res = await app.request('http://127.0.0.1:8787/api/block-rules', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:8787',
        Origin: 'http://127.0.0.1:8787',
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': 'application/json; charset=utf-8',
      },
      // Intentionally invalid body so the handler returns 400 without touching Postgres.
      body: JSON.stringify({ ruleType: 'domain', action: 'block', value: 'not-a-domain' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_body', message: 'invalid rule value' });
  });

  it('allows same-origin POST /api/block-rules with application/json to succeed (201)', async () => {
    const stub = new Hono();
    stub.use('/api/*', csrfProtection);
    stub.post('/api/block-rules', async (c) => {
      const body = await c.req.json();
      return c.json({ id: RULE_ID, ...body }, 201);
    });

    const res = await stub.request('http://127.0.0.1:8787/api/block-rules', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:8787',
        Origin: 'http://127.0.0.1:8787',
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ruleType: 'domain', action: 'block', value: 'spam.example' }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      id: RULE_ID,
      ruleType: 'domain',
      action: 'block',
      value: 'spam.example',
    });
  });
});

describe('CSRF middleware — headerless CLI, /api/signal, and safe/non-API routes', () => {
  it('allows headerless CLI requests omitting Origin and Sec-Fetch-Site', async () => {
    config.apiKeys = [];
    const ingestRes = await app.request('http://127.0.0.1:8787/api/ingest/run', {
      method: 'POST',
      headers: { 'X-Forwarded-For': 'cli-client' },
    });
    expect(ingestRes.status).toBe(200);
    expect(runIngestPassMock).toHaveBeenCalledTimes(1);

    const ruleRes = await app.request('http://127.0.0.1:8787/api/block-rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ruleType: 'domain', action: 'block', value: 'not-a-domain' }),
    });
    // Passed CSRF + Content-Type checks and reached handler validation.
    expect(ruleRes.status).toBe(400);
  });

  it('exempts POST /api/signal regardless of Origin and Sec-Fetch-Site headers', async () => {
    config.signalKey = 'worker-signal-secret';
    const res = await app.request('http://127.0.0.1:8787/api/signal', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:8787',
        Origin: 'https://untrusted.invalid',
        'Sec-Fetch-Site': 'cross-site',
        'X-Signal-Key': 'worker-signal-secret',
      },
    });
    expect(res.status).toBe(200);
    expect(runIngestPassMock).toHaveBeenCalledTimes(1);
  });

  it('does not block GET /api/openapi.json, GET /healthz, or /v1/* with cross-site headers', async () => {
    config.apiKeys = [];
    const crossSiteHeaders = {
      Origin: 'https://untrusted.invalid',
      'Sec-Fetch-Site': 'cross-site',
    };

    const openapiRes = await app.request('/api/openapi.json', { headers: crossSiteHeaders });
    expect(openapiRes.status).toBe(200);
    expect(openapiRes.headers.get('access-control-allow-origin')).toBeNull();

    const healthRes = await app.request('/healthz', { headers: crossSiteHeaders });
    expect(healthRes.status).toBe(200);

    const v1Res = await clientApp.request('/openapi.json', { headers: crossSiteHeaders });
    expect(v1Res.status).toBe(200);
  });
});
