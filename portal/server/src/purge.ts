/**
 * Retention auto-purge (plan §5.3, AC15). Deletes `mails` rows older than
 * RETENTION_DAYS (attachment rows cascade) and unlinks their attachment files +
 * archived raw .eml from the PVC. Runs hourly via an in-process timer — no extra
 * k8s object.
 */
import { and, eq, lt, type SQL } from 'drizzle-orm';
import { deleteMailsWhere } from './api/mail-store';
import { config } from './config';
import { mails } from './db/schema';

const PURGE_INTERVAL_MS = 60 * 60_000;

/**
 * The selector for mail eligible for retention deletion: older than the cutoff
 * AND not starred. Starred mail is retention-exempt. Exported so the exemption
 * is unit-testable via `.toSQL()` without a live database.
 */
export function expiredWhere(cutoff: Date): SQL {
  return and(lt(mails.receivedAt, cutoff), eq(mails.isFavorite, false))!;
}

/** Result of one purge run. */
export interface PurgeResult {
  deletedMails: number;
  deletedFiles: number;
}

/** Delete expired mails + their on-disk files. Returns counts for observability. */
export async function purgeExpired(): Promise<PurgeResult> {
  const cutoff = new Date(Date.now() - config.retentionDays * 86_400_000);

  // Starred mail is retention-exempt: it survives past the cutoff until the user
  // unstars or explicitly deletes it.
  const result = await deleteMailsWhere(expiredWhere(cutoff), '[purge]');
  if (result.deletedMails > 0) {
    console.log(`[purge] removed ${result.deletedMails} mails, ${result.deletedFiles} files`);
  }
  return result;
}

let purgeTimer: NodeJS.Timeout | null = null;

/** Schedule hourly purges (never throws out of the timer). */
export function startPurgeScheduler(): void {
  const run = () => {
    purgeExpired().catch((err) => console.error('[purge] run failed', err));
  };
  purgeTimer = setInterval(run, PURGE_INTERVAL_MS);
}

/** Stop the purge scheduler (tests / graceful shutdown). */
export function stopPurgeScheduler(): void {
  if (purgeTimer) {
    clearInterval(purgeTimer);
    purgeTimer = null;
  }
}
