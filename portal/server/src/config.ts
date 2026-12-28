import 'dotenv/config';

/**
 * Runtime configuration, read from the environment with sane defaults that
 * mirror .env.example. Secrets have no defaults and must be provided.
 */
export interface Config {
  /** HTTP port the portal API listens on. */
  port: number;
  /**
   * Port of the client listener, which serves `/v1/*` and `/openapi.json` (see clientApp in
   * api/index.ts); the tinyauth-free Ingress must point here, never at `port`.
   */
  clientPort: number;
  /** Postgres connection string (least-privilege role). */
  databaseUrl: string;
  /** R2 S3-compatible endpoint. */
  r2Endpoint: string;
  /** R2 S3 access key id. */
  r2AccessKeyId: string;
  /** R2 S3 secret access key. */
  r2SecretAccessKey: string;
  /** R2 bucket name that buffers raw MIME. */
  r2Bucket: string;
  /** Ingestor idle poll ceiling (ms) — the top of the adaptive backoff ladder. */
  pollIntervalMs: number;
  /** Directory where parsed attachment bytes are written. */
  attachmentDir: string;
  /** Reject any raw message larger than this many bytes. */
  maxMailBytes: number;
  /** Delete mails + attachment files older than this many days. */
  retentionDays: number;
  /**
   * Accepted API keys for the optional `/api/*` gate. Empty (unset) means the
   * gate is off and every request passes through — the backward-compatible
   * default. Parsed from the comma-separated `API_KEYS` env var.
   */
  apiKeys: string[];
  publicUrl: string;
  /**
   * Optional shared secret gating the Worker "new mail" nudge (`POST /api/signal`).
   * Empty (unset) hides that endpoint (404) — off by default, independent of
   * `apiKeys`. Read from `SIGNAL_KEY`.
   */
  signalKey: string;
  /**
   * Number of trusted reverse-proxy hops in front of the portal that append to
   * `X-Forwarded-For`. Default 0 means `X-Forwarded-For` is ignored and rate
   * limiting keys off the direct peer socket IP. Only positive integers (>= 1)
   * enable right-to-left `X-Forwarded-For` extraction.
   */
  trustedProxyHops: number;
}

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function posIntOrZero(name: string): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return 0;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 0;
}

function str(name: string, fallback = ''): string {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : raw;
}

/** Parse a comma-separated list, trimming each item and dropping empties. */
function arr(name: string): string[] {
  const raw = process.env[name];
  if (raw === undefined) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export const config: Config = {
  port: num('PORT', 8787),
  clientPort: num('CLIENT_PORT', 8788),
  databaseUrl: str('DATABASE_URL'),
  r2Endpoint: str('R2_ENDPOINT'),
  r2AccessKeyId: str('R2_ACCESS_KEY_ID'),
  r2SecretAccessKey: str('R2_SECRET_ACCESS_KEY'),
  r2Bucket: str('R2_BUCKET', 'mailhub-raw'),
  pollIntervalMs: num('POLL_INTERVAL_MS', 60_000),
  attachmentDir: str('ATTACHMENT_DIR', './data/attachments'),
  maxMailBytes: num('MAX_MAIL_BYTES', 27_262_976),
  retentionDays: num('RETENTION_DAYS', 7),
  apiKeys: arr('API_KEYS'),
  publicUrl: str('PUBLIC_URL', 'http://localhost:8788'),
  signalKey: str('SIGNAL_KEY'),
  trustedProxyHops: posIntOrZero('TRUSTED_PROXY_HOPS'),
};

// Guard against a silently-open misconfiguration: if API_KEYS carries something
// (e.g. `API_KEYS=","`) but nothing usable parses out of it, the operator likely
// intended to lock down /api/* yet it stays open. An unset/blank value is the
// intentional "off" case and stays quiet.
{
  const rawApiKeys = process.env.API_KEYS;
  if (rawApiKeys !== undefined && rawApiKeys.trim() !== '' && config.apiKeys.length === 0) {
    console.warn(
      '[config] API_KEYS is set but no valid keys parsed from it — the /api/* gate stays OPEN.',
    );
  }
}
