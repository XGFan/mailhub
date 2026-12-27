/**
 * Warm parse worker lifecycle tests (sec-M2 + worker reuse).
 *
 * Exercises both:
 *  - The real `parseInIsolation` singleton backed by `parse-worker.ts` + `postal-mime`
 *    (attachment Buffer revival, 20-message worker reuse, shutdown teardown).
 *  - Isolated `createParseIsolation` controllers with a lightweight fault-injecting
 *    worker script to deterministically verify FIFO queueing, timeout termination,
 *    crash/exit recovery, message-count recycling, and idle-timeout recycling.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createParseIsolation,
  getParseWorkerStats,
  parseInIsolation,
  shutdownParseWorker,
} from '../src/parse-isolation';

function makeSimpleEmail(index: number): Buffer {
  return Buffer.from(
    [
      `From: Alice <alice@example.com>`,
      `To: bob@example.com`,
      `Subject: Test email #${index}`,
      `Message-ID: <msg-${index}@example.com>`,
      `Date: Sat, 26 Dec 2026 12:00:00 +0000`,
      `Content-Type: text/plain; charset=utf-8`,
      ``,
      `Hello from message #${index}.`,
    ].join('\r\n'),
    'utf8',
  );
}

function makeEmailWithAttachment(): Buffer {
  const payload = Buffer.from('binary-attachment-bytes-\x00\x01\x02\xff', 'latin1');
  const b64 = payload.toString('base64');
  return Buffer.from(
    [
      'From: Sender <sender@example.com>',
      'To: rcpt@example.com',
      'Subject: With Attachment',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'See attached.',
      '--b1',
      'Content-Type: application/octet-stream; name="data.bin"',
      'Content-Disposition: attachment; filename="data.bin"',
      'Content-Transfer-Encoding: base64',
      '',
      b64,
      '--b1--',
    ].join('\r\n'),
    'utf8',
  );
}

/**
 * Fault-injecting test worker that speaks the exact same ArrayBuffer -> WorkerReply
 * protocol as `parse-worker.ts`, driven by simple command strings in the buffer:
 *  - `OK:<label>` or `DELAY:<ms>:<label>` -> replies with a valid ParsedMail
 *  - `HANG` -> never replies (exercises timeout termination)
 *  - `CRASH` -> throws an uncaught exception asynchronously (exercises `error` event)
 *  - `EXIT:<code>` -> calls `process.exit(code)` (exercises unexpected `exit` event)
 */
const FAULT_WORKER_SOURCE = `
import { parentPort, threadId } from 'node:worker_threads';

let seq = 0;

function makeReply(label) {
  seq += 1;
  return {
    ok: true,
    mail: {
      messageId: \`<\${seq}@thread-\${threadId}>\`,
      subject: \`\${label}#\${seq}\`,
      fromAddr: 'test@example.com',
      fromName: null,
      replyToAddr: null,
      replyToName: null,
      textBody: label,
      htmlRaw: null,
      date: null,
      attachments: [],
      authResultsHeader: null,
    },
  };
}

parentPort?.on('message', (ab) => {
  const cmd = Buffer.from(ab).toString('utf8');
  if (cmd === 'HANG') {
    return;
  }
  if (cmd === 'CRASH') {
    setImmediate(() => {
      throw new Error('simulated worker crash');
    });
    return;
  }
  if (cmd.startsWith('EXIT:')) {
    const code = Number(cmd.slice(5));
    process.exit(code);
  }
  if (cmd.startsWith('DELAY:')) {
    const [, msRaw, ...rest] = cmd.split(':');
    const ms = Number(msRaw);
    const label = rest.join(':');
    setTimeout(() => {
      parentPort.postMessage(makeReply(label));
    }, ms);
    return;
  }
  parentPort.postMessage(makeReply(cmd));
});
`;

describe('parseInIsolation — real parse-worker.ts', () => {
  afterAll(async () => {
    await shutdownParseWorker();
  });

  it('parses a MIME message and revives attachment content as a Node Buffer', async () => {
    const mail = await parseInIsolation(makeEmailWithAttachment(), 10_000);

    expect(mail.subject).toBe('With Attachment');
    expect(mail.fromAddr).toBe('sender@example.com');
    expect(mail.textBody?.trim()).toBe('See attached.');
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments[0].filename).toBe('data.bin');
    expect(Buffer.isBuffer(mail.attachments[0].content)).toBe(true);
    expect(mail.attachments[0].content.toString('latin1')).toBe(
      'binary-attachment-bytes-\x00\x01\x02\xff',
    );
  });

  it('reuses a single warm worker across 20 sequential valid emails', async () => {
    await shutdownParseWorker();
    const before = getParseWorkerStats();
    expect(before.active).toBe(false);

    let firstThreadId: number | null = null;
    for (let i = 1; i <= 20; i++) {
      const mail = await parseInIsolation(makeSimpleEmail(i), 10_000);
      expect(mail.subject).toBe(`Test email #${i}`);

      const stats = getParseWorkerStats();
      expect(stats.active).toBe(true);
      if (firstThreadId === null) {
        firstThreadId = stats.threadId;
      } else {
        expect(stats.threadId).toBe(firstThreadId);
      }
    }

    const after = getParseWorkerStats();
    expect(after.spawnCount).toBe(before.spawnCount + 1);
    expect(after.handledByCurrentWorker).toBe(20);
    expect(firstThreadId).not.toBeNull();
  });

  it('terminates cleanly on shutdownParseWorker and respawns on demand', async () => {
    await shutdownParseWorker();
    expect(getParseWorkerStats().active).toBe(false);

    const mail = await parseInIsolation(makeSimpleEmail(99), 10_000);
    expect(mail.subject).toBe('Test email #99');
    expect(getParseWorkerStats().active).toBe(true);

    await shutdownParseWorker();
    expect(getParseWorkerStats().active).toBe(false);
  });
});

describe('createParseIsolation — lifecycle, queueing, and fault recovery', () => {
  let tmpDir: string;
  let faultWorkerUrl: URL;

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'mailhub-parse-worker-test-'));
    const scriptPath = path.join(tmpDir, 'fault-worker.mjs');
    await writeFile(scriptPath, FAULT_WORKER_SOURCE, 'utf8');
    faultWorkerUrl = pathToFileURL(scriptPath);
  });

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('serializes concurrent calls in FIFO order without mixing replies', async () => {
    const ctrl = createParseIsolation({
      workerUrl: faultWorkerUrl,
      execArgv: [],
    });

    try {
      const [r1, r2, r3] = await Promise.all([
        ctrl.parse(Buffer.from('DELAY:40:first'), 2_000),
        ctrl.parse(Buffer.from('DELAY:5:second'), 2_000),
        ctrl.parse(Buffer.from('OK:third'), 2_000),
      ]);

      expect(r1.subject).toBe('first#1');
      expect(r2.subject).toBe('second#2');
      expect(r3.subject).toBe('OK:third#3');

      const stats = ctrl.getStats();
      expect(stats.spawnCount).toBe(1);
      expect(stats.handledByCurrentWorker).toBe(3);
    } finally {
      await ctrl.shutdown();
    }
  });

  it('terminates on timeout, rejects only the hanging call, and recovers on the next message', async () => {
    const ctrl = createParseIsolation({
      workerUrl: faultWorkerUrl,
      execArgv: [],
    });

    try {
      const warm = await ctrl.parse(Buffer.from('OK:warmup'), 2_000);
      expect(warm.subject).toBe('OK:warmup#1');
      const initialThreadId = ctrl.getStats().threadId;

      const hangPromise = ctrl.parse(Buffer.from('HANG'), 80);
      const nextPromise = ctrl.parse(Buffer.from('OK:after-timeout'), 2_000);

      await expect(hangPromise).rejects.toThrow('parse timeout after 80ms');

      const recovered = await nextPromise;
      expect(recovered.subject).toBe('OK:after-timeout#1');

      const stats = ctrl.getStats();
      expect(stats.spawnCount).toBe(2);
      expect(stats.threadId).not.toBe(initialThreadId);
    } finally {
      await ctrl.shutdown();
    }
  });

  it('recovers automatically after a worker uncaught error without failing queued calls', async () => {
    const ctrl = createParseIsolation({
      workerUrl: faultWorkerUrl,
      execArgv: [],
    });

    try {
      const crashPromise = ctrl.parse(Buffer.from('CRASH'), 2_000);
      const nextPromise = ctrl.parse(Buffer.from('OK:after-crash'), 2_000);

      await expect(crashPromise).rejects.toThrow('simulated worker crash');

      const recovered = await nextPromise;
      expect(recovered.subject).toBe('OK:after-crash#1');
      expect(ctrl.getStats().spawnCount).toBe(2);
    } finally {
      await ctrl.shutdown();
    }
  });

  it('recovers automatically after an unexpected worker exit (non-zero and zero)', async () => {
    const ctrl = createParseIsolation({
      workerUrl: faultWorkerUrl,
      execArgv: [],
    });

    try {
      await expect(ctrl.parse(Buffer.from('EXIT:42'), 2_000)).rejects.toThrow(
        'parse worker exited (42)',
      );
      const afterNonZero = await ctrl.parse(Buffer.from('OK:after-42'), 2_000);
      expect(afterNonZero.subject).toBe('OK:after-42#1');

      await expect(ctrl.parse(Buffer.from('EXIT:0'), 2_000)).rejects.toThrow(
        'parse worker exited (0)',
      );
      const afterZero = await ctrl.parse(Buffer.from('OK:after-0'), 2_000);
      expect(afterZero.subject).toBe('OK:after-0#1');

      // Worker #1 exited on EXIT:42; worker #2 handled OK:after-42 and was
      // reused for EXIT:0; worker #3 handled OK:after-0.
      expect(ctrl.getStats().spawnCount).toBe(3);
    } finally {
      await ctrl.shutdown();
    }
  });

  it('recycles the warm worker cleanly after reaching maxMessages', async () => {
    const ctrl = createParseIsolation({
      workerUrl: faultWorkerUrl,
      execArgv: [],
      maxMessages: 3,
    });

    try {
      await ctrl.parse(Buffer.from('OK:m1'), 2_000);
      const firstThreadId = ctrl.getStats().threadId;
      await ctrl.parse(Buffer.from('OK:m2'), 2_000);
      expect(ctrl.getStats().threadId).toBe(firstThreadId);
      expect(ctrl.getStats().spawnCount).toBe(1);

      // 3rd message hits maxMessages -> worker is recycled immediately after reply.
      await ctrl.parse(Buffer.from('OK:m3'), 2_000);
      expect(ctrl.getStats().active).toBe(false);
      expect(ctrl.getStats().spawnCount).toBe(1);

      // 4th message lazily spawns a fresh worker.
      const m4 = await ctrl.parse(Buffer.from('OK:m4'), 2_000);
      expect(m4.subject).toBe('OK:m4#1');
      expect(ctrl.getStats().active).toBe(true);
      expect(ctrl.getStats().spawnCount).toBe(2);
      expect(ctrl.getStats().threadId).not.toBe(firstThreadId);
    } finally {
      await ctrl.shutdown();
    }
  });

  it('recycles the warm worker after the idle timeout and respawns on demand', async () => {
    const ctrl = createParseIsolation({
      workerUrl: faultWorkerUrl,
      execArgv: [],
      idleTimeoutMs: 60,
    });

    try {
      await ctrl.parse(Buffer.from('OK:before-idle'), 2_000);
      const firstThreadId = ctrl.getStats().threadId;
      expect(ctrl.getStats().active).toBe(true);
      expect(ctrl.getStats().spawnCount).toBe(1);

      await new Promise((r) => setTimeout(r, 140));
      expect(ctrl.getStats().active).toBe(false);

      const afterIdle = await ctrl.parse(Buffer.from('OK:after-idle'), 2_000);
      expect(afterIdle.subject).toBe('OK:after-idle#1');
      expect(ctrl.getStats().active).toBe(true);
      expect(ctrl.getStats().spawnCount).toBe(2);
      expect(ctrl.getStats().threadId).not.toBe(firstThreadId);
    } finally {
      await ctrl.shutdown();
    }
  });
});
