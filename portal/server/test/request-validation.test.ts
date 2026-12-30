/**
 * Requests the API rejects up front. JSON bodies are validated with the shared
 * zod schemas (the same ones the OpenAPI document is generated from) and answer
 * in the API's own error shape; a malformed id is a 404 instead of a failed
 * uuid cast (500). DB-free: every request below is rejected before its handler
 * touches the database.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { app } from '../src/api/index';
import { pool } from '../src/db/client';

afterAll(async () => {
  await pool.end().catch(() => {});
});

const MAIL_ID = '00000000-0000-4000-8000-000000000000';

describe('JSON body validation', () => {
  const send = (method: string, path: string, body: string) =>
    app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body });

  it.each([
    ['PUT', `/api/mails/${MAIL_ID}/favorite`, { favorite: 'yes' }],
    ['PUT', `/api/mails/${MAIL_ID}/spam`, { spam: 'yes' }],
    ['PUT', '/api/settings', { showRemoteImages: 1 }],
    ['POST', '/api/block-rules', { ruleType: 'regex', value: 'a@b.com' }],
    ['POST', '/api/block-rules', { ruleType: 'address' }],
    ['POST', '/api/block-rules', { ruleType: 'address', action: 'drop', value: 'a@b.com' }],
    ['POST', '/api/block-rules', { ruleType: 'recipient', action: 'allow', value: 'a@b.com' }],
  ])('%s %s rejects a wrongly typed body with invalid_body', async (method, path, body) => {
    const res = await send(method, path, JSON.stringify(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_body' });
  });

  it('rejects a body that is not JSON with invalid_json', async () => {
    const res = await send('PUT', '/api/settings', '{not json');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_json' });
  });

  it.each([
    ['PUT', `/api/mails/${MAIL_ID}/favorite`, { favorite: 'not-a-bool' }],
    ['PUT', `/api/mails/${MAIL_ID}/spam`, { spam: 'not-a-bool' }],
    ['PUT', '/api/settings', { showRemoteImages: 'not-a-bool' }],
    ['POST', '/api/block-rules', { ruleType: 'address', action: 'invalid', value: 'a@example.com' }],
  ])('%s %s rejects an oversized JSON body with 413 before parsing', async (method, path, base) => {
    const pad2MiB = 'a'.repeat(2 * 1024 * 1024);
    const res = await send(method, path, JSON.stringify({ ...base, pad: pad2MiB }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
  });

  it('POST /api/block-rules rejects a value over 320 characters with 400', async () => {
    const body = { ruleType: 'address', value: `${'a'.repeat(321)}@example.com` };
    const res = await send('POST', '/api/block-rules', JSON.stringify(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid_body' });
  });
});

describe('malformed ids', () => {
  it.each([
    ['GET', '/api/mails/not-a-uuid'],
    ['GET', '/api/mails/not-a-uuid/raw'],
    ['PUT', '/api/mails/not-a-uuid/favorite'],
    ['PUT', '/api/mails/not-a-uuid/spam'],
    ['DELETE', '/api/mails/not-a-uuid'],
    ['GET', '/api/attachments/not-a-uuid'],
    ['DELETE', '/api/block-rules/not-a-uuid'],
  ])('%s %s answers 404 not_found before querying the database', async (method, path) => {
    const res = await app.request(path, { method, headers: { 'Sec-Fetch-Site': 'same-origin' } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});

describe('rate-limit middleware ordering and responses', () => {
  it('enforces UUID validation before rate limiting and rate limiting before JSON parsing', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      const headers = {
        'Content-Type': 'application/json',
        'X-Forwarded-For': 'rate-limit-order-test',
      };
      // Exhaust the shared mutation bucket (capacity 30) without touching the DB.
      for (let i = 0; i < 30; i++) {
        const res = await app.request(`/api/mails/${MAIL_ID}/favorite`, {
          method: 'PUT',
          headers,
          body: '{not json',
        });
        expect(res.status).toBe(400);
      }

      // Rate limit now triggers before JSON parsing on valid UUIDs.
      const limited = await app.request(`/api/mails/${MAIL_ID}/spam`, {
        method: 'PUT',
        headers,
        body: '{not json',
      });
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({ error: 'rate_limited' });

      // Malformed UUID still returns 404 before rate limiting runs.
      const badId = await app.request('/api/mails/not-a-uuid/favorite', {
        method: 'PUT',
        headers,
        body: '{not json',
      });
      expect(badId.status).toBe(404);
      expect(await badId.json()).toEqual({ error: 'not_found' });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('returns the ingest payload with status 429 when POST /api/ingest/run is rate-limited', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      const headers = {
        'Sec-Fetch-Site': 'same-origin',
        'X-Forwarded-For': 'ingest-rate-limit-test',
      };
      for (let i = 0; i < 3; i++) {
        const res = await app.request('/api/ingest/run', { method: 'POST', headers });
        expect(res.status).toBe(200);
      }
      const limited = await app.request('/api/ingest/run', { method: 'POST', headers });
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({
        started: false,
        alreadyRunning: expect.any(Boolean),
      });
    } finally {
      vi.restoreAllMocks();
    }
  });
});
