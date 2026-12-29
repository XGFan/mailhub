/**
 * Block (拒收) / allow rule semantics — the pure matcher + value validators shared
 * by the ingestor (ingestor.ts) and the block-rules route (api). These are
 * DB-free: they exercise `matchRules` / `isValidBlockValue` / `normalizeBlockValue`
 * directly. The load-bearing edge cases are subdomain scope (foo.com must NOT
 * match evilfoo.com), malformed addresses (no `@` must never throw or match a
 * domain rule), rule precedence, and forged senders not benefiting from allow rules.
 */
import { describe, expect, it } from 'vitest';
import {
  isValidBlockValue,
  type MailRule,
  matchRules,
  normalizeBlockValue,
} from '../src/ingest-helpers';

const addr = (value: string, action = 'block'): MailRule => ({ ruleType: 'address', action, value });
const domain = (value: string, action = 'block'): MailRule => ({ ruleType: 'domain', action, value });
const recipient = (value: string): MailRule => ({ ruleType: 'recipient', action: 'block', value });

const isBlocked = (fromAddr: string | null, rules: MailRule[]) =>
  matchRules({ fromAddr, toAddr: 'me@mine.com', verifiedDomain: null }, rules) === 'block';

describe('block rules — address rules', () => {
  it('matches the full address exactly', () => {
    expect(isBlocked('spam@foo.com', [addr('spam@foo.com')])).toBe(true);
  });

  it('is case-insensitive on both sides', () => {
    expect(isBlocked('SPAM@Foo.Com', [addr('spam@foo.com')])).toBe(true);
    expect(isBlocked('spam@foo.com', [addr('SPAM@FOO.COM')])).toBe(true);
  });

  it('does not match a different local part', () => {
    expect(isBlocked('ham@foo.com', [addr('spam@foo.com')])).toBe(false);
  });

  it('does not treat an address rule as a domain rule', () => {
    // An address rule for spam@foo.com must not block everyone @foo.com.
    expect(isBlocked('other@foo.com', [addr('spam@foo.com')])).toBe(false);
  });
});

describe('block rules — domain rules', () => {
  it('matches the exact domain', () => {
    expect(isBlocked('a@foo.com', [domain('foo.com')])).toBe(true);
  });

  it('matches any subdomain', () => {
    expect(isBlocked('a@news.foo.com', [domain('foo.com')])).toBe(true);
    expect(isBlocked('a@a.b.foo.com', [domain('foo.com')])).toBe(true);
  });

  it('does NOT match a lookalike sibling domain (evilfoo.com)', () => {
    expect(isBlocked('a@evilfoo.com', [domain('foo.com')])).toBe(false);
  });

  it('does not match a parent of the rule domain', () => {
    expect(isBlocked('a@com', [domain('foo.com')])).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(isBlocked('a@NEWS.FOO.COM', [domain('foo.com')])).toBe(true);
  });
});

describe('block rules — edge cases', () => {
  it('returns false for empty rules', () => {
    expect(isBlocked('a@foo.com', [])).toBe(false);
  });

  it('returns false for null / empty addr', () => {
    expect(isBlocked(null, [domain('foo.com')])).toBe(false);
    expect(isBlocked('', [domain('foo.com')])).toBe(false);
    expect(isBlocked('   ', [domain('foo.com')])).toBe(false);
  });

  it('an address with no @ never throws and never matches a domain rule', () => {
    expect(() => isBlocked('not-an-email', [domain('foo.com')])).not.toThrow();
    expect(isBlocked('not-an-email', [domain('foo.com')])).toBe(false);
  });

  it('an address with no @ can still match an (identical) address rule', () => {
    // Not a realistic stored rule, but the matcher must be pure string compare.
    expect(isBlocked('not-an-email', [addr('not-an-email')])).toBe(true);
  });

  it('checks all rules in the list', () => {
    const rules = [addr('x@a.com'), domain('foo.com'), addr('y@b.com')];
    expect(isBlocked('a@foo.com', rules)).toBe(true);
  });
});

describe('recipient rules', () => {
  const to = (toAddr: string | null) => ({ fromAddr: 'a@foo.com', toAddr, verifiedDomain: 'foo.com' });

  it('match the envelope recipient exactly, ignoring case', () => {
    expect(matchRules(to('Leaked@Mine.com'), [recipient('leaked@mine.com')])).toBe('block');
    expect(matchRules(to('other@mine.com'), [recipient('leaked@mine.com')])).toBeNull();
    expect(matchRules(to(null), [recipient('leaked@mine.com')])).toBeNull();
  });

  it('do not match the sender, nor do sender rules match the recipient', () => {
    expect(matchRules(to('x@mine.com'), [recipient('a@foo.com')])).toBeNull();
    expect(matchRules(to('x@mine.com'), [addr('x@mine.com')])).toBeNull();
  });
});

describe('allow rules and precedence', () => {
  const mail = (verifiedDomain: string | null) => ({
    fromAddr: 'a@news.foo.com',
    toAddr: 'leaked@mine.com',
    verifiedDomain,
  });

  it('a more specific allow beats a block, whatever the rule order', () => {
    const rules = [domain('foo.com'), addr('a@news.foo.com', 'allow'), recipient('leaked@mine.com')];
    expect(matchRules(mail('news.foo.com'), rules)).toBe('allow');
    expect(matchRules(mail('news.foo.com'), [...rules].reverse())).toBe('allow');
  });

  it('a more specific block beats an allow', () => {
    expect(
      matchRules(mail('news.foo.com'), [domain('foo.com', 'allow'), addr('a@news.foo.com')]),
    ).toBe('block');
    expect(
      matchRules(mail('news.foo.com'), [domain('foo.com', 'allow'), domain('news.foo.com')]),
    ).toBe('block');
  });

  it('an allow does not count unless DMARC verified the displayed From domain', () => {
    const rules = [addr('a@news.foo.com', 'allow'), domain('foo.com')];
    expect(matchRules(mail(null), rules)).toBe('block');
    // Duplicate From headers: Cloudflare checked another domain than we display.
    expect(matchRules(mail('evil.com'), rules)).toBe('block');
    expect(matchRules(mail(null), [addr('a@news.foo.com', 'allow')])).toBeNull();
  });
});

describe('normalizeBlockValue', () => {
  it('trims and lowercases', () => {
    expect(normalizeBlockValue('  SPAM@Foo.Com  ')).toBe('spam@foo.com');
    expect(normalizeBlockValue('FOO.COM')).toBe('foo.com');
  });
});

describe('isValidBlockValue — address', () => {
  it('accepts a plausible address', () => {
    expect(isValidBlockValue('address', 'spam@foo.com')).toBe(true);
  });

  it('rejects a missing @ / empty local / empty domain', () => {
    expect(isValidBlockValue('address', 'foo.com')).toBe(false);
    expect(isValidBlockValue('address', '@foo.com')).toBe(false);
    expect(isValidBlockValue('address', 'spam@')).toBe(false);
  });

  it('rejects more than one @', () => {
    expect(isValidBlockValue('address', 'a@b@foo.com')).toBe(false);
  });

  it('rejects a domain part without a dot', () => {
    expect(isValidBlockValue('address', 'spam@localhost')).toBe(false);
  });

  it('rejects internal whitespace', () => {
    expect(isValidBlockValue('address', 'sp am@foo.com')).toBe(false);
  });

  it('enforces RFC 5321 local-part (64) and domain (253) length bounds', () => {
    const maxDomain = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.com`;
    expect(maxDomain.length).toBe(253);
    const overDomain = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(58)}.com`;
    expect(overDomain.length).toBe(254);

    expect(isValidBlockValue('address', `${'a'.repeat(64)}@example.com`)).toBe(true);
    expect(isValidBlockValue('address', `${'a'.repeat(64)}@${maxDomain}`)).toBe(true);
    expect(isValidBlockValue('address', `${'a'.repeat(65)}@example.com`)).toBe(false);
    expect(isValidBlockValue('address', `a@${overDomain}`)).toBe(false);
    expect(isValidBlockValue('address', `${'a'.repeat(100_000)}@example.com`)).toBe(false);
  });
});

describe('isValidBlockValue — recipient', () => {
  it('takes a full address, not a domain', () => {
    expect(isValidBlockValue('recipient', 'shop@mine.com')).toBe(true);
    expect(isValidBlockValue('recipient', 'mine.com')).toBe(false);
  });

  it('enforces the same RFC 5321 length bounds as address', () => {
    expect(isValidBlockValue('recipient', `${'a'.repeat(64)}@mine.com`)).toBe(true);
    expect(isValidBlockValue('recipient', `${'a'.repeat(65)}@mine.com`)).toBe(false);
  });
});

describe('isValidBlockValue — domain', () => {
  it('accepts a plausible dotted domain', () => {
    expect(isValidBlockValue('domain', 'foo.com')).toBe(true);
    expect(isValidBlockValue('domain', 'a.b.foo.com')).toBe(true);
  });

  it('rejects an @-bearing value', () => {
    expect(isValidBlockValue('domain', 'a@foo.com')).toBe(false);
  });

  it('rejects a dotless value', () => {
    expect(isValidBlockValue('domain', 'localhost')).toBe(false);
  });

  it('rejects leading/trailing dots and empty labels', () => {
    expect(isValidBlockValue('domain', '.foo.com')).toBe(false);
    expect(isValidBlockValue('domain', 'foo.com.')).toBe(false);
    expect(isValidBlockValue('domain', 'foo..com')).toBe(false);
  });

  it('rejects an invalid charset', () => {
    expect(isValidBlockValue('domain', 'foo_bar.com')).toBe(false);
    expect(isValidBlockValue('domain', 'foo/bar.com')).toBe(false);
  });

  it('enforces RFC 1035 label (63) and total domain (253) length bounds', () => {
    const maxDomain = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.com`;
    expect(maxDomain.length).toBe(253);
    const overDomain = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(58)}.com`;
    expect(overDomain.length).toBe(254);

    expect(isValidBlockValue('domain', `${'a'.repeat(63)}.com`)).toBe(true);
    expect(isValidBlockValue('domain', `${'a'.repeat(64)}.com`)).toBe(false);
    expect(isValidBlockValue('domain', maxDomain)).toBe(true);
    expect(isValidBlockValue('domain', overDomain)).toBe(false);
    expect(isValidBlockValue('domain', `${'a'.repeat(100_000)}.example.com`)).toBe(false);
  });
});

describe('isValidBlockValue — unknown type', () => {
  it('returns false', () => {
    expect(isValidBlockValue('bogus', 'foo.com')).toBe(false);
  });
});
