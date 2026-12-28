/**
 * Portal REST API (plan §5.3). Same-origin only (no CORS); every response
 * carries the hardening headers. Search is validated + parameterized + rate
 * limited; attachment/raw downloads are forced (never inline, nosniff). In
 * production the built SPA is served from portal/web/dist with a guard so dev
 * (no dist) doesn't crash.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConnInfo } from '@hono/node-server/conninfo';
import {
  type BlockRule,
  BlockRuleSchema,
  type BlockRulesResponse,
  BlockRulesResponseSchema,
  type BlockRuleType,
  CreateBlockRuleRequestSchema,
  FavoriteRequestSchema,
  FavoriteResponseSchema,
  IngestRunResponseSchema,
  MailDetailSchema,
  type PortalSettings,
  PortalSettingsSchema,
  type RuleAction,
  SearchResponseSchema,
  SpamRequestSchema,
  SpamResponseSchema,
} from '@mailhub/shared';
import { count, desc, eq, ne, sql } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { csrf } from 'hono/csrf';
import { describeRoute, openAPIRouteHandler } from 'hono-openapi';
import { z } from 'zod';
import { config } from '../config';
import { db, pool } from '../db/client';
import { attachments, blockRules, mails, settings } from '../db/schema';
import { isValidBlockValue, normalizeBlockValue } from '../ingest-helpers';
import { isIngestRunning, runIngestPass } from '../ingestor';
import { headBucket } from '../r2';
import {
  BAD_BODY,
  DOWNLOAD_RESPONSES,
  errorResponse,
  HealthSchema,
  ID_PARAMETER,
  jsonBody,
  jsonResponse,
  NOT_FOUND,
  openApiOptions,
  queryParameters,
  RATE_LIMIT_NOTE,
  RATE_LIMITED,
  ReadinessSchema,
  UNAUTHORIZED,
} from './openapi';
import {
  buildOrderBy,
  buildWhereClause,
  normalizeSearchParams,
  SearchValidationError,
  searchQueryDoc,
} from './search';

import { createRateLimiter, securityHeaders } from './middleware';
import {
  LIST_COLUMNS, toListItem, getMail, downloadRawMail, downloadAttachment, setMailFavorite, setMailSpam,
} from './mail-store';

export { clientApp } from './client';

export const app = new Hono();

// ---------------------------------------------------------------------------
// Security headers — applied to every response (same-origin, no CORS).
// ---------------------------------------------------------------------------
app.use('*', securityHeaders);

// ---------------------------------------------------------------------------
// Optional API-key gate — guards `/api/*` only (never /healthz, /readyz, or the
// static SPA below). Backward compatible: with no keys configured the gate is a
// no-op and behavior is identical to the no-auth default. `config.apiKeys` is
// read at request time (not captured at registration) so tests can toggle it.
// ---------------------------------------------------------------------------

/**
 * Extract a presented key: prefer `X-API-Key`; otherwise consult `Authorization`
 * ONLY when its scheme is exactly `Bearer` (case-insensitive, single space). A
 * present non-Bearer `Authorization` (e.g. `Basic …`) must not short-circuit —
 * it yields no key so the X-API-Key path stays authoritative. Empty/whitespace
 * presented keys are rejected (treated as absent).
 */
function extractApiKey(c: { req: { header: (n: string) => string | undefined } }): string | null {
  const headerKey = c.req.header('x-api-key');
  if (headerKey !== undefined) {
    const trimmed = headerKey.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  const auth = c.req.header('authorization');
  if (auth !== undefined) {
    const match = /^Bearer (.+)$/i.exec(auth);
    if (match) {
      const trimmed = match[1].trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
}

/** Constant-time membership test of `candidate` against the configured keys. */
function isValidApiKey(candidate: string, keys: readonly string[]): boolean {
  // sha256 first so every comparison is over fixed 32-byte buffers (timingSafe
  // won't throw on length mismatch, and length itself doesn't leak). Iterate all
  // keys without early-return to keep the work uniform.
  const candidateHash = createHash('sha256').update(candidate).digest();
  let valid = false;
  for (const key of keys) {
    const keyHash = createHash('sha256').update(key).digest();
    if (timingSafeEqual(candidateHash, keyHash)) valid = true;
  }
  return valid;
}

const csrfGuard = csrf();

app.use('/api/*', async (c, next) => {
  // The Worker "new mail" nudge carries its OWN key gate (SIGNAL_KEY) in the
  // handler below, so it is exempt from the global API_KEYS gate: enabling
  // API_KEYS must not break the Worker, and the signal must stay reachable
  // regardless of that opt-in feature.
  if (c.req.path === '/api/signal') return next();
  const keys = config.apiKeys;
  // Without a key, tinyauth's cookie or LAN bypass lets in whatever the user's
  // browser sends, including forms submitted by other sites.
  if (keys.length === 0) return csrfGuard(c, next);
  const candidate = extractApiKey(c);
  if (candidate && isValidApiKey(candidate, keys)) return next();
  return c.json({ error: 'unauthorized', message: 'invalid or missing API key' }, 401);
});

// ---------------------------------------------------------------------------
// In-memory token-bucket rate limiting (single-user; keyed by client hint).
// ---------------------------------------------------------------------------
const searchLimiter = createRateLimiter(30, 10);
const ingestLimiter = createRateLimiter(3, 0.2);
// Star / spam toggles + deletes are single-user actions; keep a generous bucket.
const mutationLimiter = createRateLimiter(30, 10);

const MAX_CLIENT_KEY_LEN = 64;

/**
 * Derive a rate-limit key from the direct peer socket IP (via `@hono/node-server`
 * conninfo, falling back to `'local'` in socketless unit tests). `X-Forwarded-For`
 * is ignored unless `TRUSTED_PROXY_HOPS` is explicitly configured to a positive
 * integer, in which case the entry `hops` positions from the right is validated
 * as an IP address and length-capped.
 */
export function clientKey(c: Context): string {
  let peerIp = 'local';
  try {
    // getConnInfo throws when c.env.incoming is absent (e.g. Hono app.request() in unit tests).
    const addr = getConnInfo(c).remote.address?.trim();
    if (addr) peerIp = addr.slice(0, MAX_CLIENT_KEY_LEN).toLowerCase();
  } catch {
    peerIp = 'local';
  }

  const hops = config.trustedProxyHops;
  if (!Number.isInteger(hops) || hops < 1) return peerIp;

  const xff = c.req.header('x-forwarded-for');
  if (!xff) return peerIp;

  // Walk `hops` comma-separated entries from the right without splitting the whole
  // header (avoids O(n) array allocations on oversized spoofed headers).
  let end = xff.length;
  let start = 0;
  for (let i = 0; i < hops; i++) {
    // String.lastIndexOf clamps negative fromIndex to 0, so guard end === 0 explicitly.
    const comma = end === 0 ? -1 : xff.lastIndexOf(',', end - 1);
    start = comma + 1;
    if (i < hops - 1) {
      if (comma === -1) return peerIp; // fewer entries than trustedProxyHops
      end = comma;
    }
  }

  const candidate = xff.slice(start, end).trim();
  if (candidate.length > 0 && candidate.length <= MAX_CLIENT_KEY_LEN && isIP(candidate) !== 0) {
    return candidate.toLowerCase();
  }
  return peerIp;
}

// ---------------------------------------------------------------------------
// Probes.
// ---------------------------------------------------------------------------
app.get(
  '/healthz',
  describeRoute({
    operationId: 'healthCheck',
    tags: ['Other'],
    summary: 'Liveness probe',
    security: [],
    responses: { 200: jsonResponse('The process is up.', HealthSchema) },
  }),
  (c) => c.json({ ok: true }),
);

app.get(
  '/readyz',
  describeRoute({
    operationId: 'readinessCheck',
    tags: ['Other'],
    summary: 'Readiness probe',
    description: 'ok follows the database only; checks.r2 is informational.',
    security: [],
    responses: {
      200: jsonResponse('The database is reachable.', ReadinessSchema),
      503: jsonResponse('The database is unreachable.', ReadinessSchema),
    },
  }),
  async (c) => {
    // Readiness = "can this pod serve traffic" = DB reachable. R2 is an at-least-once
    // buffer the ingestor tolerates being briefly unavailable (mail stays in R2, the
    // poll retries), so a transient R2/network blip must NOT eject the pod from
    // rotation. It also runs over the public internet, where a slow round-trip would
    // stall the probe. So R2 status is reported for observability only — time-boxed
    // and never fatal. See k8s readinessProbe timeoutSeconds for the outer bound.
    let db_ = false;
    try {
      await db.execute(sql`select 1`);
      db_ = true;
    } catch {
      db_ = false;
    }
    let r2: boolean | null = null;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        headBucket(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('r2 check timed out')), 800);
        }),
      ]).finally(() => clearTimeout(timer));
      r2 = true;
    } catch {
      r2 = false;
    }
    return c.json({ ok: db_, checks: { db: db_, r2 } }, db_ ? 200 : 503);
  },
);

// ---------------------------------------------------------------------------
// Web UI backend.
const api = new Hono();

// Ids are Postgres uuids. Anything else makes the query itself fail (a 500), so
// an id that cannot exist is answered like one that does not.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
for (const pattern of ['/mails/:id', '/mails/:id/*', '/attachments/:id', '/block-rules/:id']) {
  api.use(pattern, async (c, next) => {
    if (!UUID_RE.test(c.req.param('id') ?? '')) return c.json({ error: 'not_found' }, 404);
    return next();
  });
}

// ---------------------------------------------------------------------------
// GET /api/mails — validated, parameterized search.
// ---------------------------------------------------------------------------
api.get(
  '/mails',
  describeRoute({
    operationId: 'listMails',
    tags: ['Mail'],
    summary: 'List or search mail',
    description: `Newest first by default; spam is left out unless includeSpam is set. ${RATE_LIMIT_NOTE}`,
    parameters: queryParameters(searchQueryDoc),
    responses: {
      200: jsonResponse('One page of results.', SearchResponseSchema),
      400: errorResponse('Unknown field value (invalid_query).'),
      ...UNAUTHORIZED,
      ...RATE_LIMITED,
    },
  }),
  async (c) => {
    if (!searchLimiter(clientKey(c))) {
      return c.json({ error: 'rate_limited' }, 429);
    }

    let params;
    try {
      const q = c.req.query();
      params = normalizeSearchParams({
        q: q.q,
        field: q.field,
        sort: q.sort,
        page: q.page,
        pageSize: q.pageSize,
        includeSpam: q.includeSpam,
        favorite: q.favorite,
      });
    } catch (err) {
      if (err instanceof SearchValidationError) {
        return c.json({ error: 'invalid_query', message: err.message }, 400);
      }
      throw err;
    }

    const where = buildWhereClause(params);
    const offset = (params.page - 1) * params.pageSize;

    const items = await db
      .select(LIST_COLUMNS)
      .from(mails)
      .where(where)
      .orderBy(...buildOrderBy(params.sort))
      .limit(params.pageSize)
      .offset(offset);

    const [{ total }] = await db.select({ total: count() }).from(mails).where(where);

    return c.json({
      items: items.map(toListItem),
      page: params.page,
      pageSize: params.pageSize,
      total,
    });
  },
);

// ---------------------------------------------------------------------------
// GET /api/mails/:id — full detail (sanitized html + attachment metadata).
// ---------------------------------------------------------------------------
api.get(
  '/mails/:id',
  describeRoute({
    operationId: 'getMail',
    parameters: ID_PARAMETER,
    tags: ['Mail'],
    summary: 'Read one mail',
    description: 'Headers, bodies and attachment metadata.',
    responses: {
      200: jsonResponse('The mail.', MailDetailSchema),
      ...UNAUTHORIZED,
      ...NOT_FOUND,
    },
  }),
  async (c) => {
    const id = c.req.param('id');
    const detail = await getMail(id);
    if (!detail) return c.json({ error: 'not_found' }, 404);
    return c.json(detail);
  },
);

// ---------------------------------------------------------------------------
// GET /api/mails/:id/raw — download the archived raw .eml.
api.get(
  '/mails/:id/raw',
  describeRoute({
    operationId: 'downloadRawMail',
    parameters: ID_PARAMETER,
    tags: ['Mail'],
    summary: 'Download the original .eml',
    responses: { ...DOWNLOAD_RESPONSES, ...UNAUTHORIZED },
  }),
  async (c) => {
    const id = c.req.param('id');
    return (await downloadRawMail(id)) ?? c.json({ error: 'not_found' }, 404);
  },
);

// GET /api/attachments/:id — forced download (never inline, nosniff).
api.get(
  '/attachments/:id',
  describeRoute({
    operationId: 'downloadAttachment',
    parameters: ID_PARAMETER,
    tags: ['Mail'],
    summary: 'Download an attachment',
    description: 'Attachment ids come from the attachments of getMail.',
    responses: { ...DOWNLOAD_RESPONSES, ...UNAUTHORIZED },
  }),
  async (c) => {
    const id = c.req.param('id');
    return (await downloadAttachment(id)) ?? c.json({ error: 'not_found' }, 404);
  },
);

// ---------------------------------------------------------------------------
// PUT /api/mails/:id/favorite — star / unstar. Starred mail is exempt from the
// retention auto-purge (see purge.ts), so it survives past RETENTION_DAYS.
// ---------------------------------------------------------------------------
api.put(
  '/mails/:id/favorite',
  describeRoute({
    operationId: 'setMailFavorite',
    parameters: ID_PARAMETER,
    tags: ['Mail'],
    summary: 'Star or unstar a mail',
    description: `Starred mail is exempt from the retention auto-purge. ${RATE_LIMIT_NOTE}`,
    requestBody: jsonBody(FavoriteRequestSchema),
    responses: {
      200: jsonResponse('The new state.', FavoriteResponseSchema),
      ...BAD_BODY,
      ...UNAUTHORIZED,
      ...NOT_FOUND,
      ...RATE_LIMITED,
    },
  }),
  async (c) => {
    if (!mutationLimiter(clientKey(c))) return c.json({ error: 'rate_limited' }, 429);
    const id = c.req.param('id');

    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    const parsed = FavoriteRequestSchema.safeParse(payload);
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
    const { favorite } = parsed.data;

    const body = await setMailFavorite(id, favorite);
    if (!body) return c.json({ error: 'not_found' }, 404);
    return c.json(body);
  },
);

// ---------------------------------------------------------------------------
// PUT /api/mails/:id/spam — "Mark as spam" / "Not spam". Overrides the verdict
// made at ingest for this one mail; future mail is governed by the rules.
// ---------------------------------------------------------------------------
api.put(
  '/mails/:id/spam',
  describeRoute({
    operationId: 'setMailSpam',
    parameters: ID_PARAMETER,
    tags: ['Mail'],
    summary: 'Move a mail to or out of spam',
    description: `Changes this mail only; use block rules for future mail. ${RATE_LIMIT_NOTE}`,
    requestBody: jsonBody(SpamRequestSchema),
    responses: {
      200: jsonResponse('The new state.', SpamResponseSchema),
      ...BAD_BODY,
      ...UNAUTHORIZED,
      ...NOT_FOUND,
      ...RATE_LIMITED,
    },
  }),
  async (c) => {
    if (!mutationLimiter(clientKey(c))) return c.json({ error: 'rate_limited' }, 429);

    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    const parsed = SpamRequestSchema.safeParse(payload);
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const body = await setMailSpam(c.req.param('id'), parsed.data.spam);
    if (!body) return c.json({ error: 'not_found' }, 404);
    return c.json(body);
  },
);

// ---------------------------------------------------------------------------
// DELETE /api/mails/:id — hard delete: remove the row (attachments cascade via
// the FK) plus the attachment files and the archived raw .eml from the PVC.
// ---------------------------------------------------------------------------
api.delete(
  '/mails/:id',
  describeRoute({
    operationId: 'deleteMail',
    parameters: ID_PARAMETER,
    tags: ['Mail'],
    summary: 'Delete a mail permanently',
    description: `Removes the mail, its attachments and its raw .eml; cannot be undone. ${RATE_LIMIT_NOTE}`,
    responses: {
      204: { description: 'Deleted.' },
      ...UNAUTHORIZED,
      ...NOT_FOUND,
      ...RATE_LIMITED,
    },
  }),
  async (c) => {
    if (!mutationLimiter(clientKey(c))) return c.json({ error: 'rate_limited' }, 429);
    const id = c.req.param('id');

    // Gather on-disk paths BEFORE deleting the row (the delete cascades attachments).
    const rows = await db
      .select({ rawPath: mails.rawPath })
      .from(mails)
      .where(eq(mails.id, id))
      .limit(1);
    if (rows.length === 0) return c.json({ error: 'not_found' }, 404);

    const atts = await db
      .select({ storagePath: attachments.storagePath })
      .from(attachments)
      .where(eq(attachments.mailId, id));

    await db.delete(mails).where(eq(mails.id, id));

    // Best-effort file cleanup — a missing file must never fail the delete.
    for (const p of [rows[0].rawPath, ...atts.map((a) => a.storagePath)]) {
      if (!p) continue;
      try {
        await unlink(p);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.error(`[delete] failed to unlink ${p}`, err);
        }
      }
    }

    return c.body(null, 204);
  },
);

// ---------------------------------------------------------------------------
// POST /api/ingest/run — debounced manual "Fetch now" (AC14).
// ---------------------------------------------------------------------------
api.post(
  '/ingest/run',
  describeRoute({
    operationId: 'runIngest',
    tags: ['Ingest'],
    summary: 'Fetch pending mail now',
    description:
      'Starts an ingest pass in the background and returns at once; new mail shows up in listMails a few seconds later. Rate limit: burst of 3, refilled at 1 per 5 seconds.',
    responses: {
      200: jsonResponse('A pass started, or one was already running.', IngestRunResponseSchema),
      ...UNAUTHORIZED,
      429: jsonResponse('Rate limited; nothing was started.', IngestRunResponseSchema),
    },
  }),
  (c) => {
    if (!ingestLimiter(clientKey(c))) {
      return c.json({ started: false, alreadyRunning: isIngestRunning() }, 429);
    }
    if (isIngestRunning()) {
      return c.json({ started: false, alreadyRunning: true });
    }
    void runIngestPass().catch((err) => console.error('[ingest] manual run failed', err));
    return c.json({ started: true, alreadyRunning: false });
  },
);

// ---------------------------------------------------------------------------
// POST /api/signal — machine "new mail" nudge from the Cloudflare Worker (Path B).
// Gated by its OWN shared secret (SIGNAL_KEY), independent of the global API_KEYS
// gate above, so toggling API_KEYS never affects it. An unset SIGNAL_KEY hides
// the endpoint (404) — it is invisible until deliberately configured. No IP rate
// limit: the caller is authenticated and the work is debounced (isIngestRunning),
// so a burst just returns alreadyRunning cheaply — rate limiting would only add
// latency to the exact fast path Path B exists to provide.
// ---------------------------------------------------------------------------
app.post(
  '/api/signal',
  describeRoute({
    operationId: 'signalNewMail',
    tags: ['Ingest'],
    summary: 'New-mail nudge from the Cloudflare Worker',
    description:
      'Same effect as runIngest, for the Worker only: it takes X-Signal-Key (SIGNAL_KEY), not an API key.',
    security: [{ SignalKey: [] }],
    responses: {
      200: jsonResponse('A pass started, or one was already running.', IngestRunResponseSchema),
      401: errorResponse('Missing or wrong X-Signal-Key (unauthorized).'),
      404: errorResponse('SIGNAL_KEY is not set on the server.'),
    },
  }),
  (c) => {
    const configured = config.signalKey;
    if (!configured) return c.json({ error: 'not found' }, 404);
    const presented = c.req.header('x-signal-key');
    if (!presented || !isValidApiKey(presented, [configured])) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    if (isIngestRunning()) {
      return c.json({ started: false, alreadyRunning: true });
    }
    void runIngestPass().catch((err) => console.error('[signal] ingest failed', err));
    return c.json({ started: true, alreadyRunning: false });
  },
);

// ---------------------------------------------------------------------------
// GET/PUT /api/settings — PortalSettings (showRemoteImages), single row.
// ---------------------------------------------------------------------------
api.get(
  '/settings',
  describeRoute({
    operationId: 'getSettings',
    tags: ['Other'],
    summary: 'Read web UI settings',
    responses: {
      200: jsonResponse('Current settings.', PortalSettingsSchema),
      ...UNAUTHORIZED,
    },
  }),
  async (c) => {
    const rows = await db.select().from(settings).where(eq(settings.id, 1)).limit(1);
    const body: PortalSettings = {
      showRemoteImages: rows[0]?.showRemoteImages ?? false,
    };
    return c.json(body);
  },
);

api.put(
  '/settings',
  describeRoute({
    operationId: 'updateSettings',
    tags: ['Other'],
    summary: 'Update web UI settings',
    requestBody: jsonBody(PortalSettingsSchema),
    responses: {
      200: jsonResponse('The saved settings.', PortalSettingsSchema),
      ...BAD_BODY,
      ...UNAUTHORIZED,
    },
  }),
  async (c) => {
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    const parsed = PortalSettingsSchema.safeParse(payload);
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
    const { showRemoteImages } = parsed.data;
    await db
      .insert(settings)
      .values({ id: 1, showRemoteImages })
      .onConflictDoUpdate({ target: settings.id, set: { showRemoteImages } });
    const body: PortalSettings = { showRemoteImages };
    return c.json(body);
  },
);

// ---------------------------------------------------------------------------
// Block (拒收) / allow rules — CRUD over the block_rules table. They are applied
// at ingest time (ingestor.ts); adding a rule never changes archived mail.
// ---------------------------------------------------------------------------
type BlockRuleRow = typeof blockRules.$inferSelect;

function toBlockRule(r: BlockRuleRow): BlockRule {
  return {
    id: r.id,
    ruleType: r.ruleType as BlockRuleType,
    action: r.action as RuleAction,
    value: r.value,
    createdAt: r.createdAt.toISOString(),
  };
}

api.get(
  '/block-rules',
  describeRoute({
    operationId: 'listBlockRules',
    tags: ['Block rules'],
    summary: 'List block and allow rules',
    description: 'Newest first.',
    responses: {
      200: jsonResponse('All rules.', BlockRulesResponseSchema),
      ...UNAUTHORIZED,
    },
  }),
  async (c) => {
    const rows = await db.select().from(blockRules).orderBy(desc(blockRules.createdAt));
    const body: BlockRulesResponse = { rules: rows.map(toBlockRule) };
    return c.json(body);
  },
);

api.post(
  '/block-rules',
  describeRoute({
    operationId: 'createBlockRule',
    tags: ['Block rules'],
    summary: 'Block or allow a sender, or block a recipient address',
    description: `Applies to mail ingested from then on; archived mail is unchanged. Blocked mail is archived as spam. The most specific rule wins: sender address, then the longest sender domain, then recipient. An allow rule counts only for mail whose From domain passed DMARC. If the same ruleType and value exist with the other action, that rule switches to this one. ${RATE_LIMIT_NOTE}`,
    requestBody: jsonBody(CreateBlockRuleRequestSchema),
    responses: {
      201: jsonResponse('The created or switched rule.', BlockRuleSchema),
      400: errorResponse(
        'The body is not JSON (invalid_json), has missing or wrongly typed fields or allows a recipient (invalid_body), or value is not a valid address or domain (invalid_body, message "invalid rule value").',
      ),
      ...UNAUTHORIZED,
      409: errorResponse('The same rule already exists (duplicate_rule).'),
      ...RATE_LIMITED,
    },
  }),
  async (c) => {
    if (!mutationLimiter(clientKey(c))) return c.json({ error: 'rate_limited' }, 429);

    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    const parsed = CreateBlockRuleRequestSchema.safeParse(payload);
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
    const { ruleType, action, value } = parsed.data;

    const normalized = normalizeBlockValue(value);
    if (!isValidBlockValue(ruleType, normalized)) {
      return c.json({ error: 'invalid_body', message: 'invalid rule value' }, 400);
    }

    // A conflict with the other action switches that rule; with the same action
    // setWhere updates nothing and no row comes back.
    const saved = await db
      .insert(blockRules)
      .values({ ruleType, action, value: normalized })
      .onConflictDoUpdate({
        target: [blockRules.ruleType, blockRules.value],
        set: { action, createdAt: sql`now()` },
        setWhere: ne(blockRules.action, action),
      })
      .returning();
    if (saved.length === 0) return c.json({ error: 'duplicate_rule' }, 409);
    return c.json(toBlockRule(saved[0]), 201);
  },
);

api.delete(
  '/block-rules/:id',
  describeRoute({
    operationId: 'deleteBlockRule',
    parameters: ID_PARAMETER,
    tags: ['Block rules'],
    summary: 'Remove a rule',
    description: RATE_LIMIT_NOTE,
    responses: {
      204: { description: 'Removed.' },
      ...UNAUTHORIZED,
      ...NOT_FOUND,
      ...RATE_LIMITED,
    },
  }),
  async (c) => {
    if (!mutationLimiter(clientKey(c))) return c.json({ error: 'rate_limited' }, 429);
    const id = c.req.param('id');
    const deleted = await db
      .delete(blockRules)
      .where(eq(blockRules.id, id))
      .returning({ id: blockRules.id });
    if (deleted.length === 0) return c.json({ error: 'not_found' }, 404);
    return c.body(null, 204);
  },
);

app.route('/api', api);
app.get(
  '/api/openapi.json',
  describeRoute({
    operationId: 'getOpenApiDocument',
    tags: ['Other'],
    summary: 'This OpenAPI document',
    responses: {
      200: jsonResponse('OpenAPI 3.1 document generated from the routes.', z.looseObject({})),
      ...UNAUTHORIZED,
    },
  }),
  openAPIRouteHandler(app, openApiOptions()),
);

// ---------------------------------------------------------------------------
// Static SPA (production only) — guarded so dev without a build doesn't crash.
// ---------------------------------------------------------------------------
const DIST_DIR = fileURLToPath(new URL('../../../web/dist', import.meta.url));
const DIST_EXISTS = existsSync(path.join(DIST_DIR, 'index.html'));

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

if (DIST_EXISTS) {
  app.get('*', async (c, next) => {
    // Excluded by the decoded routing path (c.req.path), the one the API routes
    // matched on: an encoded /%761/x must not fall back to the SPA either.
    const routePath = c.req.path;
    if (
      routePath.startsWith('/api/') ||
      routePath === '/v1' ||
      routePath.startsWith('/v1/') ||
      routePath === '/healthz' ||
      routePath === '/readyz'
    ) {
      return next();
    }
    const pathname = new URL(c.req.url).pathname;
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    let filePath = path.resolve(DIST_DIR, `.${rel}`);
    // Contain traversal: only serve inside DIST_DIR, else fall back to the SPA.
    if (
      (filePath !== DIST_DIR && !filePath.startsWith(DIST_DIR + path.sep)) ||
      !existsSync(filePath) ||
      statSync(filePath).isDirectory()
    ) {
      filePath = path.join(DIST_DIR, 'index.html');
    }
    const body = await readFile(filePath);
    const type = CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    return c.body(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength), 200, {
      'Content-Type': type,
    });
  });
}

// Ensure the pool is referenced for lifecycle tooling / graceful shutdown.
export { pool };
