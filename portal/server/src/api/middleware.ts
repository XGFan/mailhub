import type { MiddlewareHandler } from 'hono';

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  // NB: the reading-pane iframe uses `srcdoc`, and per the CSP spec a srcdoc
  // document INHERITS its parent's policy (intersected with its own <meta> CSP).
  // So this header must be permissive enough for `img-src` (inline `data:` cid
  // images + opt-in remote images) and `style-src` (the iframe's inline
  // reading-pane CSS) — otherwise `default-src 'self'` would block them and the
  // iframe's meta CSP could never act as the gate. The per-mail remote-image
  // gating still happens in that meta CSP (default `img-src data:` blocks remote
  // by intersection); scripts remain locked to `default-src 'self'` (no inline /
  // remote JS), so XSS defense is unchanged. The parent app only ever renders
  // first-party images itself; untrusted mail is confined to the sandboxed iframe.
  c.header(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: https: http:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  );
  c.header('X-Frame-Options', 'DENY');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
};

export function createRateLimiter(capacity: number, refillPerSec: number) {
  const buckets = new Map<string, { tokens: number; last: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    let b = buckets.get(key);
    if (!b) {
      b = { tokens: capacity, last: now };
      buckets.set(key, b);
    }
    b.tokens = Math.min(capacity, b.tokens + ((now - b.last) / 1000) * refillPerSec);
    b.last = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ALLOWED_FETCH_SITES = new Set(['same-origin', 'none']);
const MAIL_MUTATION_PATH_RE =
  /^\/api\/mails\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:favorite|spam)$/i;

function requiresJsonBody(method: string, path: string): boolean {
  if (method === 'POST' && path === '/api/block-rules') return true;
  if (method === 'PUT' && path === '/api/settings') return true;
  if (method === 'PUT' && MAIL_MUTATION_PATH_RE.test(path)) return true;
  return false;
}

function firstHeaderValue(value: string | undefined): string | undefined {
  const first = value?.split(',', 1)[0]?.trim();
  return first ? first : undefined;
}

function isOriginAllowed(
  originHeader: string,
  reqUrl: string,
  forwardedProto: string | undefined,
  forwardedHost: string | undefined,
  hostHeader: string | undefined,
): boolean {
  const trimmedOrigin = originHeader.trim();
  if (!trimmedOrigin || trimmedOrigin.endsWith('/')) return false;

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(trimmedOrigin);
  } catch {
    return false;
  }
  if (
    (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') ||
    parsedOrigin.pathname !== '/' ||
    parsedOrigin.search !== '' ||
    parsedOrigin.hash !== '' ||
    parsedOrigin.username !== '' ||
    parsedOrigin.password !== ''
  ) {
    return false;
  }

  let parsedReqUrl: URL;
  try {
    parsedReqUrl = new URL(reqUrl);
  } catch {
    return false;
  }

  const rawProto = firstHeaderValue(forwardedProto)?.toLowerCase();
  const expectedProto =
    rawProto === 'http' || rawProto === 'https'
      ? rawProto
      : parsedReqUrl.protocol.replace(/:$/, '').toLowerCase();

  const expectedHost =
    firstHeaderValue(forwardedHost) ?? firstHeaderValue(hostHeader) ?? parsedReqUrl.host;
  if (!expectedHost || /[\s/?#@]/.test(expectedHost)) return false;

  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(`${expectedProto}://${expectedHost}`).origin;
  } catch {
    return false;
  }

  return parsedOrigin.origin === expectedOrigin;
}

/**
 * Same-origin CSRF guard for `/api/*` state-changing requests.
 *
 * Enforces Fetch Metadata (`Sec-Fetch-Site`), `Origin` matching (with
 * reverse-proxy `X-Forwarded-Proto` / `X-Forwarded-Host` support), and
 * `Content-Type: application/json` on JSON-body endpoints. Requests omitting
 * both `Origin` and `Sec-Fetch-Site` (e.g. CLI/curl) pass the origin checks,
 * and `/api/signal` is exempt (gated by `X-Signal-Key`).
 */
export const csrfProtection: MiddlewareHandler = async (c, next) => {
  if (c.req.path === '/api/signal') return next();

  const method = c.req.method.toUpperCase();
  if (!STATE_CHANGING_METHODS.has(method)) return next();

  const secFetchSite = c.req.header('sec-fetch-site');
  if (secFetchSite !== undefined) {
    if (!ALLOWED_FETCH_SITES.has(secFetchSite.trim().toLowerCase())) {
      return c.json({ error: 'forbidden' }, 403);
    }
  }

  const origin = c.req.header('origin');
  if (origin !== undefined) {
    const ok = isOriginAllowed(
      origin,
      c.req.url,
      c.req.header('x-forwarded-proto'),
      c.req.header('x-forwarded-host'),
      c.req.header('host'),
    );
    if (!ok) {
      return c.json({ error: 'forbidden' }, 403);
    }
  }

  if (requiresJsonBody(method, c.req.path)) {
    const mediaType = c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
  }

  return next();
};
