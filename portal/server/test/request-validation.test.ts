/**
 * Requests the API rejects up front. JSON bodies are validated with the shared
 * zod schemas (the same ones the OpenAPI document is generated from) and answer
 * in the API's own error shape; a malformed id is a 404 instead of a failed
 * uuid cast (500). DB-free: every request below is rejected before its handler
 * touches the database.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { app } from '../src/api/index';
import { config } from '../src/config';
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
    ['PUT', '/api/settings', { showRemoteImages: 1 }],
    ['POST', '/api/block-rules', { ruleType: 'regex', value: 'a@b.com' }],
    ['POST', '/api/block-rules', { ruleType: 'address' }],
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
});

describe('malformed ids', () => {
  it.each([
    ['GET', '/api/mails/not-a-uuid'],
    ['GET', '/api/mails/not-a-uuid/raw'],
    ['PUT', '/api/mails/not-a-uuid/favorite'],
    ['DELETE', '/api/mails/not-a-uuid'],
    ['GET', '/api/attachments/not-a-uuid'],
    ['DELETE', '/api/block-rules/not-a-uuid'],
  ])('%s %s answers 404 not_found before querying the database', async (method, path) => {
    const res = await app.request(path, { method });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('does the same under /v1', async () => {
    const original = [...config.clientApiKeys];
    config.clientApiKeys = ['client-key'];
    try {
      const res = await app.request('/v1/mails/not-a-uuid', { headers: { 'X-API-Key': 'client-key' } });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found' });
    } finally {
      config.clientApiKeys = original;
    }
  });
});
