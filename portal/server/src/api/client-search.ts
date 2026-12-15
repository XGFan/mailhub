import { and, asc, desc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client';
import { mails } from '../db/schema';
import { clientMail, Id, type SearchQuery } from './client-schema';
import { decodeCursor, encodeCursor } from './joy-api';
import { LIST_COLUMNS, toListItem } from './mail-store';
import { buildOrderBy, buildWhereClause, normalizeSearchParams } from './search';

const Position = z.strictObject({
  sent_at: z.iso.datetime().nullable(),
  received_at: z.iso.datetime(),
  id: Id,
});

// Mirror DESC NULLS LAST / ASC NULLS FIRST. For undated mail only the
// receipt time and UUID participate in the comparison within that group.
export function afterCursor(cursor: string, ascending: boolean) {
  const pos = Position.parse(decodeCursor(cursor));
  const op = ascending ? sql`>` : sql`<`;
  const tie = sql`(${mails.receivedAt}, ${mails.id}) ${op} (${pos.received_at}, ${pos.id})`;
  if (pos.sent_at === null) {
    const undated = sql`(${mails.date} IS NULL AND ${tie})`;
    return ascending ? sql`(${mails.date} IS NOT NULL OR ${undated})` : undated;
  }
  const dated = sql`(${mails.date}, ${mails.receivedAt}, ${mails.id})
    ${op} (${pos.sent_at}, ${pos.received_at}, ${pos.id})`;
  return ascending ? dated : sql`(${mails.date} IS NULL OR ${dated})`;
}

export async function listClientMails(query: z.infer<typeof SearchQuery>) {
  const { cursor, limit, include_spam, sort } = query;
  const params = normalizeSearchParams({ ...query, includeSpam: include_spam });
  const ascending = sort === 'date-asc';
  const after = cursor === undefined ? undefined : afterCursor(cursor, ascending);
  const rows = await db.select(LIST_COLUMNS).from(mails)
    .where(and(buildWhereClause(params), after))
    .orderBy(...buildOrderBy(sort), ascending ? asc(mails.id) : desc(mails.id))
    .limit(limit + 1);

  const items = rows.slice(0, limit).map(row => clientMail(toListItem(row)));
  const last = items[items.length - 1];
  const has_more = rows.length > limit;
  return {
    items,
    has_more,
    next_cursor: has_more
      ? encodeCursor({ sent_at: last.sent_at, received_at: last.received_at, id: last.id })
      : null,
  };
}
