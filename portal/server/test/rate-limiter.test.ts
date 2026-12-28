import { serve } from '@hono/node-server';
import type { Context } from 'hono';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { app, clientKey } from '../src/api/index';
import { createRateLimiter } from '../src/api/middleware';
import { config } from '../src/config';
import { pool } from '../src/db/client';

const originalTrustedProxyHops = config.trustedProxyHops;
const originalApiKeys = [...config.apiKeys];

afterEach(() => {
  config.trustedProxyHops = originalTrustedProxyHops;
  config.apiKeys = [...originalApiKeys];
  vi.useRealTimers();
});

afterAll(async () => {
  // Background ingest passes started by POST /api/ingest/run may touch the pg pool.
  await pool.end().catch(() => {});
});

function fakeContext(opts: { remoteAddress?: string; xff?: string }): Context {
  return {
    env: opts.remoteAddress
      ? { incoming: { socket: { remoteAddress: opts.remoteAddress } } }
      : {},
    req: {
      header: (name: string) =>
        name.toLowerCase() === 'x-forwarded-for' ? opts.xff : undefined,
    },
  } as unknown as Context;
}

describe('createRateLimiter', () => {
  it('enforces burst capacity and refills over time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const allow = createRateLimiter(3, 1);
    expect(allow('k1')).toBe(true);
    expect(allow('k1')).toBe(true);
    expect(allow('k1')).toBe(true);
    expect(allow('k1')).toBe(false);

    vi.advanceTimersByTime(1000);
    expect(allow('k1')).toBe(true);
    expect(allow('k1')).toBe(false);
  });

  it('never exceeds maxBuckets under high key cardinality', () => {
    const maxBuckets = 16;
    const allow = createRateLimiter(3, 0.2, { maxBuckets });

    for (let i = 0; i < 200; i++) {
      expect(allow(`key-${i}`)).toBe(true);
      expect(allow.size).toBeLessThanOrEqual(maxBuckets);
    }
    expect(allow.size).toBe(maxBuckets);
  });

  it('evicts the least-recently-used key when full', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const allow = createRateLimiter(1, 0.01, { maxBuckets: 2, staleTtlMs: 60_000 });
    expect(allow('a')).toBe(true); // a exhausted
    expect(allow('b')).toBe(true); // b exhausted
    // Touch 'a' so 'b' becomes the least-recently-used entry.
    expect(allow('a')).toBe(false);
    // Inserting 'c' evicts 'b', keeping 'a' exhausted.
    expect(allow('c')).toBe(true);
    expect(allow.size).toBe(2);
    expect(allow('a')).toBe(false);
    // 'b' was evicted, so accessing it again allocates a fresh bucket (evicting 'c').
    expect(allow('b')).toBe(true);
  });

  it('prunes stale buckets once staleTtlMs has elapsed', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const allow = createRateLimiter(3, 1, { maxBuckets: 100 }); // default staleTtlMs = 3000ms
    for (let i = 0; i < 10; i++) {
      expect(allow(`old-${i}`)).toBe(true);
    }
    expect(allow.size).toBe(10);

    vi.advanceTimersByTime(3000);
    expect(allow('fresh')).toBe(true);
    expect(allow.size).toBe(1);
  });
});

describe('clientKey', () => {
  it('keys off peer socket IP and ignores X-Forwarded-For by default', () => {
    config.trustedProxyHops = 0;
    expect(
      clientKey(fakeContext({ remoteAddress: '10.0.0.5', xff: '198.51.100.1' })),
    ).toBe('10.0.0.5');
  });

  it('falls back to "local" when socket info is unavailable (unit-test app.request)', () => {
    config.trustedProxyHops = 0;
    expect(clientKey(fakeContext({ xff: '198.51.100.1' }))).toBe('local');
  });

  it('ignores X-Forwarded-For when trustedProxyHops is negative or non-integer', () => {
    for (const invalid of [-1, 0, 1.5, Number.NaN]) {
      config.trustedProxyHops = invalid;
      expect(
        clientKey(fakeContext({ remoteAddress: '10.0.0.9', xff: '198.51.100.1' })),
      ).toBe('10.0.0.9');
    }
  });

  it('extracts the rightmost untrusted hop when trustedProxyHops >= 1', () => {
    config.trustedProxyHops = 1;
    expect(
      clientKey(
        fakeContext({
          remoteAddress: '10.0.0.2',
          xff: '198.51.100.2, 198.51.100.1',
        }),
      ),
    ).toBe('198.51.100.1');

    config.trustedProxyHops = 2;
    expect(
      clientKey(
        fakeContext({
          remoteAddress: '10.0.0.2',
          xff: '198.51.100.99, 203.0.113.5, 10.0.0.1',
        }),
      ),
    ).toBe('203.0.113.5');
  });

  it('normalizes valid IPv6 entries and rejects invalid syntax or insufficient hops', () => {
    config.trustedProxyHops = 1;
    expect(
      clientKey(fakeContext({ remoteAddress: '10.0.0.2', xff: '2001:DB8::1' })),
    ).toBe('2001:db8::1');

    // Invalid IP, trailing comma, oversized spoofed string -> fall back to peer IP.
    for (const badXff of [
      'not-an-ip',
      '198.51.100.1,',
      '198.51.100.1:8080',
      'a'.repeat(10_000),
      `${'1.1.1.1,'.repeat(500)}invalid`,
    ]) {
      expect(
        clientKey(fakeContext({ remoteAddress: '10.0.0.2', xff: badXff })),
      ).toBe('10.0.0.2');
    }

    // Fewer hops than trustedProxyHops -> fall back to peer IP.
    config.trustedProxyHops = 2;
    expect(
      clientKey(fakeContext({ remoteAddress: '10.0.0.2', xff: '198.51.100.1' })),
    ).toBe('10.0.0.2');
    expect(
      clientKey(fakeContext({ remoteAddress: '10.0.0.2', xff: ',198.51.100.1' })),
    ).toBe('10.0.0.2');
  });
});

describe('HTTP rate limiting with live TCP socket', () => {
  it('blocks spoofed leftmost X-Forwarded-For when TRUSTED_PROXY_HOPS=1 and ignores XFF when unset', async () => {
    config.apiKeys = [];
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once('listening', () => resolve());
    });
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/api/ingest/run`;

    try {
      // Scenario A: TRUSTED_PROXY_HOPS = 1 — rightmost hop is authoritative.
      config.trustedProxyHops = 1;
      const statusesWithProxy: number[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Sec-Fetch-Site': 'same-origin',
            'X-Forwarded-For': '198.51.100.1',
          },
        });
        statusesWithProxy.push(res.status);
      }
      expect(statusesWithProxy).toEqual([200, 200, 200, 429]);

      // Spoofing leftmost XFF entries while rightmost peer stays 198.51.100.1 must still 429.
      for (let i = 2; i <= 6; i++) {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Sec-Fetch-Site': 'same-origin',
            'X-Forwarded-For': `198.51.100.${i}, 198.51.100.1`,
          },
        });
        expect(res.status).toBe(429);
      }

      // Scenario B: TRUSTED_PROXY_HOPS unset (0) — rotating XFF from same TCP peer still 429s.
      config.trustedProxyHops = 0;
      const statusesDefault: number[] = [];
      for (let i = 1; i <= 5; i++) {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Sec-Fetch-Site': 'same-origin',
            'X-Forwarded-For': `203.0.113.${i}`,
          },
        });
        statusesDefault.push(res.status);
      }
      expect(statusesDefault).toEqual([200, 200, 200, 429, 429]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
