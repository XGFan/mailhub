import { describe, expect, it } from 'vitest';
import {
  buildCidMap,
  buildSnippet,
  isSpamFromAuth,
  receivedAtFromKey,
  trustedAuthResults,
  verifiedFromDomain,
} from '../src/ingest-helpers';
import { parseRaw, type ParsedAttachment } from '../src/parser';

describe('receivedAtFromKey', () => {
  it('derives the time from the key epoch prefix', () => {
    const key = 'inbox/1700000000000-3f2a.eml';
    expect(receivedAtFromKey(key).getTime()).toBe(1700000000000);
  });

  it('falls back to now() for an unparseable key', () => {
    const fixed = 1234;
    expect(receivedAtFromKey('inbox/not-an-epoch.eml', () => fixed).getTime()).toBe(fixed);
  });
});

/** Header shapes as Cloudflare writes them (addresses replaced). */
const CF = 'mx.cloudflare.net; ';
const SPF_PASS =
  'spf=none (mx.cloudflare.net: no SPF records found for postmaster@out.esp.com) smtp.helo=out.esp.com; ' +
  'spf=pass (mx.cloudflare.net: domain of b@send.a.com designates 192.0.2.1 as permitted sender) smtp.mailfrom=b@send.a.com; ' +
  'arc=none smtp.remote-ip=192.0.2.1';
const PASSING = `${CF}dkim=pass header.d=a.com header.s=x header.b=q1/+= dkim=pass header.d=esp.com header.s=y header.b=zz dmarc=pass header.from=a.com policy.dmarc=quarantine; ${SPF_PASS}`;
const FORGED = `${CF}dmarc=fail (policy not aligned) header.from=gmail.com policy.dmarc=none; spf=none (mx.cloudflare.net: no SPF records found for x@[192.0.2.1]) smtp.mailfrom=x@[192.0.2.1]; arc=none`;

const spam = (header: string | null) => isSpamFromAuth(trustedAuthResults(header));
const verified = (header: string | null) => verifiedFromDomain(trustedAuthResults(header));

describe('sender authentication verdict', () => {
  it('reads real Cloudflare headers', () => {
    expect(spam(PASSING)).toBe(false);
    expect(verified(PASSING)).toBe('a.com');
    expect(spam(FORGED)).toBe(true);
    expect(verified(FORGED)).toBeNull();
  });

  it('a DMARC pass outweighs single SPF or DKIM failures (forwarded mail)', () => {
    expect(
      spam(`${CF}dkim=pass header.d=a.com dkim=fail header.d=list.org dmarc=pass header.from=a.com policy.dmarc=none; spf=softfail smtp.mailfrom=b@a.com`),
    ).toBe(false);
  });

  it('without a DMARC verdict, is spam only when neither SPF nor DKIM passed', () => {
    expect(spam(`${CF}dmarc=none header.from=a.com; spf=fail smtp.mailfrom=b@a.com`)).toBe(true);
    expect(spam(`${CF}spf=none smtp.mailfrom=b@a.com`)).toBe(true);
    expect(spam(`${CF}dkim=pass header.d=a.com; spf=softfail smtp.mailfrom=b@a.com`)).toBe(false);
    expect(spam(`${CF}dkim=fail header.d=a.com; spf=pass smtp.mailfrom=b@a.com`)).toBe(false);
  });

  it('does not hide mail when there is no verdict or a temporary error', () => {
    expect(spam(null)).toBe(false);
    expect(spam(`${CF}arc=none`)).toBe(false);
    expect(spam(`${CF}dmarc=temperror header.from=a.com; spf=temperror smtp.mailfrom=b@a.com`)).toBe(false);
  });

  it('trusts only the top-most header, and only from Cloudflare', () => {
    expect(spam(`${FORGED}\n${PASSING}`)).toBe(true);
    expect(verified(`${FORGED}\n${PASSING}`)).toBeNull();
    expect(spam(`${PASSING}\nmx.other.net; dmarc=fail header.from=a.com`)).toBe(false);
    expect(spam('mx.other.net; dmarc=fail header.from=a.com')).toBe(false);
    expect(verified(`mx.other.net; dmarc=pass header.from=a.com\n${PASSING}`)).toBeNull();
  });

  it('does not mistake an envelope address for a result', () => {
    const from = (addr: string) => `(domain of ${addr} designates 192.0.2.1) smtp.mailfrom=${addr}`;
    const ok = `${CF}dkim=pass header.d=a.com dmarc=pass header.from=a.com; spf=pass ${from('dmarc=fail+reports@a.com')}`;
    expect(spam(ok)).toBe(false);
    expect(verified(ok)).toBe('a.com');
    expect(spam(`${CF}spf=none ${from('spf=pass@a.com')}`)).toBe(true);
  });

  it('sender-controlled text can neither hide a DMARC fail nor fake a verified domain', () => {
    const FAIL = 'dmarc=fail (policy not aligned) header.from=victim.com policy.dmarc=reject';
    const spf = (text: string) => `spf=pass (mx.cloudflare.net: domain of ${text} designates 192.0.2.1) smtp.mailfrom=${text}`;
    const fake = 'dmarc=pass header.from=victim.com';
    for (const header of [
      // Envelope sender whose quoted local part closes the comment, or a bare one.
      `${CF}${FAIL}; ${spf(`"a) ${fake} x"@evil.com`)}`,
      `${CF}${FAIL}; ${spf(`a) ${fake} x@evil.com`)}`,
      // DKIM selector opening a quote or comment in front of the real result.
      `${CF}dkim=pass header.d=evil.com header.s=x" header.b=a ${FAIL}; ${spf(`" ${fake} \\""@evil.com`)}`,
      `${CF}dkim=pass header.d=evil.com header.s=x( header.b=a ${FAIL}; ${spf('x@evil.com')}`,
    ]) {
      expect(spam(header)).toBe(true);
      expect(verified(header)).toBeNull();
    }
    // No real DMARC result at all: the only one is inside the echoed address.
    expect(verified(`${CF}${spf(`"a) ${fake} x"@evil.com`)}`)).toBeNull();
  });

  it('ignores passing or temperror tokens inside comments and quoted local-parts', async () => {
    for (const injected of ['spf=pass', 'dkim=pass', 'dmarc=pass', 'spf=temperror', 'dmarc=temperror']) {
      const local = `"marker ${injected} "@example.invalid`;
      const failHeader = `${CF}spf=fail (mx.cloudflare.net: domain of ${local} does not designate 192.0.2.1 as permitted sender) smtp.mailfrom=${local}; dkim=none`;
      const noneHeader = `${CF}spf=none (mx.cloudflare.net: no SPF records found for ${local}) smtp.mailfrom=${local}`;

      expect(spam(failHeader)).toBe(true);
      expect(spam(noneHeader)).toBe(true);
      expect(verified(failHeader)).toBeNull();

      // End-to-end through parseRaw -> trustedAuthResults -> isSpamFromAuth.
      const parsed = await parseRaw(
        Buffer.from(`Authentication-Results: ${failHeader}\r\nFrom: sender@example.invalid\r\n\r\nbody\r\n`),
      );
      expect(isSpamFromAuth(trustedAuthResults(parsed.authResultsHeader))).toBe(true);
    }
  });

  it('handles nested comments, escaped quotes/parens, and fails closed on malformed quoting', () => {
    // Nested RFC 5322 comments and escaped parens inside comments.
    expect(
      spam(`${CF}spf=fail (outer (inner spf=pass) still outer dkim=pass) smtp.mailfrom=a@example.invalid; dkim=none`),
    ).toBe(true);
    expect(
      spam(`${CF}spf=fail (escaped \\) spf=pass still in comment) smtp.mailfrom=a@example.invalid; dkim=none`),
    ).toBe(true);
    // Escaped quotes inside a quoted local-part.
    expect(
      spam(`${CF}spf=fail smtp.mailfrom="a\\" spf=pass \\"b"@example.invalid; dkim=none`),
    ).toBe(true);
    // Escaped backslash immediately before a closing quote still closes the quote cleanly.
    expect(
      spam(`${CF}spf=fail smtp.mailfrom="a\\\\"@example.invalid; dkim=pass header.d=a.com`),
    ).toBe(false);
    // Unclosed quote or comment fails closed as spam and refuses verifiedFromDomain.
    expect(spam(`${CF}dkim=pass header.d=evil.com header.s=x"`)).toBe(true);
    expect(verified(`${CF}dmarc=pass header.from=a.com; dkim=pass header.s=x"`)).toBeNull();
    expect(spam(`${CF}dkim=pass header.d=evil.com header.s=x(`)).toBe(true);
    expect(verified(`${CF}dmarc=pass header.from=a.com; dkim=pass header.s=x(`)).toBeNull();
    // Paired quotes in selectors cannot swallow a real dmarc=fail in between.
    expect(
      spam(
        `${CF}dkim=pass header.d=evil.com header.s=x" header.b=a dmarc=fail (policy not aligned) header.from=victim.com; dkim=pass header.d=evil.com header.s=y" header.b=b`,
      ),
    ).toBe(true);
  });
});

describe('buildSnippet', () => {
  it('collapses whitespace and truncates to the limit', () => {
    const s = buildSnippet('  hello \n\n world   again  ', null, 11);
    expect(s).toBe('hello world');
  });

  it('falls back to stripped HTML when text is empty', () => {
    expect(buildSnippet('', '<p>Hi <b>there</b></p>', 140)).toBe('Hi there');
  });

  it('does not leak <script>/<style> inner text into the fallback snippet', () => {
    const s = buildSnippet('', '<p>Hi</p><script>alert(1)</script><style>.x{}</style>', 140);
    expect(s).toBe('Hi');
  });

  it('preserves literal < in body text', () => {
    expect(buildSnippet(null, '<div>1 < 2</div><div>3 > 2</div>', 140)).toBe('1 < 2 3 > 2');
  });

  it('drops unclosed <style>/<script> blocks without leaking inner text', () => {
    expect(buildSnippet(null, '<p>Before</p><style>.a{color:red} leaked', 140)).toBe('Before');
    expect(buildSnippet(null, '<p>Before</p><SCRIPT>alert(1)', 140)).toBe('Before');
  });

  it('handles pathological unclosed tags and repeated < in linear time (< 200ms)', () => {
    const cases: Array<[string, string]> = [
      ['<style>'.repeat(40_000) + 'hello', ''],
      ['<style '.repeat(40_000), ''],
      ['<'.repeat(200_000), '<'.repeat(140)],
    ];

    for (const [html, expected] of cases) {
      const t0 = performance.now();
      expect(buildSnippet(null, html)).toBe(expected);
      expect(performance.now() - t0).toBeLessThan(200);
    }
  });
});

describe('buildCidMap', () => {
  it('maps inline content-ids to data: URIs', () => {
    const atts: ParsedAttachment[] = [
      {
        filename: 'logo.png',
        mimeType: 'image/png',
        content: Buffer.from([0xde, 0xad]),
        contentId: 'logo@x',
        disposition: 'inline',
      },
      {
        filename: 'doc.pdf',
        mimeType: 'application/pdf',
        content: Buffer.from([0x25]),
        contentId: null,
        disposition: 'attachment',
      },
    ];
    const map = buildCidMap(atts);
    expect(map['logo@x']).toBe(`data:image/png;base64,${Buffer.from([0xde, 0xad]).toString('base64')}`);
    expect(Object.keys(map)).toHaveLength(1);
  });
});
