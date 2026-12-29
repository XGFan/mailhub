/**
 * OpenAPI generation for the portal REST API. The document served at
 * `GET /api/openapi.json` is generated from the routes by hono-openapi: paths
 * and methods come from the router, query parameters and body schemas from zod
 * schemas (the contract in @mailhub/shared, the query in search.ts). Each route
 * adds its summary and responses with `describeRoute()`; a route without one is
 * left out of the document, which test/openapi.test.ts catches.
 */
import { type DescribeRouteOptions, type GenerateSpecOptions, resolver } from 'hono-openapi';
import { z } from 'zod';
import { config } from '../config';

type Parameters = NonNullable<DescribeRouteOptions['parameters']>;

export const ErrorSchema = z
  .object({
    error: z.string().meta({
      description:
        'Machine-readable code, usually one of not_found, invalid_query, invalid_json, invalid_body, payload_too_large, rate_limited, unauthorized, duplicate_rule.',
    }),
    message: z.string().optional().meta({ description: 'Human-readable detail, when there is one.' }),
  })
  .meta({ id: 'Error' });

export const HealthSchema = z.object({ ok: z.literal(true) }).meta({ id: 'Health' });

export const ReadinessSchema = z
  .object({
    ok: z.boolean().meta({ description: 'Same as checks.db.' }),
    checks: z.object({
      db: z.boolean(),
      r2: z.boolean().meta({ description: 'Informational only; does not affect ok.' }),
    }),
  })
  .meta({ id: 'Readiness' });

/** A JSON response whose body is described by a zod schema. */
export function jsonResponse(description: string, schema: z.ZodType) {
  return { description, content: { 'application/json': { schema: resolver(schema) } } };
}

/** A required JSON request body described by a zod schema. */
export function jsonBody(schema: z.ZodType) {
  return { required: true, content: { 'application/json': { schema: resolver(schema) } } };
}

export const errorResponse = (description: string) => jsonResponse(description, ErrorSchema);

/**
 * Query parameters generated from a zod object schema (its input side), for
 * routes that parse their query by hand instead of through validator().
 */
export function queryParameters(schema: z.ZodObject): Parameters {
  const json = z.toJSONSchema(schema, { io: 'input' }) as {
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  return Object.entries(json.properties ?? {}).map(([name, { description, ...propSchema }]) => ({
    name,
    in: 'query',
    required: json.required?.includes(name) ?? false,
    ...(typeof description === 'string' ? { description } : {}),
    schema: propSchema,
  })) as Parameters;
}

/** The `:id` of /api/mails/:id and friends; replaces hono-openapi's untyped default. */
export const ID_PARAMETER: Parameters = [
  { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
];

// Responses shared by many routes, spread into each route's `responses`.
export const UNAUTHORIZED = {
  401: errorResponse('The request carries no valid API key (unauthorized).'),
};
/** The csrf() guard on `/api/*` writes, active only without API_KEYS. */
export const FORBIDDEN = {
  403: {
    description:
      'Only when the server sets no API_KEYS: a write without a JSON Content-Type that does not come from the web UI itself (plain text). Scripts add `Sec-Fetch-Site: same-origin`.',
    content: { 'text/plain': { schema: { type: 'string' } } },
  },
} as const;
export const NOT_FOUND = { 404: errorResponse('No such id (not_found).') };
export const RATE_LIMITED = { 429: errorResponse('Rate limited (rate_limited); retry shortly.') };
export const BAD_BODY = {
  400: errorResponse(
    'The body is not JSON (invalid_json) or has missing or wrongly typed fields (invalid_body).',
  ),
};
export const PAYLOAD_TOO_LARGE = {
  413: errorResponse('The request body exceeds the size limit (payload_too_large).'),
};

/** Raw .eml and attachment downloads. */
export const DOWNLOAD_RESPONSES = {
  200: {
    description: 'The file, always sent as a download (Content-Disposition: attachment).',
    content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
  },
  404: {
    description: 'Unknown id (JSON not_found), or the file is missing on disk (plain text).',
    content: {
      'application/json': { schema: resolver(ErrorSchema) },
      'text/plain': { schema: { type: 'string' } },
    },
  },
} as const;

/** Matches the `mutationLimiter` / `searchLimiter` token buckets in api/index.ts. */
export const RATE_LIMIT_NOTE = 'Rate limit: burst of 30, refilled at 10 per second.';

function overview(): string {
  const base = '/api';
  const auth = [
    "This is the web UI's backend; in production it sits behind the tinyauth login.",
    'Clients outside the cluster use the client API under `/v1` with a key instead.',
    'Here a key is needed only when the server sets `API_KEYS`: then every `/api/*`',
    'request (this document included) needs `X-API-Key: <key>` or',
    '`Authorization: Bearer <key>`, otherwise 401 `unauthorized`. `/healthz` and',
    '`/readyz` are always open. `POST /api/signal` has its own key and is meant for',
    'the Cloudflare Worker only.',
  ];
  return [
    'Personal email archive. Inbound mail for the catch-all domains is parsed into',
    'Postgres; this API searches and reads it, stars or deletes messages, manages',
    'spam state and block (拒收) / allow rules, and triggers ingest.',
    '',
    '## Authentication',
    ...auth,
    '',
    '## Conventions',
    '- IDs are UUIDs; timestamps are ISO 8601 strings in UTC.',
    '- Errors are JSON `{ "error": "<code>", "message"?: "<text>" }`, except that a download',
    '  whose file is gone 404s as plain text, a write refused with 403 is plain text and a',
    '  rate-limited runIngest returns its status body.',
    '- Without `API_KEYS`, writes that a browser form could send (no body, or a non-JSON one)',
    '  must come from the web UI itself: scripts add `Sec-Fetch-Site: same-origin`, or get 403.',
    '- Rate limits are per-client token buckets (client = first `X-Forwarded-For` hop).',
    '  On 429, wait about a second and retry.',
    '- Mail is deleted automatically `RETENTION_DAYS` (default 7) days after it is',
    '  received, unless it is starred.',
    '- `fromAddr`/`fromName` are the header `From:`; `toAddr` is the envelope',
    '  recipient, i.e. the address that actually received the mail.',
    '',
    '## Common tasks',
    '- Newest mail: `GET ' + base + '/mails`.',
    '- Mail sent to one address (e.g. to read a verification code):',
    '  `GET ' + base + '/mails?q=<address>&field=to`, then `GET ' + base + '/mails/{id}`',
    '  and read `textBody` (or `htmlSanitized` when it is null).',
    '- New mail normally appears within seconds. If it has not, call',
    '  `POST ' + base + '/ingest/run` (from a script, with `Sec-Fetch-Site: same-origin`),',
    '  wait a few seconds and list again.',
  ].join('\n');
}

const apiKeySchemes = {
  ApiKeyHeader: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
  BearerAuth: {
    type: 'http',
    scheme: 'bearer',
    description: 'The same API key, sent as a bearer token.',
  },
} as const;

export function openApiOptions(): Partial<GenerateSpecOptions> {
  const keyRequired = config.apiKeys.length > 0;
  return {
    documentation: {
      info: {
        title: 'MailHub Portal API',
        version: '1.0.0',
        description: overview(),
      },
      servers: [{ url: '/', description: 'The portal serving this document' }],
      security: keyRequired
        ? [{ ApiKeyHeader: [] }, { BearerAuth: [] }]
        : [{}, { ApiKeyHeader: [] }, { BearerAuth: [] }],
      tags: [
        { name: 'Mail', description: 'Search, read, star and delete archived mail.' },
        { name: 'Block rules', description: 'Senders and recipients whose mail goes to spam (拒收), and allowed senders.' },
        { name: 'Ingest', description: 'Pull pending mail from the R2 buffer now.' },
        { name: 'Other', description: 'Probes, settings and this document.' },
      ],
      components: {
        securitySchemes: { ...apiKeySchemes, SignalKey: { type: 'apiKey', in: 'header', name: 'X-Signal-Key' } },
      },
    },
    // Include /api/openapi.json despite its file extension.
    excludeStaticFile: false,
    // PortalSettings is both a request and a response body; keep it one component.
    ignoreClosedOutputs: true,
  };
}
