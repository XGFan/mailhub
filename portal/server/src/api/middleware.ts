import type { Context, Env, MiddlewareHandler } from 'hono';

/** Maximum JSON request body size accepted on `/api/*` and `/v1/*` (16 KiB). */
export const MAX_JSON_BODY_BYTES = 16 * 1024;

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

export interface RateLimitOptions<E extends Env = Env> {
  capacity: number;
  refillPerSec: number;
  key: (c: Context<E>) => string;
  onLimit?: (c: Context<E>) => Response | Promise<Response>;
}

export function rateLimitMiddleware<E extends Env = Env>({
  capacity,
  refillPerSec,
  key,
  onLimit = (c) => c.json({ error: 'rate_limited' }, 429),
}: RateLimitOptions<E>): MiddlewareHandler<E> {
  const allow = createRateLimiter(capacity, refillPerSec);
  return async (c, next) => {
    if (!allow(key(c))) return onLimit(c);
    await next();
  };
}
