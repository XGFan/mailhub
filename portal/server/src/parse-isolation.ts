/**
 * `parseInIsolation` — run the MIME parse inside a worker_thread bounded by a
 * timeout and V8 memory `resourceLimits`. On timeout, OOM, or crash the worker
 * is terminated and the promise rejects, so the ingestor routes the offending
 * object to `dead/` instead of hanging or OOM-killing the portal (sec-M2).
 */
import { Worker, type ResourceLimits } from 'node:worker_threads';
import type { ParsedAttachment, ParsedMail } from './parser';

const WORKER_URL = new URL('./parse-worker.ts', import.meta.url);

/**
 * V8 heap limits for the parse worker. They cap the JS heap only: decoded bodies
 * and attachments live outside it, so a 17 MiB HTML body still peaks at about
 * 750 MiB for the whole process (much larger ones hit the cap and are rejected).
 * Keep the container memory limit at 1 GiB or more: at 512 MiB such a mail
 * OOM-kills the pod with or without these limits. At 192 MiB of old space a
 * 14 MiB table no longer fit, and hitting the cap sometimes aborted the whole
 * process instead of only the worker (5 of 25 runs; none at 256).
 */
export const PARSE_WORKER_RESOURCE_LIMITS: Readonly<ResourceLimits> = {
  maxOldGenerationSizeMb: 256,
  maxYoungGenerationSizeMb: 32,
  codeRangeSizeMb: 32,
};

/**
 * Build the worker's execArgv so it can load `.ts` modules (including
 * extensionless relative imports like `./parser`) under `tsx`, `vitest`, or
 * plain `node`. Note: `--import tsx` skips registration in non-main threads on
 * Node < 24.11, so we explicitly call `register()` from `tsx/esm/api`.
 */
function tsxExecArgv(): string[] {
  const apiUrl = import.meta.resolve('tsx/esm/api');
  const preload = `data:text/javascript,${encodeURIComponent(
    `import { register } from ${JSON.stringify(apiUrl)}; register();`,
  )}`;
  return ['--import', preload];
}

/** Parsed mail returned by the isolated worker, including sanitized HTML. */
export interface IsolatedParsedMail extends ParsedMail {
  htmlSanitized: string | null;
}

interface WorkerReply {
  ok: boolean;
  mail?: IsolatedParsedMail;
  error?: string;
}

function reviveBuffer(content: unknown): Buffer {
  if (Buffer.isBuffer(content)) return content;
  if (content instanceof Uint8Array) {
    return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  }
  if (content instanceof ArrayBuffer) return Buffer.from(content);
  return Buffer.from(content as ArrayBuffer);
}

/** Structured-clone turns the worker's Buffers into Uint8Arrays; revive them. */
function reviveMail(mail: IsolatedParsedMail): IsolatedParsedMail {
  const attachments: ParsedAttachment[] = mail.attachments.map((a) => ({
    ...a,
    content: reviveBuffer(a.content),
  }));
  return { ...mail, attachments };
}

/** Parse and sanitize `buf` in an isolated worker, rejecting on timeout or memory exhaustion. */
export function parseInIsolation(
  buf: Buffer,
  timeoutMs: number,
  resourceLimits: ResourceLimits = PARSE_WORKER_RESOURCE_LIMITS,
): Promise<IsolatedParsedMail> {
  return new Promise((resolve, reject) => {
    // Copy out of the (possibly pooled) Buffer into a standalone ArrayBuffer
    // we can transfer to the worker.
    const ab = buf.buffer.slice(
      buf.byteOffset,
      buf.byteOffset + buf.byteLength,
    ) as ArrayBuffer;
    const worker = new Worker(WORKER_URL, {
      execArgv: tsxExecArgv(),
      resourceLimits,
    });

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => {});
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new Error(`parse timeout after ${timeoutMs}ms`)));
    }, timeoutMs);

    worker.once('message', (msg: WorkerReply) => {
      finish(() => {
        if (msg.ok && msg.mail) resolve(reviveMail(msg.mail));
        else reject(new Error(msg.error ?? 'parse failed'));
      });
    });
    worker.once('error', (err) => finish(() => reject(err)));
    worker.once('exit', (code) => {
      if (code !== 0) finish(() => reject(new Error(`parse worker exited (${code})`)));
    });

    worker.postMessage(ab, [ab]);
  });
}
