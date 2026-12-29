/**
 * Requests the API rejects up front. JSON bodies are validated with the shared
 * zod schemas (the same ones the OpenAPI document is generated from) and answer
 * in the API's own error shape; a malformed id is a 404 instead of a failed
 * uuid cast (500). DB-free: every request below is rejected before its handler
 * touches the database.
 */
import { afterAll, describe, expect, it } from 'vitest';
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

  it.each([
    ['value > 320 chars (schema max)', { ruleType: 'address', value: `${'a'.repeat(321)}@example.com` }],
    ['local part > 64 chars', { ruleType: 'address', value: `${'a'.repeat(65)}@example.com` }],
    ['domain > 253 chars', { ruleType: 'domain', value: `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(58)}.com` }],
    ['DNS label > 63 chars', { ruleType: 'domain', value: `${'a'.repeat(64)}.example.com` }],
  ])('POST /api/block-rules rejects %s with 400', async (_label, body) => {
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
