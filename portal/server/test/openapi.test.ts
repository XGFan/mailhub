/**
 * The OpenAPI document is generated from describeRoute()/validator() on each
 * route, and a route without describeRoute() silently drops out of it. This
 * guards that: every route the app registers must appear in the generated
 * document, and nothing else. DB-free — no handler's DB path runs.
 */
import { generateSpecs } from 'hono-openapi';
import { inspectRoutes } from 'hono/dev';
import { describe, expect, it } from 'vitest';
import { app } from '../src/api/index';
import { openApiOptions } from '../src/api/openapi';

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options']);

/**
 * "METHOD /path/{param}" for every concrete route. Not filtered on isMiddleware:
 * Hono flags any two-argument handler as middleware, so a real route written as
 * (c, next) => … would slip through. Gates from app.use() register as ALL, and
 * the SPA fallback is GET * (or /*).
 */
function servedRoutes(): string[] {
  const routes = inspectRoutes(app)
    .filter((r) => r.method !== 'ALL' && r.path !== '*' && r.path !== '/*')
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

describe('generated OpenAPI document', () => {
  it('documents exactly the routes the server registers', async () => {
    const spec = await generateSpecs(app, openApiOptions);
    expect(servedRoutes().length).toBeGreaterThan(0);
    expect(documentedRoutes(spec.paths ?? {})).toEqual(servedRoutes());
  });

  it('is served at /api/openapi.json', async () => {
    const res = await app.request('/api/openapi.json');
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { openapi: string; paths: Record<string, object> };
    expect(spec.openapi).toBe('3.1.0');
    expect(documentedRoutes(spec.paths)).toEqual(servedRoutes());
  });
});
