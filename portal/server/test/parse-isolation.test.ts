import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PARSE_WORKER_RESOURCE_LIMITS, parseInIsolation } from '../src/parse-isolation';
import { MAX_REPEATED_CID_BYTES } from '../src/sanitize';

const MAX_RSS_BYTES = 512 * 1024 * 1024;

function readPeakRssBytes(): number {
  try {
    const status = readFileSync('/proc/self/status', 'utf8');
    const match = /^VmHWM:\s+(\d+)\s+kB$/m.exec(status);
    if (match) return Number(match[1]) * 1024;
  } catch {
    // Non-Linux fallback.
  }
  return process.memoryUsage().rss;
}

describe('parseInIsolation', () => {
  it('parses a normal email', async () => {
    const raw = Buffer.from(
      'From: Alice <alice@example.com>\r\n' +
        'To: bob@example.com\r\n' +
        'Subject: Hello\r\n' +
        'MIME-Version: 1.0\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n\r\n' +
        'Hello world!\r\n',
    );

    const parsed = await parseInIsolation(raw, 15_000);
    expect(parsed.subject).toBe('Hello');
    expect(parsed.fromAddr).toBe('alice@example.com');
    expect(parsed.fromName).toBe('Alice');
    expect(parsed.textBody?.trim()).toBe('Hello world!');
  }, 20_000);

  it('rejects header-expansion MIME bomb with ERR_WORKER_OUT_OF_MEMORY while keeping parent RSS under 512 MiB', async () => {
    const partHeaders = 'X:a\r\n'.repeat(350_000);
    const part = `--b\r\n${partHeaders}\r\nok\r\n`;
    const rawMail = Buffer.from(
      'From: sender@example.com\r\n' +
        'To: inbox@example.com\r\n' +
        'Subject: test\r\n' +
        'MIME-Version: 1.0\r\n' +
        'Content-Type: multipart/mixed; boundary="b"\r\n\r\n' +
        `${part.repeat(12)}--b--\r\n`,
    );

    await expect(parseInIsolation(rawMail, 15_000)).rejects.toMatchObject({
      code: 'ERR_WORKER_OUT_OF_MEMORY',
    });

    const peakRss = readPeakRssBytes();
    expect(peakRss).toBeLessThan(MAX_RSS_BYTES);
  }, 30_000);

  it('parses a legitimate ~25 MiB binary attachment email under default resourceLimits', async () => {
    // 18.5 MiB binary payload base64-encodes to ~24.67 MiB (near the 26 MiB MAX_MAIL_BYTES cap).
    const payloadSize = Math.floor(18.5 * 1024 * 1024);
    const binaryPayload = Buffer.alloc(payloadSize, 0x42);
    const base64Body = binaryPayload.toString('base64');

    const rawMail = Buffer.from(
      'From: sender@example.com\r\n' +
        'To: inbox@example.com\r\n' +
        'Subject: Large attachment\r\n' +
        'MIME-Version: 1.0\r\n' +
        'Content-Type: multipart/mixed; boundary="att"\r\n\r\n' +
        '--att\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n\r\n' +
        'See attached binary.\r\n' +
        '--att\r\n' +
        'Content-Type: application/octet-stream\r\n' +
        'Content-Disposition: attachment; filename="blob.bin"\r\n' +
        'Content-Transfer-Encoding: base64\r\n\r\n' +
        `${base64Body}\r\n` +
        '--att--\r\n',
    );

    expect(rawMail.length).toBeGreaterThan(24 * 1024 * 1024);
    expect(rawMail.length).toBeLessThan(26 * 1024 * 1024);

    const parsed = await parseInIsolation(rawMail, 15_000, PARSE_WORKER_RESOURCE_LIMITS);
    expect(parsed.subject).toBe('Large attachment');
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0].filename).toBe('blob.bin');
    expect(parsed.attachments[0].content.length).toBe(payloadSize);
    expect(parsed.attachments[0].content[0]).toBe(0x42);
    expect(parsed.attachments[0].content[payloadSize - 1]).toBe(0x42);
    expect(parsed.htmlSanitized).toBeNull();
  }, 30_000);

  it('sanitizes HTML and inlines normal single-use cid images inside the isolated worker', async () => {
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const rawMail = Buffer.from(
      'From: sender@example.com\r\n' +
        'To: inbox@example.com\r\n' +
        'Subject: Inline logo\r\n' +
        'MIME-Version: 1.0\r\n' +
        'Content-Type: multipart/related; boundary="rel"\r\n\r\n' +
        '--rel\r\n' +
        'Content-Type: text/html; charset=utf-8\r\n\r\n' +
        '<p>Hello</p><script>alert(1)</script><img src="cid:logo" alt="logo">\r\n' +
        '--rel\r\n' +
        'Content-Type: image/png\r\n' +
        'Content-Disposition: inline; filename="logo.png"\r\n' +
        'Content-ID: <logo>\r\n' +
        'Content-Transfer-Encoding: base64\r\n\r\n' +
        `${pngBase64}\r\n` +
        '--rel--\r\n',
    );

    const parsed = await parseInIsolation(rawMail, 15_000);
    expect(parsed.htmlSanitized).not.toBeNull();
    expect(parsed.htmlSanitized).toContain('<p>Hello</p>');
    expect(parsed.htmlSanitized).not.toContain('script');
    expect(parsed.htmlSanitized).toContain(`data:image/png;base64,${pngBase64}`);
    expect(parsed.htmlSanitized).not.toContain('cid:logo');
  }, 20_000);

  it('bounds repeated cid: expansion inside the isolated worker while preserving the attachment', async () => {
    const inlinePayload = Buffer.alloc(64 * 1024, 0x41).toString('base64');
    const htmlPart = '<img src="cid:m">'.repeat(200);
    const rawMail = Buffer.from(
      'From: sender@example.com\r\n' +
        'To: inbox@example.com\r\n' +
        'Subject: CID amplification\r\n' +
        'MIME-Version: 1.0\r\n' +
        'Content-Type: multipart/related; boundary="cidbomb"\r\n\r\n' +
        '--cidbomb\r\n' +
        'Content-Type: text/html; charset=utf-8\r\n\r\n' +
        `${htmlPart}\r\n` +
        '--cidbomb\r\n' +
        'Content-Type: image/png\r\n' +
        'Content-Disposition: inline; filename="m.png"\r\n' +
        'Content-ID: <m>\r\n' +
        'Content-Transfer-Encoding: base64\r\n\r\n' +
        `${inlinePayload}\r\n` +
        '--cidbomb--\r\n',
    );

    const parsed = await parseInIsolation(rawMail, 15_000);
    expect(parsed.htmlSanitized).not.toBeNull();
    expect(Buffer.byteLength(parsed.htmlSanitized!, 'utf8')).toBeLessThanOrEqual(
      MAX_REPEATED_CID_BYTES + 128 * 1024,
    );
    expect(parsed.htmlSanitized).not.toContain('cid:m');
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0].content.length).toBe(64 * 1024);
  }, 20_000);

  it('keeps a legitimate 14 MB HTML table', async () => {
    const row = '<tr><td>Example</td><td>2026-01-01</td><td>123.00</td></tr>\r\n';
    const rawMail = Buffer.from(
      'From: sender@example.com\r\n' +
        'To: inbox@example.com\r\n' +
        'Subject: Report\r\n' +
        'MIME-Version: 1.0\r\n' +
        'Content-Type: text/html; charset=utf-8\r\n\r\n' +
        `<table>${row.repeat(230_000)}</table>`,
    );
    const parsed = await parseInIsolation(rawMail, 15_000);
    expect(parsed.htmlSanitized!.match(/<tr>/g)).toHaveLength(230_000);
  }, 30_000);
});
