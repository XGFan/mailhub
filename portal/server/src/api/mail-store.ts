import { stat, unlink } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { MailDetail, MailListItem, FavoriteResponse, SpamResponse } from '@mailhub/shared';
import { eq, inArray, type SQL } from 'drizzle-orm';
import { db } from '../db/client';
import { attachments, mails } from '../db/schema';

export const LIST_COLUMNS = {
  id: mails.id,
  fromAddr: mails.fromAddr,
  fromName: mails.fromName,
  toAddr: mails.toAddr,
  subject: mails.subject,
  snippet: mails.snippet,
  date: mails.date,
  receivedAt: mails.receivedAt,
  hasAttachments: mails.hasAttachments,
  isSpam: mails.isSpam,
  isFavorite: mails.isFavorite,
};

type ListRow = {
  id: string;
  fromAddr: string | null;
  fromName: string | null;
  toAddr: string | null;
  subject: string | null;
  snippet: string | null;
  date: Date | null;
  receivedAt: Date;
  hasAttachments: boolean;
  isSpam: boolean;
  isFavorite: boolean;
};

export function toListItem(r: ListRow): MailListItem {
  return {
    id: r.id,
    fromAddr: r.fromAddr ?? '',
    fromName: r.fromName ?? undefined,
    toAddr: r.toAddr ?? '',
    subject: r.subject ?? '',
    snippet: r.snippet ?? '',
    date: r.date ? r.date.toISOString() : null,
    receivedAt: r.receivedAt.toISOString(),
    hasAttachments: r.hasAttachments,
    isSpam: r.isSpam,
    isFavorite: r.isFavorite,
  };
}

export async function getMail(id: string): Promise<MailDetail | null> {
  const rows = await db.select().from(mails).where(eq(mails.id, id)).limit(1);
  if (rows.length === 0) return null;
  const m = rows[0];

  const atts = await db
    .select({
      id: attachments.id,
      filename: attachments.filename,
      mimeType: attachments.mimeType,
      sizeBytes: attachments.sizeBytes,
      isInline: attachments.isInline,
    })
    .from(attachments)
    .where(eq(attachments.mailId, id));

  // Surface the envelope sender only when it differs from the header From, and
  // Reply-To only when present and distinct from From — the reader shouldn't be
  // shown redundant copies of the same address. Compare case-insensitively so a
  // mere domain/case difference isn't treated as a distinct address.
  const sameAsFrom = (addr: string | null) =>
    !!addr && !!m.fromAddr && addr.toLowerCase() === m.fromAddr.toLowerCase();
  const envelopeFrom = m.envelopeFrom && !sameAsFrom(m.envelopeFrom) ? m.envelopeFrom : undefined;
  const replyToAddr = m.replyToAddr && !sameAsFrom(m.replyToAddr) ? m.replyToAddr : undefined;

  const detail: MailDetail = {
    ...toListItem(m),
    htmlSanitized: m.htmlSanitized ?? null,
    textBody: m.textBody ?? null,
    authResults: m.authResults ?? undefined,
    envelopeFrom,
    replyToAddr,
    replyToName: replyToAddr ? (m.replyToName ?? undefined) : undefined,
    attachments: atts.map((a) => ({
      id: a.id,
      filename: a.filename ?? '',
      mimeType: a.mimeType ?? 'application/octet-stream',
      sizeBytes: a.sizeBytes ?? 0,
      isInline: a.isInline,
    })),
  };
  return detail;
}

// Forced-download helpers (never inline — sec-H3).
// ---------------------------------------------------------------------------
function sanitizeHeaderFilename(name: string): string {
  // Strip CR/LF and other control chars to prevent header injection.
  return name.replace(/[\r\n\t\x00-\x1f\x7f]/g, '').trim() || 'download';
}

async function streamDownload(
  filePath: string,
  downloadName: string,
): Promise<Response> {
  let size: number;
  try {
    const st = await stat(filePath);
    if (!st.isFile()) return new Response('not found', { status: 404 });
    size = st.size;
  } catch {
    return new Response('not found', { status: 404 });
  }
  const clean = sanitizeHeaderFilename(downloadName);
  const asciiFallback = clean.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const webStream = Readable.toWeb(
    (await import('node:fs')).createReadStream(filePath),
  ) as unknown as ReadableStream;
  return new Response(webStream, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(size),
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(clean)}`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function downloadRawMail(id: string): Promise<Response | null> {
  const rows = await db
    .select({ rawPath: mails.rawPath })
    .from(mails)
    .where(eq(mails.id, id))
    .limit(1);
  if (rows.length === 0 || !rows[0].rawPath) return null;
  return streamDownload(rows[0].rawPath, `mail-${id}.eml`);
}

export async function downloadAttachment(id: string): Promise<Response | null> {
  const rows = await db
    .select({ storagePath: attachments.storagePath, filename: attachments.filename })
    .from(attachments)
    .where(eq(attachments.id, id))
    .limit(1);
  if (rows.length === 0) return null;
  return streamDownload(rows[0].storagePath, rows[0].filename ?? `attachment-${id}`);
}

export async function setMailFavorite(id: string, favorite: boolean): Promise<FavoriteResponse | null> {
  const updated = await db
    .update(mails)
    .set({ isFavorite: favorite })
    .where(eq(mails.id, id))
    .returning({ id: mails.id, isFavorite: mails.isFavorite });
  if (updated.length === 0) return null;

  const body: FavoriteResponse = { id: updated[0].id, isFavorite: updated[0].isFavorite };
  return body;
}

export async function setMailSpam(id: string, spam: boolean): Promise<SpamResponse | null> {
  const updated = await db
    .update(mails)
    .set({ isSpam: spam })
    .where(eq(mails.id, id))
    .returning({ id: mails.id, isSpam: mails.isSpam });
  return updated[0] ?? null;
}

export interface DeleteMailsResult {
  deletedMails: number;
  deletedFiles: number;
}

async function safeUnlink(p: string | null, logPrefix: string): Promise<boolean> {
  if (!p) return false;
  try {
    await unlink(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    console.error(`${logPrefix} failed to unlink ${p}`, err);
    return false;
  }
}

export const DEFAULT_DELETE_BATCH_SIZE = 500;

/**
 * Delete all mails matching `where` in bounded batches along with their
 * cascaded attachment rows and on-disk raw/attachment files. Attachment paths
 * are collected before deleting from `mails` because `attachments.mailId`
 * cascades on delete.
 */
export async function deleteMailsWhere(
  where: SQL,
  logPrefix: string,
  batchSize: number = DEFAULT_DELETE_BATCH_SIZE,
): Promise<DeleteMailsResult> {
  const effectiveBatchSize =
    Number.isNaN(batchSize) || batchSize === Infinity
      ? DEFAULT_DELETE_BATCH_SIZE
      : Math.max(1, Math.floor(batchSize));

  let deletedMails = 0;
  let deletedFiles = 0;

  for (;;) {
    const matched = await db
      .select({ id: mails.id, rawPath: mails.rawPath })
      .from(mails)
      .where(where)
      .limit(effectiveBatchSize);
    if (matched.length === 0) break;

    const ids = matched.map((m) => m.id);

    // Gather attachment file paths BEFORE deleting rows (the delete cascades).
    const atts = await db
      .select({ storagePath: attachments.storagePath })
      .from(attachments)
      .where(inArray(attachments.mailId, ids));

    await db.delete(mails).where(inArray(mails.id, ids));

    for (const a of atts) if (await safeUnlink(a.storagePath, logPrefix)) deletedFiles++;
    for (const m of matched) if (await safeUnlink(m.rawPath, logPrefix)) deletedFiles++;

    deletedMails += matched.length;
    if (matched.length < effectiveBatchSize) break;
  }

  return { deletedMails, deletedFiles };
}
