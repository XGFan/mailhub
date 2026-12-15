/**
 * Search query construction for GET /api/mails (plan §5.3, AC5, sec-M4/M5).
 *
 * Factored out of the route handler so the validation, LIKE-escaping, clamping,
 * and the generated SQL (OR-across-columns, ordering) are all unit-testable
 * without a live database — the callers build the Drizzle query and can assert
 * `.toSQL()`.
 */
import { type MailSort, MailSortSchema, type SearchField, SearchFieldSchema } from '@mailhub/shared';
import { and, asc, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { mails } from '../db/schema';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

/**
 * The /api/mails query string as the OpenAPI document describes it. The route
 * itself parses with normalizeSearchParams below (first value of a repeated key,
 * lenient fallbacks, clamping); the enum values come from the same shared schemas.
 */
export const searchQueryDoc = z.object({
  q: z.string().optional().meta({
    description:
      'Case-insensitive substring to look for; empty lists everything. % and _ match literally.',
  }),
  field: SearchFieldSchema.default('all').meta({
    description:
      'Where q is matched: all = to, from or subject. Any other value is rejected (400 invalid_query).',
  }),
  sort: MailSortSchema.default('date-desc').meta({
    description:
      'Newest or oldest first, by header date, then receivedAt. Unknown values fall back to date-desc.',
  }),
  page: z.number().int().min(1).default(1).meta({
    description: '1-based page number; values below 1 become 1, non-numbers fall back to 1.',
    maximum: undefined, // drop the MAX_SAFE_INTEGER bound zod documents for .int()
  }),
  pageSize: z
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .default(DEFAULT_PAGE_SIZE)
    .meta({
      description: `Results per page, clamped to 1–${MAX_PAGE_SIZE}; non-numbers fall back to ${DEFAULT_PAGE_SIZE}.`,
    }),
  includeSpam: z.boolean().default(false).meta({
    description: 'true or 1 includes mail marked as spam; any other value means false.',
  }),
  favorite: z.boolean().default(false).meta({
    description: 'true or 1 returns starred mail only; any other value means false.',
  }),
});

const VALID_FIELDS: readonly SearchField[] = SearchFieldSchema.options;
const VALID_SORTS: readonly MailSort[] = MailSortSchema.options;

/** Thrown for invalid user input (mapped to HTTP 400 by the route). */
export class SearchValidationError extends Error {}

/** Validated + normalized search parameters. */
export interface NormalizedSearch {
  q: string;
  field: SearchField;
  sort: MailSort;
  page: number;
  pageSize: number;
  includeSpam: boolean;
  favorite: boolean;
}

/** Parse a loosely-typed truthy query flag ("1"/"true"/true/1). */
function toBool(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function toInt(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

/**
 * Validate and normalize raw query params. Rejects unknown `field` values with
 * a SearchValidationError; clamps `page` (≥1) and `pageSize` (1..100).
 */
export function normalizeSearchParams(raw: {
  q?: string;
  field?: string;
  sort?: string;
  page?: string | number;
  pageSize?: string | number;
  includeSpam?: string | number | boolean;
  favorite?: string | number | boolean;
}): NormalizedSearch {
  const field = (raw.field ?? 'all') as SearchField;
  if (!VALID_FIELDS.includes(field)) {
    throw new SearchValidationError(`invalid field: ${String(raw.field)}`);
  }

  // An absent or unrecognized sort falls back to the newest-first default rather
  // than a 400 — sort is a presentation preference, not a correctness gate.
  const sort = (VALID_SORTS as readonly string[]).includes(raw.sort ?? '')
    ? (raw.sort as MailSort)
    : 'date-desc';

  const page = Math.max(1, toInt(raw.page, 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, toInt(raw.pageSize, DEFAULT_PAGE_SIZE)));

  return {
    q: (raw.q ?? '').trim(),
    field,
    sort,
    page,
    pageSize,
    includeSpam: toBool(raw.includeSpam),
    favorite: toBool(raw.favorite),
  };
}

/**
 * Escape the LIKE/ILIKE wildcards so a user's `%` or `_` is treated literally
 * (Postgres uses backslash as the default LIKE escape character).
 */
export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Build the WHERE condition (or undefined for an unfiltered list). */
export function buildWhereClause(p: NormalizedSearch): SQL | undefined {
  const conds: SQL[] = [];

  if (!p.includeSpam) conds.push(eq(mails.isSpam, false));
  if (p.favorite) conds.push(eq(mails.isFavorite, true));

  if (p.q) {
    const pattern = `%${escapeLike(p.q)}%`;
    switch (p.field) {
      case 'to':
        conds.push(ilike(mails.toAddr, pattern));
        break;
      case 'from':
        conds.push(ilike(mails.fromAddr, pattern));
        break;
      case 'subject':
        conds.push(ilike(mails.subject, pattern));
        break;
      case 'all':
        conds.push(
          or(
            ilike(mails.toAddr, pattern),
            ilike(mails.fromAddr, pattern),
            ilike(mails.subject, pattern),
          )!,
        );
        break;
    }
  }

  if (conds.length === 0) return undefined;
  return conds.length === 1 ? conds[0] : and(...conds);
}

/**
 * Ordering by header date, tie-broken by received_at. Newest-first (the default)
 * puts null header dates last; oldest-first puts them first, so undated mail
 * never jumps the ordered head/tail.
 */
export function buildOrderBy(sort: MailSort = 'date-desc'): SQL[] {
  if (sort === 'date-asc') {
    return [sql`${mails.date} ASC NULLS FIRST`, asc(mails.receivedAt)];
  }
  return [sql`${mails.date} DESC NULLS LAST`, desc(mails.receivedAt)];
}
