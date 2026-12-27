/**
 * `parseInIsolation` — run MIME parsing inside a lazily spawned warm
 * `worker_thread` bounded by a per-message timeout and V8 resource limits.
 * Calls are serialized through an in-process FIFO queue so only one message is
 * in flight at a time. On timeout, worker error, or unexpected exit the active
 * worker is terminated immediately, only the active request rejects (so the
 * ingestor routes the offending object to `dead/` instead of hanging the loop,
 * sec-M2), and the next call lazily spawns a clean replacement worker. To keep
 * V8 heap usage bounded over long uptimes, the warm worker is recycled after a
 * fixed message count or an idle window using an unreferenced timer.
 */
import { type ResourceLimits, Worker } from 'node:worker_threads';
import type { ParsedAttachment, ParsedMail } from './parser';

const WORKER_URL = new URL('./parse-worker.ts', import.meta.url);

/** Default number of completed parses before recycling the warm worker. */
export const DEFAULT_MAX_MESSAGES = 500;

/** Default idle window (ms) before recycling an unused warm worker. */
export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000;

/**
 * Default V8 memory bounds for the parse worker so a memory-heavy MIME payload
 * fails inside the worker instead of OOM-killing the portal pod.
 */
export const DEFAULT_RESOURCE_LIMITS: Readonly<ResourceLimits> = {
  maxOldGenerationSizeMb: 256,
  maxYoungGenerationSizeMb: 64,
};

/**
 * Build the worker's execArgv so `.ts` workers and extensionless TS imports
 * resolve under `tsx`, Vitest, and plain `node`. On Node < 24.11.1, `tsx`'s
 * default `--import tsx` loader skips ESM hook registration when
 * `isMainThread` is false; bootstrapping via `tsx/esm/api`'s `register()`
 * ensures the worker thread always has TS resolution hooks active.
 */
function tsxExecArgv(): string[] {
  const argv = process.execArgv;
  const hasTsx = argv.some((a) => a.includes('tsx'));
  const apiUrl = import.meta.resolve('tsx/esm/api');
  const bootstrap =
    'data:text/javascript,' +
    encodeURIComponent(`import { register } from ${JSON.stringify(apiUrl)}; register();`);

  if (hasTsx) {
    const [major, minor, patch] = process.versions.node.split('.').map(Number);
    const tsxAutoRegistersInWorkers =
      major > 24 || (major === 24 && (minor > 11 || (minor === 11 && patch >= 1)));
    return tsxAutoRegistersInWorkers ? argv : [...argv, '--import', bootstrap];
  }
  return [...argv, '--import', bootstrap];
}

interface WorkerReply {
  ok: boolean;
  mail?: ParsedMail;
  error?: string;
}

interface QueuedTask {
  buf: Buffer;
  timeoutMs: number;
  resolve: (mail: ParsedMail) => void;
  reject: (err: Error) => void;
}

export interface ParseIsolationOptions {
  /** Worker entry URL (defaults to `./parse-worker.ts`). */
  workerUrl?: URL;
  /** Exec argv passed to spawned workers (defaults to inheriting/appending tsx). */
  execArgv?: string[];
  /** Recycle the warm worker after this many handled messages (default 500). */
  maxMessages?: number;
  /** Recycle the warm worker after this many ms idle (default 5 minutes). */
  idleTimeoutMs?: number;
  /** V8 resource limits applied to every spawned worker. */
  resourceLimits?: ResourceLimits;
}

export interface ParseWorkerStats {
  /** Whether a warm worker instance is currently alive. */
  active: boolean;
  /** Current worker's threadId, or null when no worker is running. */
  threadId: number | null;
  /** Total number of workers spawned by this controller. */
  spawnCount: number;
  /** Messages handled by the current worker since it was spawned. */
  handledByCurrentWorker: number;
  /** Total messages handled across all workers in this controller. */
  totalHandled: number;
}

export interface ParseIsolationController {
  /** Parse `buf` in an isolated worker, rejecting after `timeoutMs`. */
  parse(buf: Buffer, timeoutMs: number): Promise<ParsedMail>;
  /** Terminate any warm worker and reject pending tasks (shutdown / test teardown). */
  shutdown(): Promise<void>;
  /** Snapshot of worker lifecycle counters for observability and testing. */
  getStats(): ParseWorkerStats;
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
function reviveMail(mail: ParsedMail): ParsedMail {
  const attachments: ParsedAttachment[] = mail.attachments.map((a) => ({
    ...a,
    content: reviveBuffer(a.content),
  }));
  return { ...mail, attachments };
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Create a single-worker parse isolation controller. Exported so tests can
 * configure tight recycling thresholds or inject custom worker scripts without
 * mutating the shared singleton.
 */
export function createParseIsolation(
  options: ParseIsolationOptions = {},
): ParseIsolationController {
  const workerUrl = options.workerUrl ?? WORKER_URL;
  const maxMessages = options.maxMessages ?? DEFAULT_MAX_MESSAGES;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const resourceLimits: ResourceLimits = {
    ...DEFAULT_RESOURCE_LIMITS,
    ...options.resourceLimits,
  };

  let worker: Worker | null = null;
  let activeTask: { task: QueuedTask; timer: NodeJS.Timeout } | null = null;
  const queue: QueuedTask[] = [];
  let idleTimer: NodeJS.Timeout | null = null;
  let spawnCount = 0;
  let handledByCurrentWorker = 0;
  let totalHandled = 0;
  const terminating = new Set<Promise<void>>();

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const trackTermination = (w: Worker): Promise<void> => {
    const p = w
      .terminate()
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        terminating.delete(p);
      });
    terminating.add(p);
    return p;
  };

  const discardWorker = () => {
    clearIdleTimer();
    const w = worker;
    worker = null;
    handledByCurrentWorker = 0;
    if (w) {
      void trackTermination(w);
    }
  };

  const scheduleIdleRecycle = () => {
    clearIdleTimer();
    if (!worker || activeTask || queue.length > 0) return;
    // Allow clean process exit when the worker is sitting idle.
    worker.unref();
    if (idleTimeoutMs > 0 && Number.isFinite(idleTimeoutMs)) {
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (worker && !activeTask && queue.length === 0) {
          discardWorker();
        }
      }, idleTimeoutMs);
      idleTimer.unref();
    }
  };

  const failActiveAndDiscard = (err: Error) => {
    const current = activeTask;
    activeTask = null;
    if (current) {
      clearTimeout(current.timer);
    }
    discardWorker();
    if (current) {
      current.task.reject(err);
    }
    drain();
  };

  const ensureWorker = (): Worker => {
    if (worker) return worker;

    const w = new Worker(workerUrl, {
      execArgv: options.execArgv ?? tsxExecArgv(),
      resourceLimits,
    });
    worker = w;
    spawnCount++;
    handledByCurrentWorker = 0;

    w.on('message', (msg: WorkerReply) => {
      if (worker !== w) return;
      const current = activeTask;
      if (!current) return;
      activeTask = null;
      clearTimeout(current.timer);

      handledByCurrentWorker++;
      totalHandled++;

      if (maxMessages > 0 && Number.isFinite(maxMessages) && handledByCurrentWorker >= maxMessages) {
        discardWorker();
      } else if (queue.length === 0) {
        scheduleIdleRecycle();
      }

      if (msg.ok && msg.mail) {
        try {
          current.task.resolve(reviveMail(msg.mail));
        } catch (err) {
          current.task.reject(toError(err));
        }
      } else {
        current.task.reject(new Error(msg.error ?? 'parse failed'));
      }

      drain();
    });

    w.on('error', (err) => {
      if (worker !== w) return;
      failActiveAndDiscard(toError(err));
    });

    w.on('exit', (code) => {
      if (worker !== w) return;
      // Intentional terminations clear `worker` before calling `terminate()`,
      // so reaching this handler always means an unexpected worker exit.
      failActiveAndDiscard(new Error(`parse worker exited (${code})`));
    });

    return w;
  };

  const drain = () => {
    if (activeTask || queue.length === 0) return;

    clearIdleTimer();
    const task = queue.shift()!;

    const timer = setTimeout(() => {
      if (!activeTask || activeTask.task !== task) return;
      failActiveAndDiscard(new Error(`parse timeout after ${task.timeoutMs}ms`));
    }, task.timeoutMs);

    activeTask = { task, timer };

    try {
      const w = ensureWorker();
      w.ref();

      // Copy out of the (possibly pooled) Buffer into a standalone ArrayBuffer
      // we can transfer to the worker.
      const ab = new ArrayBuffer(task.buf.byteLength);
      new Uint8Array(ab).set(task.buf);
      w.postMessage(ab, [ab]);
    } catch (err) {
      failActiveAndDiscard(toError(err));
    }
  };

  const parse = (buf: Buffer, timeoutMs: number): Promise<ParsedMail> => {
    return new Promise<ParsedMail>((resolve, reject) => {
      queue.push({ buf, timeoutMs, resolve, reject });
      drain();
    });
  };

  const shutdown = async (): Promise<void> => {
    clearIdleTimer();
    const err = new Error('parse worker shut down');

    const current = activeTask;
    activeTask = null;
    if (current) {
      clearTimeout(current.timer);
    }

    const pending = queue.splice(0, queue.length);
    discardWorker();

    if (current) {
      current.task.reject(err);
    }
    for (const task of pending) {
      task.reject(err);
    }

    if (terminating.size > 0) {
      await Promise.all([...terminating]);
    }
  };

  const getStats = (): ParseWorkerStats => ({
    active: worker !== null,
    threadId: worker ? worker.threadId : null,
    spawnCount,
    handledByCurrentWorker,
    totalHandled,
  });

  return { parse, shutdown, getStats };
}

const defaultController = createParseIsolation();

/** Parse `buf` in an isolated warm worker, rejecting after `timeoutMs`. */
export function parseInIsolation(buf: Buffer, timeoutMs: number): Promise<ParsedMail> {
  return defaultController.parse(buf, timeoutMs);
}

/** Terminate the shared warm parse worker (graceful shutdown / test teardown). */
export function shutdownParseWorker(): Promise<void> {
  return defaultController.shutdown();
}

/** Read-only lifecycle stats for the shared warm parse worker. */
export function getParseWorkerStats(): ParseWorkerStats {
  return defaultController.getStats();
}
