/**
 * Shared mail deletion helper (`deleteMailsWhere`) and its two callers
 * (`DELETE /api/mails/:id` and `purgeExpired`). Verifies path collection before
 * cascade deletion, empty-match short-circuiting, ENOENT suppression, and
 * caller-prefixed logging for non-ENOENT unlink errors.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/api/index';
import { DEFAULT_DELETE_BATCH_SIZE, deleteMailsWhere } from '../src/api/mail-store';
import { db, pool } from '../src/db/client';
import { attachments, mails } from '../src/db/schema';
import { purgeExpired } from '../src/purge';

const MAIL_ID_1 = '00000000-0000-4000-8000-000000000001';
const MAIL_ID_2 = '00000000-0000-4000-8000-000000000002';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(tmpdir(), 'mailhub-delete-test-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tmpDir, { recursive: true, force: true });
});

afterAll(async () => {
  await pool.end().catch(() => {});
});

const pgDialect = new PgDialect();

function mockDbDeletion(
  mailRows: Array<{ id: string; rawPath: string | null }>,
  attachmentRows: Array<{ mailId?: string; storagePath: string }> = [],
) {
  const events: string[] = [];
  const selectLimits: number[] = [];
  const attachmentInArraySizes: number[] = [];
  const deleteInArraySizes: number[] = [];

  const remainingMails = new Map(mailRows.map((m) => [m.id, m]));
  const attachmentsByMail = new Map<string, Array<{ storagePath: string }>>();
  let unscopedAttachments: Array<{ storagePath: string }> = [];
  for (const att of attachmentRows) {
    if (att.mailId !== undefined) {
      const list = attachmentsByMail.get(att.mailId);
      if (list) list.push({ storagePath: att.storagePath });
      else attachmentsByMail.set(att.mailId, [{ storagePath: att.storagePath }]);
    } else {
      unscopedAttachments.push({ storagePath: att.storagePath });
    }
  }

  const selectSpy = vi.spyOn(db, 'select').mockImplementation(
    () =>
      ({
        from: (table: unknown) => ({
          where: (condition: SQL) => {
            if (table === mails) {
              return {
                limit: async (limit: number) => {
                  events.push('select:mails');
                  selectLimits.push(limit);
                  const batch: Array<{ id: string; rawPath: string | null }> = [];
                  for (const row of remainingMails.values()) {
                    batch.push(row);
                    if (batch.length >= limit) break;
                  }
                  return batch;
                },
              };
            }
            if (table === attachments) {
              return (async () => {
                events.push('select:attachments');
                const { params } = pgDialect.sqlToQuery(condition);
                attachmentInArraySizes.push(params.length);
                const matched: Array<{ storagePath: string }> = [...unscopedAttachments];
                for (const id of params) {
                  const list = attachmentsByMail.get(String(id));
                  if (list) matched.push(...list);
                }
                return matched;
              })();
            }
            throw new Error('unexpected table in select');
          },
        }),
      }) as never,
  );

  const deleteSpy = vi.spyOn(db, 'delete').mockImplementation(
    (table: unknown) =>
      ({
        where: async (condition: SQL) => {
          if (table === mails) {
            events.push('delete:mails');
            const { params } = pgDialect.sqlToQuery(condition);
            deleteInArraySizes.push(params.length);
            for (const id of params) {
              const key = String(id);
              remainingMails.delete(key);
              attachmentsByMail.delete(key);
            }
            unscopedAttachments = [];
            return [];
          }
          throw new Error('unexpected table in delete');
        },
      }) as never,
  );

  return {
    events,
    selectLimits,
    attachmentInArraySizes,
    deleteInArraySizes,
    remainingMails,
    selectSpy,
    deleteSpy,
  };
}

describe('deleteMailsWhere', () => {
  it('returns zero counts without querying attachments or deleting on empty match', async () => {
    const { events } = mockDbDeletion([]);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await deleteMailsWhere(eq(mails.id, MAIL_ID_1), '[delete]');

    expect(result).toEqual({ deletedMails: 0, deletedFiles: 0 });
    expect(events).toEqual(['select:mails']);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('collects attachment paths before cascade delete and unlinks existing files', async () => {
    const rawPath = path.join(tmpDir, 'mail-1.eml');
    const attPath = path.join(tmpDir, 'att-1.bin');
    await writeFile(rawPath, 'raw-eml');
    await writeFile(attPath, 'attachment-data');

    const { events } = mockDbDeletion(
      [
        { id: MAIL_ID_1, rawPath },
        { id: MAIL_ID_2, rawPath: null },
      ],
      [{ storagePath: attPath }],
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await deleteMailsWhere(eq(mails.id, MAIL_ID_1), '[delete]');

    expect(events).toEqual(['select:mails', 'select:attachments', 'delete:mails']);
    expect(result).toEqual({ deletedMails: 2, deletedFiles: 2 });
    expect(existsSync(rawPath)).toBe(false);
    expect(existsSync(attPath)).toBe(false);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('ignores ENOENT errors for missing files without logging', async () => {
    const rawPath = path.join(tmpDir, 'mail-1.eml');
    const missingAttPath = path.join(tmpDir, 'does-not-exist.bin');
    await writeFile(rawPath, 'raw-eml');

    mockDbDeletion([{ id: MAIL_ID_1, rawPath }], [{ storagePath: missingAttPath }]);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await deleteMailsWhere(eq(mails.id, MAIL_ID_1), '[delete]');

    expect(result).toEqual({ deletedMails: 1, deletedFiles: 1 });
    expect(existsSync(rawPath)).toBe(false);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('logs non-ENOENT unlink errors with the caller prefix and continues unlinking', async () => {
    const rawPath = path.join(tmpDir, 'mail-1.eml');
    const dirPath = path.join(tmpDir, 'not-a-file');
    await writeFile(rawPath, 'raw-eml');
    await mkdir(dirPath);

    mockDbDeletion([{ id: MAIL_ID_1, rawPath }], [{ storagePath: dirPath }]);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await deleteMailsWhere(eq(mails.id, MAIL_ID_1), '[delete]');

    expect(result).toEqual({ deletedMails: 1, deletedFiles: 1 });
    expect(existsSync(rawPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][0]).toBe(`[delete] failed to unlink ${dirPath}`);
    expect((errorSpy.mock.calls[0][1] as NodeJS.ErrnoException).code).not.toBe('ENOENT');
  });

  it('chunks multi-batch purges and exits early on a partial final batch', async () => {
    const mailRows = await Promise.all(
      Array.from({ length: 5 }, async (_, i) => {
        const rawPath = path.join(tmpDir, `mail-${i}.eml`);
        await writeFile(rawPath, `raw-${i}`);
        return { id: `00000000-0000-4000-8000-00000000000${i + 1}`, rawPath };
      }),
    );
    const att0 = path.join(tmpDir, 'att-0.bin');
    const att4 = path.join(tmpDir, 'att-4.bin');
    await writeFile(att0, 'a0');
    await writeFile(att4, 'a4');

    const { events, selectLimits, attachmentInArraySizes, deleteInArraySizes, remainingMails } =
      mockDbDeletion(mailRows, [
        { mailId: mailRows[0].id, storagePath: att0 },
        { mailId: mailRows[4].id, storagePath: att4 },
      ]);

    const result = await deleteMailsWhere(eq(mails.isFavorite, false), '[purge]', 2);

    expect(result).toEqual({ deletedMails: 5, deletedFiles: 7 });
    expect(remainingMails.size).toBe(0);
    expect(selectLimits).toEqual([2, 2, 2]);
    expect(attachmentInArraySizes).toEqual([2, 2, 1]);
    expect(deleteInArraySizes).toEqual([2, 2, 1]);
    expect(events).toEqual([
      'select:mails',
      'select:attachments',
      'delete:mails',
      'select:mails',
      'select:attachments',
      'delete:mails',
      'select:mails',
      'select:attachments',
      'delete:mails',
    ]);
    for (const m of mailRows) expect(existsSync(m.rawPath)).toBe(false);
    expect(existsSync(att0)).toBe(false);
    expect(existsSync(att4)).toBe(false);
  });

  it('terminates cleanly when total rows are an exact multiple of batchSize', async () => {
    const mailRows = Array.from({ length: 4 }, (_, i) => ({
      id: `00000000-0000-4000-8000-00000000001${i}`,
      rawPath: null,
    }));

    const { events, selectLimits, attachmentInArraySizes, deleteInArraySizes, remainingMails } =
      mockDbDeletion(mailRows);

    const result = await deleteMailsWhere(eq(mails.isFavorite, false), '[purge]', 2);

    expect(result).toEqual({ deletedMails: 4, deletedFiles: 0 });
    expect(remainingMails.size).toBe(0);
    expect(selectLimits).toEqual([2, 2, 2]);
    expect(attachmentInArraySizes).toEqual([2, 2]);
    expect(deleteInArraySizes).toEqual([2, 2]);
    expect(events).toEqual([
      'select:mails',
      'select:attachments',
      'delete:mails',
      'select:mails',
      'select:attachments',
      'delete:mails',
      'select:mails',
    ]);
  });

  it('clamps batchSize values below 1 to 1 and falls back on non-finite values', async () => {
    const twoMails = [
      { id: MAIL_ID_1, rawPath: null },
      { id: MAIL_ID_2, rawPath: null },
    ];

    const zeroMock = mockDbDeletion(twoMails);
    const zeroResult = await deleteMailsWhere(eq(mails.isFavorite, false), '[purge]', 0);
    expect(zeroResult).toEqual({ deletedMails: 2, deletedFiles: 0 });
    expect(zeroMock.selectLimits).toEqual([1, 1, 1]);
    expect(zeroMock.deleteInArraySizes).toEqual([1, 1]);

    vi.restoreAllMocks();
    const negMock = mockDbDeletion(twoMails);
    const negResult = await deleteMailsWhere(eq(mails.isFavorite, false), '[purge]', -5);
    expect(negResult).toEqual({ deletedMails: 2, deletedFiles: 0 });
    expect(negMock.selectLimits).toEqual([1, 1, 1]);

    vi.restoreAllMocks();
    const nanMock = mockDbDeletion(twoMails);
    const nanResult = await deleteMailsWhere(eq(mails.isFavorite, false), '[purge]', Number.NaN);
    expect(nanResult).toEqual({ deletedMails: 2, deletedFiles: 0 });
    expect(nanMock.selectLimits).toEqual([DEFAULT_DELETE_BATCH_SIZE]);
  });

  it('processes a 70,000-row backlog with every inArray call bounded by DEFAULT_DELETE_BATCH_SIZE', async () => {
    const totalRows = 70_000;
    const mailRows = Array.from({ length: totalRows }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      rawPath: null,
    }));

    const { selectLimits, attachmentInArraySizes, deleteInArraySizes, remainingMails } =
      mockDbDeletion(mailRows);

    const result = await deleteMailsWhere(eq(mails.isFavorite, false), '[purge]');

    expect(result).toEqual({ deletedMails: totalRows, deletedFiles: 0 });
    expect(remainingMails.size).toBe(0);
    expect(deleteInArraySizes).toHaveLength(totalRows / DEFAULT_DELETE_BATCH_SIZE);
    expect(attachmentInArraySizes).toHaveLength(totalRows / DEFAULT_DELETE_BATCH_SIZE);
    expect(selectLimits.every((limit) => limit === DEFAULT_DELETE_BATCH_SIZE)).toBe(true);
    expect(
      attachmentInArraySizes.every((size) => size > 0 && size <= DEFAULT_DELETE_BATCH_SIZE),
    ).toBe(true);
    expect(deleteInArraySizes.every((size) => size > 0 && size <= DEFAULT_DELETE_BATCH_SIZE)).toBe(
      true,
    );
  });
});

describe('DELETE /api/mails/:id', () => {
  it('returns 404 when no matching mail exists', async () => {
    mockDbDeletion([]);

    const res = await app.request(`/api/mails/${MAIL_ID_1}`, {
      method: 'DELETE',
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('deletes the mail and its files and returns 204', async () => {
    const rawPath = path.join(tmpDir, 'mail-1.eml');
    const attPath = path.join(tmpDir, 'att-1.bin');
    await writeFile(rawPath, 'raw-eml');
    await writeFile(attPath, 'attachment-data');

    const { events } = mockDbDeletion([{ id: MAIL_ID_1, rawPath }], [{ storagePath: attPath }]);

    const res = await app.request(`/api/mails/${MAIL_ID_1}`, {
      method: 'DELETE',
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    });

    expect(res.status).toBe(204);
    expect(events).toEqual(['select:mails', 'select:attachments', 'delete:mails']);
    expect(existsSync(rawPath)).toBe(false);
    expect(existsSync(attPath)).toBe(false);
  });
});

describe('purgeExpired', () => {
  it('returns zero counts and does not log when nothing is expired', async () => {
    mockDbDeletion([]);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = await purgeExpired();

    expect(result).toEqual({ deletedMails: 0, deletedFiles: 0 });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('deletes expired mails, logs counts, and uses [purge] prefix on unlink errors', async () => {
    const rawPath = path.join(tmpDir, 'expired.eml');
    const dirPath = path.join(tmpDir, 'unremovable-dir');
    await writeFile(rawPath, 'expired-eml');
    await mkdir(dirPath);

    const { events } = mockDbDeletion([{ id: MAIL_ID_1, rawPath }], [{ storagePath: dirPath }]);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await purgeExpired();

    expect(events).toEqual(['select:mails', 'select:attachments', 'delete:mails']);
    expect(result).toEqual({ deletedMails: 1, deletedFiles: 1 });
    expect(existsSync(rawPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][0]).toBe(`[purge] failed to unlink ${dirPath}`);
    expect(logSpy).toHaveBeenCalledWith('[purge] removed 1 mails, 1 files');
  });
});
