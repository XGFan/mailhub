import { domainOf, isValidBlockValue, normalizeBlockValue } from '@mailhub/shared/block-rules';
import { describe, expect, it } from 'vitest';
import { validateBlockValue } from './block-rules';

describe('normalizeBlockValue', () => {
  it('trims and lowercases', () => {
    expect(normalizeBlockValue('  Foo@Example.COM ')).toBe('foo@example.com');
  });
});

describe('validateBlockValue — address', () => {
  it('accepts a well-formed address', () => {
    expect(validateBlockValue('address', 'alice@example.com')).toBeNull();
    expect(validateBlockValue('address', '  Bob@Example.com ')).toBeNull();
  });

  it('rejects empty, missing @, empty local/domain, or multiple @', () => {
    expect(validateBlockValue('address', '')).toBe('Enter a value');
    expect(validateBlockValue('address', '   ')).toBe('Enter a value');
    expect(validateBlockValue('address', 'example.com')).toBe('Enter a valid email address');
    expect(validateBlockValue('address', '@example.com')).toBe('Enter a valid email address');
    expect(validateBlockValue('address', 'alice@')).toBe('Enter a valid email address');
    expect(validateBlockValue('address', 'a@b@c.com')).toBe('Enter a valid email address');
  });

  it('rejects internal whitespace, dotless domains, and malformed domain labels', () => {
    expect(validateBlockValue('address', 'sp am@example.com')).toBe('Enter a valid email address');
    expect(validateBlockValue('address', 'alice@ex ample.com')).toBe('Enter a valid email address');
    expect(validateBlockValue('address', 'alice@localhost')).toBe('Enter a valid email address');
    expect(validateBlockValue('address', 'alice@.example.com')).toBe('Enter a valid email address');
    expect(validateBlockValue('address', 'alice@example.com.')).toBe('Enter a valid email address');
    expect(validateBlockValue('address', 'alice@example..com')).toBe('Enter a valid email address');
    expect(validateBlockValue('address', 'alice@foo_bar.com')).toBe('Enter a valid email address');
  });
});

describe('validateBlockValue — recipient', () => {
  it('accepts a well-formed recipient address', () => {
    expect(validateBlockValue('recipient', 'shop@mine.com')).toBeNull();
    expect(validateBlockValue('recipient', '  Shop@Mine.COM ')).toBeNull();
  });

  it('rejects bare domains, internal whitespace, dotless domains, and malformed domain labels', () => {
    expect(validateBlockValue('recipient', '')).toBe('Enter a value');
    expect(validateBlockValue('recipient', 'mine.com')).toBe('Enter a valid email address');
    expect(validateBlockValue('recipient', 'sh op@mine.com')).toBe('Enter a valid email address');
    expect(validateBlockValue('recipient', 'shop@localhost')).toBe('Enter a valid email address');
    expect(validateBlockValue('recipient', 'shop@.mine.com')).toBe('Enter a valid email address');
    expect(validateBlockValue('recipient', 'shop@mine.com.')).toBe('Enter a valid email address');
    expect(validateBlockValue('recipient', 'shop@mine..com')).toBe('Enter a valid email address');
  });
});

describe('validateBlockValue — domain', () => {
  it('accepts a bare domain', () => {
    expect(validateBlockValue('domain', 'example.com')).toBeNull();
    expect(validateBlockValue('domain', 'news.example.co.uk')).toBeNull();
  });

  it('rejects addresses, dot-less names, bad chars, and leading/trailing/consecutive dots', () => {
    expect(validateBlockValue('domain', '')).toBe('Enter a value');
    expect(validateBlockValue('domain', 'a@example.com')).toBe('Enter a bare domain, without “@”');
    expect(validateBlockValue('domain', 'localhost')).toBe(
      'Enter a valid domain (e.g. example.com)',
    );
    expect(validateBlockValue('domain', 'exa mple.com')).toBe('Enter a valid domain');
    expect(validateBlockValue('domain', '.example.com')).toBe('Enter a valid domain');
    expect(validateBlockValue('domain', 'example.com.')).toBe('Enter a valid domain');
    expect(validateBlockValue('domain', 'example..com')).toBe('Enter a valid domain');
    expect(validateBlockValue('domain', 'foo_bar.com')).toBe('Enter a valid domain');
    expect(validateBlockValue('domain', 'foo/bar.com')).toBe('Enter a valid domain');
  });
});

describe('validateBlockValue — parity with isValidBlockValue', () => {
  const cases = [
    ['address', 'alice@example.com'],
    ['address', '  Bob@Example.com '],
    ['address', 'sp am@example.com'],
    ['address', 'alice@localhost'],
    ['address', 'alice@.example.com'],
    ['address', 'alice@example.com.'],
    ['address', 'alice@example..com'],
    ['recipient', 'shop@mine.com'],
    ['recipient', 'mine.com'],
    ['recipient', 'shop@localhost'],
    ['recipient', 'sh op@mine.com'],
    ['domain', 'example.com'],
    ['domain', 'a@example.com'],
    ['domain', 'localhost'],
    ['domain', 'exa mple.com'],
    ['domain', '.example.com'],
    ['domain', 'example.com.'],
    ['domain', 'example..com'],
    ['domain', ''],
  ] as const;

  it('matches isValidBlockValue on every normalized input', () => {
    for (const [ruleType, raw] of cases) {
      const normalized = normalizeBlockValue(raw);
      expect(validateBlockValue(ruleType, raw) === null).toBe(
        isValidBlockValue(ruleType, normalized),
      );
    }
  });
});

describe('domainOf', () => {
  it('extracts the lowercased domain', () => {
    expect(domainOf('Alice@Example.com')).toBe('example.com');
  });

  it('returns null for malformed / empty input', () => {
    expect(domainOf(null)).toBeNull();
    expect(domainOf(undefined)).toBeNull();
    expect(domainOf('no-at-sign')).toBeNull();
    expect(domainOf('trailing@')).toBeNull();
  });
});
