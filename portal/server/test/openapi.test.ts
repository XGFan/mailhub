import { inspectRoutes } from 'hono/dev';
import { expect, it } from 'vitest';
import { app, clientApp } from '../src/api/index';
import { config } from '../src/config';

it('documents exactly the programmatic operations and their errors without requiring a key', async () => {
  const routes = inspectRoutes(clientApp)
    .filter(r => r.method !== 'ALL' && r.path !== '/openapi.json' && r.path !== '/v1/openapi.json')
    .map(r => `${r.method} ${r.path.replace(/:(\w+)/g, '{$1}')}`);
  const res = await clientApp.request('/openapi.json');
  expect(res.status).toBe(200);
  const spec = await res.json();
  expect(spec).toMatchObject({
    openapi: '3.1.0',
    info: { title: 'MailHub', version: '1', summary: expect.any(String),
      description: expect.stringContaining('Ask the owner for a client key') },
    servers: [{ url: config.publicUrl }],
    security: [{ BearerAuth: [] }],
    'x-conventions': 'joy-v1',
  });
  const documented = [];
  for (const path of Object.keys(spec.paths)) {
    for (const method of Object.keys(spec.paths[path])) {
      const op = spec.paths[path][method];
      documented.push(`${method.toUpperCase()} ${path}`);
      expect(op.operationId).toMatch(/^[a-z][A-Za-z]+$/);
      expect(op.summary).toBeTruthy();
      for (const status of [401, 404, 422, 500]) {
        expect(op.responses[status].content['application/json'].schema.$ref).toBe('#/components/schemas/Error');
      }
    }
  }
  expect(documented.sort()).toEqual([...new Set(routes)].sort());
  expect(documented).toHaveLength(5);
  expect(spec.components.schemas.Error.required).toContain('message');
  expect(spec.paths['/v1/mails'].get.parameters.map((p: { name: string }) => p.name))
    .toEqual(['cursor', 'limit', 'q', 'field', 'sort', 'include_spam', 'favorite']);
  expect(spec.paths['/v1/mails/{id}/raw'].get.responses[200].content['application/octet-stream'].schema)
    .toMatchObject({ type: 'string', format: 'binary' });
});

it('redirects the old document without a key', async () => {
  const res = await clientApp.request('/v1/openapi.json');
  expect(res.status).toBe(302);
  expect(res.headers.get('Location')).toBe('/openapi.json');
});

it('keeps the internal web document separate', async () => {
  const res = await app.request('/api/openapi.json');
  expect(res.status).toBe(200);
  const spec = await res.json();
  expect(spec.paths['/api/settings']).toBeDefined();
  expect(spec.paths['/v1/mails']).toBeUndefined();
});

it('documents 413 payload_too_large on all JSON-accepting routes', async () => {
  const clientSpec = await (await clientApp.request('/openapi.json')).json();
  expect(clientSpec.paths['/v1/mails/{id}/favorite'].put.responses['413']).toBeDefined();

  const portalSpec = await (await app.request('/api/openapi.json')).json();
  for (const [path, method] of [
    ['/api/mails/{id}/favorite', 'put'],
    ['/api/mails/{id}/spam', 'put'],
    ['/api/settings', 'put'],
    ['/api/block-rules', 'post'],
  ] as const) {
    expect(portalSpec.paths[path][method].responses['413'], `${method} ${path}`).toBeDefined();
  }
});

it('documents the plain-text 403 on every write behind the csrf guard', async () => {
  const keys = config.apiKeys;
  config.apiKeys = [];
  try {
    const { paths } = await (await app.request('/api/openapi.json')).json();
    for (const [path, operations] of Object.entries<Record<string, { responses: object }>>(paths)) {
      for (const [method, { responses }] of Object.entries(operations)) {
        const res = method === 'get' ? null : await app.request(path, { method: method.toUpperCase() });
        if (res?.status === 403) {
          expect(res.headers.get('Content-Type')).toMatch(/^text\/plain/);
          expect(responses, path).toHaveProperty(['403', 'content', 'text/plain']);
        } else {
          expect(responses, path).not.toHaveProperty('403');
        }
      }
    }
  } finally {
    config.apiKeys = keys;
  }
});
