# MailHub REST API

The endpoint reference is **generated from the code**: the portal serves one
OpenAPI 3.1 document per API prefix — `GET /v1/openapi.json` for the
[client API](#client-api-v1) and `GET /api/openapi.json` for the web UI's
backend — built by [hono-openapi](https://github.com/rhinobase/hono-openapi)
from each route's `describeRoute()` and the zod schemas in `@mailhub/shared`
(the same schemas the server validates request bodies with). Hand it to an AI
agent, a client generator or Swagger UI:

```bash
# from anywhere: the client API, with a CLIENT_API_KEYS key
curl -s -H "X-API-Key: <key>" https://mail.test4x.com/v1/openapi.json
# from the LAN (tinyauth lets it through) or a local dev server
curl -s https://mail.test4x.com/api/openapi.json
curl -s http://localhost:8787/api/openapi.json
```

The document's `info.description` is written for agents: authentication,
conventions and the common tasks (e.g. reading a verification code sent to one
address). Every operation has an `operationId`, a summary, its parameters and
body schemas, and every response it can return.

**Changing the API:** add a `describeRoute()` to every new route
(`test/openapi.test.ts` fails for a route missing from the document), and change
request/response shapes in `shared/src/index.ts` — the web client's types, the
server's body validation and the document all follow from there.

This file keeps what a schema can't say: how to set up authentication, and the
behavior behind a few endpoints.

## Client API (`/v1`)

`/v1/*` serves the same routes as `/api/*` (all but the Worker's `/api/signal`)
for callers outside the cluster: AI agents, scripts, other services. It follows
the cluster's convention for client APIs: its own Ingress
(`mail.test4x.com/v1/`, priority 100) skips tinyauth, and the service checks the
key itself. Everything else on the host (`/`, `/api/*`) stays behind tinyauth.

That Ingress must target the **client port** (`CLIENT_PORT`, default 8788), not
the main one. Ingresses route on the raw path, while the server's URL parsing
resolves dot segments: on the main port a raw `/v1/../api/mails` (or
`/v1/%2e%2e/api/mails`) would be served as `/api/mails`, past tinyauth and the
key gate. The client port passes on only what is still `/v1/*` after parsing and
answers everything else 404.

- Keys come from `CLIENT_API_KEYS` (comma-separated), sent as `X-API-Key: <key>`
  or `Authorization: Bearer <key>` and compared timing-safe. A missing or wrong
  key gets 401 `unauthorized`.
- While `CLIENT_API_KEYS` is unset, every `/v1/*` path answers 404: a missing
  secret leaves the prefix closed, never open.
- Independent of `API_KEYS`: neither list opens the other prefix.

```bash
curl -s -H "X-API-Key: <key>" "https://mail.test4x.com/v1/mails?q=me@example.com&field=to"
```

## Authentication

This section is about `/api/*`, the web UI's backend; clients outside the
cluster use the [client API](#client-api-v1) instead.

By default the portal has **no authentication** (it relies on network isolation —
see [`SECURITY.md`](SECURITY.md)). Optionally, set the `API_KEYS` environment
variable (comma-separated list of accepted keys) to require an API key on every
`/api/*` request — useful for giving scripts and other clients programmatic
access:

```bash
# generate a key
openssl rand -hex 32
# server side
API_KEYS=<key1>,<key2>
```

Clients present the key via either header:

```bash
curl -H "X-API-Key: <key>" https://mail.test4x.com/api/mails
curl -H "Authorization: Bearer <key>" https://mail.test4x.com/api/mails
```

- `X-API-Key` is checked first; `Authorization` is consulted only when its
  scheme is `Bearer` (a forwarded `Authorization: Basic …` from an upstream
  proxy does not interfere with a valid `X-API-Key`).
- Missing/invalid key → **401** `{ "error": "unauthorized", ... }`.
- `/healthz`, `/readyz`, and the static web UI are always exempt. The OpenAPI
  document is under `/api/*`, so it needs the key too.
- The web UI itself can store a key client-side (Settings → API key,
  localStorage only) so it keeps working when `API_KEYS` is enforced.
- When `API_KEYS` is unset (the default), all endpoints behave exactly as
  before — no key is required.

All responses carry these security headers:
- `Content-Security-Policy: default-src 'self'; img-src 'self' data: https: http:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`
- `X-Frame-Options: DENY`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`

## Readiness (GET `/readyz`)

**`ok` reflects Postgres reachability only** — that is what determines whether
the pod can serve traffic. R2 is also probed (time-boxed to 800 ms) and reported
in `checks.r2` for observability, but it is **non-fatal**: R2 is an
at-least-once buffer the ingestor tolerates being briefly unavailable, so a
transient R2/network blip must not eject the pod from the Service. Gating
readiness on a cross-internet R2 round-trip also caused probe timeouts.

## New-mail signal (POST `/api/signal`)

Machine "new mail" nudge from the Cloudflare Email Worker (Path B). On each
inbound message the Worker best-effort POSTs here so the portal ingests within
~1s instead of waiting for the poll. It triggers the same debounced pass as
`POST /api/ingest/run` (the UI's "Fetch now").

It is gated by its **own** shared secret, presented as `X-Signal-Key: <key>` and
compared timing-safe against the `SIGNAL_KEY` env var. This gate is
**independent** of `API_KEYS` — enabling `API_KEYS` does not affect it, and vice
versa. With `SIGNAL_KEY` unset the endpoint answers 404. There is no IP rate
limit: the caller is authenticated and the work is debounced.

## Block rules (拒收)

Block rules drop matching inbound mail **at ingest time**: the raw object is
deleted from R2 without being parsed into the archive (no DB row, no files).
Rules are **not retroactive** — mail already archived stays until deleted or
purged. The one exception is a UI convenience, not an API behavior: when the web
UI blocks a sender/domain *from a message* (row menu or reading pane), it follows
the rule creation with a `DELETE /api/mails/:id` for that single message, so the
mail you blocked disappears. Starred mail is skipped (it is retention-exempt);
every other archived message from that sender is left alone.

Matching is against the header `From:` address (falling back to the
SMTP envelope sender when the header is absent), case-insensitively:

- `address` rule — exact full-address match (`alice@example.com`)
- `domain` rule — the domain and all of its subdomains (`example.com` matches
  `a@example.com` and `a@news.example.com`, but **not** `a@evilexample.com`)
