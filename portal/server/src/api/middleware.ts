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

export interface RateLimiterOptions {
  /** Maximum number of distinct keys retained in memory. Default: 1024. */
  maxBuckets?: number;
  /**
   * Idle time (ms) after which a bucket is pruned. Defaults to the full-refill
   * duration (`ceil(capacity / refillPerSec) * 1000`), when a bucket is already
   * back at full capacity.
   */
  staleTtlMs?: number;
}

export interface RateLimiter {
  (key: string): boolean;
  readonly size: number;
}

export function createRateLimiter(
  capacity: number,
  refillPerSec: number,
  options?: RateLimiterOptions,
): RateLimiter {
  const maxBuckets = Math.max(1, Math.floor(options?.maxBuckets ?? 1024));
  const defaultStaleTtlMs =
    refillPerSec > 0 ? Math.ceil((capacity / refillPerSec) * 1000) : 60_000;
  const staleTtlMs = Math.max(0, options?.staleTtlMs ?? defaultStaleTtlMs);
  const buckets = new Map<string, { tokens: number; last: number }>();

  const allow = ((key: string): boolean => {
    const now = Date.now();

    // Map insertion order tracks recency (every hit re-inserts at the tail),
    // so stale entries sit at the front and can be pruned in O(1) amortized.
    for (const [oldKey, oldBucket] of buckets) {
      if (now - oldBucket.last >= staleTtlMs) {
        buckets.delete(oldKey);
      } else {
        break;
      }
    }

    let b = buckets.get(key);
    if (b) {
      // Refresh LRU position before updating tokens.
      buckets.delete(key);
      buckets.set(key, b);
      b.tokens = Math.min(capacity, b.tokens + (Math.max(0, now - b.last) / 1000) * refillPerSec);
      b.last = now;
    } else {
      // Evict least-recently-used entries so buckets.size never exceeds maxBuckets.
      while (buckets.size >= maxBuckets) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }
      b = { tokens: capacity, last: now };
      buckets.set(key, b);
    }

    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }) as RateLimiter;

  Object.defineProperty(allow, 'size', {
    get: () => buckets.size,
    enumerable: true,
  });

  return allow;
}
