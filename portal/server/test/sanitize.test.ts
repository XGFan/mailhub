import { describe, expect, it } from 'vitest';
import { buildCidMap } from '../src/ingest-helpers';
import { parseRaw } from '../src/parser';
import {
  DEFAULT_MAX_CID_EXPANSION_BYTES,
  sanitizeMailHtml,
} from '../src/sanitize';

describe('sanitizeMailHtml', () => {
  it('drops <script> tags and their content', () => {
    const out = sanitizeMailHtml('<p>hi</p><script>alert(1)</script>');
    expect(out).toContain('<p>hi</p>');
    expect(out.toLowerCase()).not.toContain('script');
    expect(out).not.toContain('alert(1)');
  });

  it('strips event-handler attributes like onerror', () => {
    const out = sanitizeMailHtml('<img src="x" onerror="alert(1)">');
    expect(out.toLowerCase()).not.toContain('onerror');
    expect(out).not.toContain('alert(1)');
  });

  it('preserves remote https <img> src (client CSP gates the load, not the sanitizer)', () => {
    const out = sanitizeMailHtml('<img src="https://cdn.example/track.png?u=1" alt="remote">');
    expect(out).toContain('https://cdn.example/track.png?u=1');
  });

  it('preserves remote http <img> src (blocked client-side by CSP until opt-in)', () => {
    const out = sanitizeMailHtml('<img src="http://127.0.0.1:8123/px.gif" alt="remote">');
    expect(out).toContain('http://127.0.0.1:8123/px.gif');
  });

  it('drops javascript: (and other dangerous) <img> src while keeping remote URLs', () => {
    const out = sanitizeMailHtml('<img src="javascript:alert(1)" alt="x">');
    expect(out.toLowerCase()).not.toContain('javascript:');
    expect(out).not.toContain('alert(1)');
  });

  it('rewrites cid: image refs to their data: URI', () => {
    const dataUri = 'data:image/png;base64,AAAA';
    const out = sanitizeMailHtml('<img src="cid:logo@x">', { 'logo@x': dataUri });
    expect(out).toContain(dataUri);
    expect(out).not.toContain('cid:');
  });

  it('drops an unknown cid: image (no matching inline part)', () => {
    const out = sanitizeMailHtml('<img src="cid:missing">', {});
    expect(out).not.toContain('cid:');
    expect(out).not.toContain('src=');
  });

  it('strips <meta http-equiv="refresh">', () => {
    const out = sanitizeMailHtml(
      '<meta http-equiv="refresh" content="0;url=http://evil.example">',
    );
    expect(out.toLowerCase()).not.toContain('refresh');
    expect(out).not.toContain('evil.example');
  });

  it('forces links to open safely (target=_blank + rel)', () => {
    const out = sanitizeMailHtml('<a href="https://example.com">x</a>');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
  });

  it('drops http: and javascript: link schemes', () => {
    const out = sanitizeMailHtml(
      '<a href="javascript:alert(1)">a</a><a href="http://evil.example">b</a>',
    );
    expect(out.toLowerCase()).not.toContain('javascript:');
    expect(out).not.toContain('http://evil.example');
  });

  it('strips inline style declarations (no url()/@import beacons)', () => {
    const out = sanitizeMailHtml(
      '<div style="background:url(http://evil.example/x.png)">y</div>',
    );
    expect(out).not.toContain('evil.example');
    expect(out).not.toContain('url(');
  });

  it('drops data: and cid: schemes on <a> links while keeping mailto: and https:', () => {
    const out = sanitizeMailHtml(
      '<a href="data:text/plain,inert-marker">data-link</a>' +
        '<a href="cid:inert-cid">cid-link</a>' +
        '<a href="mailto:user@example.com">mail</a>' +
        '<a href="https://example.com/ok">ok</a>',
    );
    expect(out).not.toContain('data:text/plain');
    expect(out).not.toContain('cid:inert-cid');
    expect(out).toContain('data-link');
    expect(out).toContain('cid-link');
    expect(out).toContain('href="mailto:user@example.com"');
    expect(out).toContain('href="https://example.com/ok"');
  });

  it('still allows data: images while dropping prototype-named cid: references', () => {
    const dataImg = sanitizeMailHtml('<img src="data:image/png;base64,AAAA" alt="inline">');
    expect(dataImg).toContain('src="data:image/png;base64,AAAA"');

    for (const key of ['toString', 'constructor', '__proto__']) {
      const withPlainObj = sanitizeMailHtml(`<img src="cid:${key}" alt="proto">`, {});
      expect(withPlainObj).not.toMatch(/\bsrc\b/i);
      expect(withPlainObj).toContain('alt="proto"');

      const withCidMap = sanitizeMailHtml(`<img src="cid:${key}" alt="proto">`, buildCidMap([]));
      expect(withCidMap).not.toMatch(/\bsrc\b/i);
      expect(withCidMap).toContain('alt="proto"');
    }
  });

  it('sanitizes untrusted MIME HTML through parseRaw + buildCidMap + sanitizeMailHtml', async () => {
    const rawEml = [
      'From: sender@example.com',
      'To: inbox@example.com',
      'Subject: Sanitizer verification',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>ok</p><a href="data:text/plain,inert-marker">data-link</a><a href="cid:inert-cid">cid-link</a><img src="cid:toString" alt="proto">',
    ].join('\r\n');

    const parsed = await parseRaw(Buffer.from(rawEml, 'utf8'));
    const sanitized = sanitizeMailHtml(parsed.htmlRaw ?? '', buildCidMap(parsed.attachments));

    expect(sanitized).toContain('<p>ok</p>');
    expect(sanitized).not.toContain('href="data:');
    expect(sanitized).not.toContain('href="cid:');
    expect(sanitized).not.toMatch(/\bhref=/i);
    expect(sanitized).not.toMatch(/\bsrc\b/i);
    expect(sanitized).toContain('alt="proto"');
  });

  it('bounds repeated cid: image expansion under DEFAULT_MAX_CID_EXPANSION_BYTES', () => {
    const inlineBytes = Buffer.alloc(64 * 1024, 0x41);
    const cidMap = buildCidMap([
      {
        filename: 'm.png',
        mimeType: 'image/png',
        content: inlineBytes,
        contentId: 'm',
        disposition: 'inline',
      },
    ]);
    const html = '<img src="cid:m" alt="tile">'.repeat(200);
    const out = sanitizeMailHtml(html, cidMap);

    // Output stays strictly bounded instead of amplifying to ~17.5 MiB.
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(
      DEFAULT_MAX_CID_EXPANSION_BYTES + 16 * 1024,
    );
    // Earlier occurrences still inline the data: URI; excess occurrences drop src.
    expect(out).toContain(cidMap.m);
    expect(out).not.toContain('cid:m');
    expect(out).toContain('<img alt="tile" />');
  });

  it('enforces maxCidSubstitutions while preserving small reused icons within budget', () => {
    const smallUri = 'data:image/png;base64,AAAA';
    const html = '<img src="cid:icon" alt="i">'.repeat(5);

    const withinBudget = sanitizeMailHtml(html, { icon: smallUri }, { maxCidSubstitutions: 10 });
    expect(withinBudget.match(/data:image\/png;base64,AAAA/g)).toHaveLength(5);

    const capped = sanitizeMailHtml(html, { icon: smallUri }, { maxCidSubstitutions: 2 });
    expect(capped.match(/data:image\/png;base64,AAAA/g)).toHaveLength(2);
    expect(capped).not.toContain('cid:icon');
    expect(capped.match(/<img alt="i" \/>/g)).toHaveLength(3);
  });
});
