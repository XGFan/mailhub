import { describe, expect, it } from 'vitest';
import { AVATAR_PALETTE, colorFromString } from '@/lib/format';

const nodeFsModule = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ nodeFsModule)) as {
  readFileSync: (path: URL, encoding: 'utf8') => string;
};
const tokensCss = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');
const shadcnCss = readFileSync(new URL('./shadcn.css', import.meta.url), 'utf8');

type TokenMap = Record<string, string>;

const SURFACES = [
  '--joy-bg',
  '--joy-bg-subtle',
  '--joy-surface',
  '--joy-hover',
  '--joy-selected',
] as const;

const TEXT_TOKENS = [
  '--joy-fg',
  '--joy-fg-secondary',
  '--joy-muted',
  '--joy-faint',
  '--joy-accent-text',
  '--joy-ok-text',
  '--joy-warn-text',
  '--joy-err-text',
] as const;

const BADGE_PAIRS = [
  ['--joy-accent-text', '--joy-accent-soft-bg'],
  ['--joy-ok-text', '--joy-ok-soft-bg'],
  ['--joy-warn-text', '--joy-warn-soft-bg'],
  ['--joy-err-text', '--joy-err-soft-bg'],
] as const;

const NON_TEXT_TOKENS = [
  '--joy-control-border',
  '--joy-warn',
  '--joy-ok',
  '--joy-info',
  '--joy-err',
  '--joy-idle',
  '--joy-accent',
  '--joy-focus',
] as const;

function parseDeclarations(block: string): TokenMap {
  const tokens: TokenMap = {};
  const re = /(--joy-[a-z0-9_-]+)\s*:\s*([^;]+);/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(block)) !== null) {
    tokens[match[1]] = match[2].trim();
  }
  return tokens;
}

function extractBlock(css: string, marker: RegExp): string {
  const match = marker.exec(css);
  if (!match) {
    throw new Error(`Could not find CSS block matching ${marker}`);
  }
  const openBrace = css.indexOf('{', match.index);
  let depth = 0;
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) {
        return css.slice(openBrace + 1, i);
      }
    }
  }
  throw new Error(`Unclosed CSS block for ${marker}`);
}

function parseHexColor(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) {
    throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  }
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexColor(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const rootLightTokens = parseDeclarations(extractBlock(tokensCss, /:root,\s*:host\s*\{/));
const explicitLightTokens = parseDeclarations(
  extractBlock(tokensCss, /\[data-theme="light"\],\s*\.light,\s*:host\(\[data-theme="light"\]\)\s*\{/),
);
const mediaDarkTokens = parseDeclarations(
  extractBlock(tokensCss, /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{/),
);
const explicitDarkTokens = parseDeclarations(
  extractBlock(tokensCss, /\[data-theme="dark"\],\s*\.dark,\s*:host\(\[data-theme="dark"\]\)\s*\{/),
);

describe('Joy design token contrast (WCAG 2.2 AA)', () => {
  it('keeps :root and explicit [data-theme="light"] color tokens in sync', () => {
    for (const [name, value] of Object.entries(explicitLightTokens)) {
      expect(rootLightTokens[name], `light token ${name}`).toBe(value);
    }
  });

  it('keeps prefers-color-scheme: dark and [data-theme="dark"] color tokens in sync', () => {
    for (const [name, value] of Object.entries(explicitDarkTokens)) {
      expect(mediaDarkTokens[name], `dark token ${name}`).toBe(value);
    }
  });

  it('maps control-border and opaque soft-bg tokens in shadcn.css', () => {
    expect(shadcnCss).toContain('--input: var(--joy-control-border);');
    expect(shadcnCss).toContain('--color-joy-control-border: var(--joy-control-border);');
    expect(shadcnCss).toContain('--color-joy-accent-soft-bg: var(--joy-accent-soft-bg);');
    expect(shadcnCss).toContain('--color-joy-ok-soft-bg: var(--joy-ok-soft-bg);');
    expect(shadcnCss).toContain('--color-joy-warn-soft-bg: var(--joy-warn-soft-bg);');
    expect(shadcnCss).toContain('--color-joy-err-soft-bg: var(--joy-err-soft-bg);');
  });

  for (const [themeName, tokens] of [
    ['light', explicitLightTokens],
    ['dark', explicitDarkTokens],
  ] as const) {
    describe(`${themeName} theme`, () => {
      it('satisfies WCAG 2.2 SC 1.4.3 (>= 4.5:1) for all text tokens across all surfaces', () => {
        for (const textToken of TEXT_TOKENS) {
          for (const surfaceToken of SURFACES) {
            const ratio = contrastRatio(tokens[textToken], tokens[surfaceToken]);
            expect(
              ratio,
              `${themeName}: ${textToken} (${tokens[textToken]}) on ${surfaceToken} (${tokens[surfaceToken]})`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      });

      it('satisfies WCAG 2.2 SC 1.4.3 (>= 4.5:1) for filled button and opaque soft badge text pairs', () => {
        expect(
          contrastRatio(tokens['--joy-on-accent'], tokens['--joy-accent']),
          `${themeName}: --joy-on-accent on --joy-accent`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(tokens['--joy-on-accent'], tokens['--joy-accent-hover']),
          `${themeName}: --joy-on-accent on --joy-accent-hover`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(tokens['--joy-on-err'], tokens['--joy-err-fill']),
          `${themeName}: --joy-on-err on --joy-err-fill`,
        ).toBeGreaterThanOrEqual(4.5);

        for (const [fgToken, bgToken] of BADGE_PAIRS) {
          const ratio = contrastRatio(tokens[fgToken], tokens[bgToken]);
          expect(
            ratio,
            `${themeName}: ${fgToken} (${tokens[fgToken]}) on ${bgToken} (${tokens[bgToken]})`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      });

      it('satisfies WCAG 2.2 SC 1.4.11 (>= 3:1) for interactive borders, switch track, and status icons', () => {
        for (const token of NON_TEXT_TOKENS) {
          for (const surfaceToken of SURFACES) {
            const ratio = contrastRatio(tokens[token], tokens[surfaceToken]);
            expect(
              ratio,
              `${themeName}: ${token} (${tokens[token]}) on ${surfaceToken} (${tokens[surfaceToken]})`,
            ).toBeGreaterThanOrEqual(3);
          }
        }

        const thumbRatio = contrastRatio(tokens['--joy-control-border'], tokens['--joy-on-accent']);
        expect(
          thumbRatio,
          `${themeName}: --joy-control-border (${tokens['--joy-control-border']}) vs switch thumb (${tokens['--joy-on-accent']})`,
        ).toBeGreaterThanOrEqual(3);
      });
    });
  }
});

describe('Avatar palette contrast (WCAG 2.2 AA)', () => {
  it('verifies all 12 avatar palette swatches meet >= 4.5:1 against white initials', () => {
    expect(AVATAR_PALETTE).toHaveLength(12);
    expect(new Set(AVATAR_PALETTE).size).toBe(12);

    for (const swatch of AVATAR_PALETTE) {
      const ratio = contrastRatio(swatch, '#ffffff');
      expect(ratio, `avatar swatch ${swatch} vs #ffffff`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('deterministically maps sender addresses to verified palette swatches', () => {
    const samples = [
      '',
      'alice@example.com',
      'bob@company.org',
      'notifications@github.com',
      'billing@stripe.com',
      'noreply@cloudflare.com',
      'support@linear.app',
      '中文发件人@example.cn',
    ];
    for (const sample of samples) {
      const color = colorFromString(sample);
      expect(AVATAR_PALETTE).toContain(color);
      expect(colorFromString(sample)).toBe(color);
    }
  });
});
