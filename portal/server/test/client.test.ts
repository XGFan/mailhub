import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createClientApp } from '../src/api/client';
import { Detail, Download, Favorite, MailPage } from '../src/api/client-schema';
import { ErrorSchema, parseClientKeys } from '../src/api/joy-api';

const { limit, returning, where } = vi.hoisted(() => ({
  limit: vi.fn(), returning: vi.fn(), where: vi.fn(),
}));
vi.mock('../src/db/client', () => ({
  db: {
    select: () => ({ from: () => ({ where }) }),
    update: () => ({ set: () => ({ where: () => ({ returning }) }) }),
  },
}));

const id = '00000000-0000-4000-8000-000000000001';
const mail = {
  id, date: null, receivedAt: new Date('2026-01-01T00:00:00Z'), fromAddr: 'a@example.org',
  toAddr: 'b@example.org', isSpam: false, hasAttachments: true, isFavorite: false,
  textBody: 'Example', replyToAddr: 'c@example.org',
};
const headers = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };
const keys = parseClientKeys('script:test-token');
const client = createClientApp(keys);
const disabled = createClientApp(new Map());
const url = '/v1/mails/' + id;
const favorite = url + '/favorite';
const raw = url + '/raw';
const attachment = '/v1/attachments/' + id;
const endpoints = [
  ['GET', '/v1/mails'], ['GET', url], ['GET', raw], ['GET', attachment], ['PUT', favorite],
];

async function error(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  const data = await res.json();
  expect(ErrorSchema.safeParse(data).success).toBe(true);
  expect(data).toEqual({ error: code, message: expect.any(String) });
}

describe.each(endpoints)('%s %s', (method, path) => {
  it('checks authentication before processing the request', async () => {
    await error(await disabled.request(path, { method, headers }), 404, 'not_found');
    await error(await client.request(path, { method }), 401, 'unauthorized');
  });

  it('reports parameter errors', async () => {
    const invalid = path.includes(id) ? path.replace(id, 'bad') : path + '?limit=101';
    await error(await client.request(invalid, { method, headers }), 422, 'invalid_request');
  });
});

it('lists and searches by recipient, continuing from the last returned row', async () => {
  where.mockReturnValue({ orderBy: () => ({ limit }) });
  const second = { ...mail, id: '00000000-0000-4000-8000-000000000000' };
  limit.mockResolvedValueOnce([mail, second]).mockResolvedValueOnce([second]);
  const search = '/v1/mails?field=to&q=b%40example.org&limit=1';
  const res = await client.request(search, { headers });
  expect(res.status).toBe(200);
  const page = await res.json();
  expect(MailPage.safeParse(page).success).toBe(true);
  expect(page).toMatchObject({ items: [{ id, sent_at: null, received_at: mail.receivedAt.toISOString() }],
    has_more: true, next_cursor: expect.any(String) });
  expect(limit).toHaveBeenCalledWith(2);
  const next = await client.request(search + '&cursor=' + page.next_cursor, { headers });
  expect(await next.json()).toMatchObject({ items: [{ id: second.id }], has_more: false, next_cursor: null });
  for (const query of ['cursor=!', 'cursor=e30', 'page=1', 'field=bad', 'limit=0']) {
    await error(await client.request('/v1/mails?' + query, { headers }), 422, 'invalid_request');
  }
});

it('reads detail including attachment metadata', async () => {
  where.mockReturnValueOnce({ limit }).mockResolvedValueOnce([{ id, isInline: false, sizeBytes: 10 }]);
  limit.mockResolvedValueOnce([mail]);
  const res = await client.request(url, { headers });
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(Detail.safeParse(body).success).toBe(true);
  expect(body).toMatchObject({ text_body: mail.textBody, attachments: [{ size_bytes: 10 }] });
});

it.each([raw, attachment])('streams a file at %s and formats missing file errors', async path => {
  where.mockReturnValue({ limit });
  const file = fileURLToPath(import.meta.url);
  limit.mockResolvedValueOnce([{ rawPath: file, storagePath: file }])
    .mockResolvedValueOnce([{ rawPath: file + '.missing', storagePath: file + '.missing' }]);
  const res = await client.request(path, { headers });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/octet-stream');
  expect(res.headers.get('content-disposition')).toContain('attachment;');
  const blob = await res.blob();
  expect(Download.safeParse(new File([blob], 'download', { type: blob.type })).success).toBe(true);
  expect(Buffer.from(await blob.arrayBuffer())).toEqual(await readFile(file));
  await error(await client.request(path, { headers }), 404, 'not_found');
});

it.each([true, false])('sets favorite to %s', async state => {
  returning.mockResolvedValueOnce([{ id, isFavorite: state }]);
  const res = await client.request(favorite, {
    headers, method: 'PUT', body: JSON.stringify({ favorite: state }),
  });
  expect(res.status).toBe(200);
  const result = await res.json();
  expect(Favorite.safeParse(result).success).toBe(true);
  expect(result).toEqual({ id, is_favorite: state });
});

it('distinguishes malformed JSON from invalid fields', async () => {
  const put = (body: string) => client.request(favorite, { headers, method: 'PUT', body });
  await error(await put('{'), 400, 'invalid_request');
  await error(await put('{}'), 422, 'invalid_request');
});

it('rejects oversized JSON bodies with 413 payload_too_large before parsing', async () => {
  const pad2MiB = 'a'.repeat(2 * 1024 * 1024);
  const res = await client.request(favorite, {
    headers,
    method: 'PUT',
    body: JSON.stringify({ favorite: 'not-a-bool', pad: pad2MiB }),
  });
  await error(res, 413, 'payload_too_large');
  expect(res.status).toBe(413);
});

it.each([['GET', '/v1/mails?limit=0'], ['PUT', favorite]])('limits bursts on %s', async (method, path) => {
  vi.spyOn(Date, 'now').mockReturnValue(0);
  try {
    const isolated = createClientApp(keys);
    for (let i = 0; i < 30; i++) await isolated.request(path, { method, headers, body: method === 'PUT' ? '{}' : undefined });
    const res = await isolated.request(path, { method, headers });
    await error(res, 429, 'rate_limited');
    expect(res.headers.get('Retry-After')).toBe('1');
  } finally {
    vi.restoreAllMocks();
  }
});
