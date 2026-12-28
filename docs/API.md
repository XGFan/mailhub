# MailHub REST API

MailHub generates two OpenAPI 3.1 documents from Hono routes and Zod schemas.
Agents and scripts use `GET /openapi.json` on the client listener. The web UI
backend keeps its own document at `GET /api/openapi.json` on the main listener.

## Client API (`/v1`)

Route the public `/v1/*` and `/openapi.json` paths to **CLIENT_PORT** (default
8788). The client listener has its own routes, so a path such as
`/v1/../api/mails` cannot reach the web backend. Set `PUBLIC_URL` to the public
base URL advertised in OpenAPI (default `http://localhost:8788`).
`GET /openapi.json` is public. `GET /v1/openapi.json` redirects there with 302.

Configure `CLIENT_API_KEYS=agent:<key1>,script:<key2>` with a unique name
for each caller. Malformed entries and duplicate names stop startup. Remove
an entry and restart to revoke access. With no configured keys the client
operations return 404. Ask the owner for a client key and send only its
secret as `Authorization: Bearer <key>`. A missing or invalid key returns
401. Web `API_KEYS` are independent.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/v1/mails` | List or search by `q` and `field` (to, from, subject or all) |
| GET | `/v1/mails/{id}` | Read bodies and attachment metadata |
| GET | `/v1/mails/{id}/raw` | Download the original .eml |
| GET | `/v1/attachments/{id}` | Download bytes using an attachment ID |
| PUT | `/v1/mails/{id}/favorite` | Send JSON `{"favorite":true}` to star or `{"favorite":false}` to unstar |

Settings, block rules, manual ingest and deletion stay on the web backend.
The client list defaults to newest first and excludes spam. Use
`sort=date-asc`, `include_spam=true` or `favorite=true` to adjust the results.
Set `limit` from 1 to 100 (default 20). Read `items` and, while `has_more` is
true, pass `next_cursor` as `cursor` with the same filters and sort order.
The final page has `next_cursor: null`. Only the web backend uses `page` and
`pageSize`.

```bash
curl -s http://localhost:8788/openapi.json
curl -s -H "Authorization: Bearer $CLIENT_KEY" \
  "http://localhost:8788/v1/mails?q=me%40example.org&field=to&limit=5"
```

For a verification code, check the recipient and sender on the newest matches,
then fetch the message and read `text_body` or `html_sanitized`. JSON uses
snake_case and UTC RFC 3339 timestamps (`sent_at`, `received_at`). Errors
contain `error` and `message`. Search and star updates each allow bursts of
30 per caller and refill at 10 per second. On 429 `rate_limited`, wait the
number of seconds in `Retry-After`.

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
- When `API_KEYS` is unset (the default), no key is required. Writes that a
  browser form could send (no body, or a non-JSON one) must then come from the
  web UI itself: scripts have to add `Sec-Fetch-Site: same-origin`, or get **403**.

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

## Spam and rules (拒收)

Whether a mail is spam (`isSpam`) is decided **at ingest time**: a matching rule
decides, otherwise [sender authentication](SECURITY.md#email-authentication-spfdkimdmarc)
does. Spam is archived like any other mail, left out of lists unless
`includeSpam` is set, and purged by the normal retention.
`PUT /api/mails/:id/spam` with `{"spam":true|false}` overrides the verdict of one
mail.

Rules match case-insensitively:

- `address` — the exact sender address (`alice@example.com`)
- `domain` — the sender domain and all of its subdomains (`example.com` matches
  `a@example.com` and `a@news.example.com`, but **not** `a@evilexample.com`)
- `recipient` — the exact address the mail was sent to (envelope recipient), for
  shutting off a leaked catch-all address. Block only.

The sender is the header `From:` address (the SMTP envelope sender when the header
is absent). Each rule has an `action`: `block` (default) archives the mail as spam,
`allow` exempts a sender from less specific block rules. The most specific matching
rule wins: `address`, then the longest `domain`, then `recipient`.

An `allow` rule counts only when the mail passed DMARC for the displayed From
domain; otherwise it is ignored, so a forged sender cannot use it.

A `ruleType` + `value` pair is either blocked or allowed: posting it with the other
action switches the existing rule, posting it unchanged answers 409
`duplicate_rule`.

Rules are **not retroactive**. The one exception is a UI convenience, not an API
behavior: adding a rule *from a message* in the web UI also moves that single
message to or out of spam. Starred mail is never moved to spam this way.

**Rolling back** to a version without `action` (before migration
`0003_rule_action`): delete all `allow` rules first. The old code ignores the
column, treats them as block rules and permanently deletes matching mail.
