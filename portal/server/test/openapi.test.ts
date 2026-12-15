/**
 * The OpenAPI documents are generated from describeRoute() on each route, and a
 * route without one silently drops out of them. This guards that: every route
 * the app registers under a prefix must appear in that prefix's document, and
 * nothing else. DB-free — no handler's DB path runs.
 */
import { generateSpecs } from 'hono-openapi';
import { inspectRoutes } from 'hono/dev';
import { afterEach, describe, expect, it } from 'vitest';
import { app } from '../src/api/index';
import { openApiOptions } from '../src/api/openapi';
import { config } from '../src/config';

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options']);
const originalClientKeys = [...config.clientApiKeys];

afterEach(() => {
  config.clientApiKeys = [...originalClientKeys];
});

/**
 * "METHOD /path/{param}" for every concrete route under `base` (for /api also
 * the probes at the root). Not filtered on isMiddleware: Hono flags any two-argument handler
 * as middleware, so a real route written as (c, next) => … would slip through.
 * Gates from use() register as ALL, and the SPA fallback is GET * (or /*).
 */
function servedRoutes(base: '/api' | '/v1'): string[] {
  const routes = inspectRoutes(app)
    .filter((r) => r.method !== 'ALL' && r.path !== '*' && r.path !== '/*')
    .filter((r) => (base === '/v1') === r.path.startsWith('/v1/'))
    .map((r) => `${r.method} ${r.path.replace(/:(\w+)/g, '{$1}')}`);
  return [...new Set(routes)].sort();
}

function documentedRoutes(paths: Record<string, object>): string[] {
  return Object.entries(paths)
    .flatMap(([path, item]) =>
      Object.keys(item)
        .filter((key) => HTTP_METHODS.has(key))
        .map((method) => `${method.toUpperCase()} ${path}`),
    )
    .sort();
}

describe.each(['/api', '/v1'] as const)('generated OpenAPI document for %s', (base) => {
  it('documents exactly the routes the server registers there', async () => {
    const spec = await generateSpecs(app, openApiOptions(base));
    expect(servedRoutes(base).length).toBeGreaterThan(2);
    expect(documentedRoutes(spec.paths ?? {})).toEqual(servedRoutes(base));
  });
});

describe('serving the documents', () => {
  it('serves /api/openapi.json', async () => {
    const res = await app.request('/api/openapi.json');
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { openapi: string; paths: Record<string, object> };
    expect(spec.openapi).toBe('3.1.0');
    expect(documentedRoutes(spec.paths)).toEqual(servedRoutes('/api'));
  });

  it('serves /v1/openapi.json to a client key, declaring the key required', async () => {
    config.clientApiKeys = ['client-key'];
    const res = await app.request('/v1/openapi.json', { headers: { 'X-API-Key': 'client-key' } });
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { security: object[]; paths: Record<string, object> };
    expect(spec.security).toEqual([{ ApiKeyHeader: [] }, { BearerAuth: [] }]);
    expect(documentedRoutes(spec.paths)).toEqual(servedRoutes('/v1'));
  });
});
