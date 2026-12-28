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
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/api/index';
import { deleteMailsWhere } from '../src/api/mail-store';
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

function mockDbDeletion(
  mailRows: Array<{ id: string; rawPath: string | null }>,
  attachmentRows: Array<{ storagePath: string }> = [],
) {
  const events: string[] = [];

  const selectSpy = vi.spyOn(db, 'select').mockImplementation(
    () =>
      ({
        from: (table: unknown) => ({
          where: async () => {
            if (table === mails) {
              events.push('select:mails');
              return mailRows;
            }
            if (table === attachments) {
              events.push('select:attachments');
              return attachmentRows;
            }
            throw new Error('unexpected table in select');
          },
        }),
      }) as never,
  );

  const deleteSpy = vi.spyOn(db, 'delete').mockImplementation(
    (table: unknown) =>
      ({
        where: async () => {
          if (table === mails) {
            events.push('delete:mails');
            return [];
          }
          throw new Error('unexpected table in delete');
        },
      }) as never,
  );

  return { events, selectSpy, deleteSpy };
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
