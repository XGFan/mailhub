/**
 * Pure, dependency-free helpers for block (拒收) and allow rules.
 *
 * Intentionally imports nothing (in particular, never `zod`) so both
 * `portal/server` and `portal/web` can share the exact same normalization,
 * domain extraction, and validation logic at runtime without pulling `zod`
 * into the browser bundle.
 */

/** Structured reason why a normalized block-rule value was rejected. */
export type BlockValueInvalidReason =
  | 'empty'
  | 'unknown_rule_type'
  | 'invalid_address'
  | 'domain_has_at'
  | 'domain_missing_dot'
  | 'invalid_domain';

/** Trim + lowercase a raw block-rule value into its canonical stored form. */
export function normalizeBlockValue(value: string): string {
  return value.trim().toLowerCase();
}

/** The domain portion of an email address, lowercased, or `null` if malformed. */
export function domainOf(addr: string | null | undefined): string | null {
  if (!addr) return null;
  const at = addr.lastIndexOf('@');
  if (at < 0 || at === addr.length - 1) return null;
  return addr.slice(at + 1).trim().toLowerCase() || null;
}

/** A plausible bare domain: dotted, no `@`, sane charset, no leading/trailing/`..`. */
export function isPlausibleDomain(domain: string): boolean {
  return (
    domain.length > 0 &&
    domain.includes('.') &&
    /^[a-z0-9.-]+$/.test(domain) &&
    !domain.startsWith('.') &&
    !domain.endsWith('.') &&
    !domain.includes('..')
  );
}

/**
 * Check an already-normalized (trimmed + lowercased) block-rule value for its
 * type. Returns `null` when valid, or a structured reason code for callers that
 * map rejections to user-facing messages.
 */
export function blockValueError(
  ruleType: string,
  value: string,
): BlockValueInvalidReason | null {
  if (!value) return 'empty';
  if (ruleType === 'address' || ruleType === 'recipient') {
    if (/\s/.test(value)) return 'invalid_address';
    const at = value.indexOf('@');
    if (at <= 0 || at !== value.lastIndexOf('@')) return 'invalid_address';
    const domain = value.slice(at + 1);
    return isPlausibleDomain(domain) ? null : 'invalid_address';
  }
  if (ruleType === 'domain') {
    if (value.includes('@')) return 'domain_has_at';
    if (/\s/.test(value)) return 'invalid_domain';
    if (!value.includes('.')) return 'domain_missing_dot';
    return isPlausibleDomain(value) ? null : 'invalid_domain';
  }
  return 'unknown_rule_type';
}

/**
 * Validate an already-normalized (trimmed + lowercased) block-rule value for its
 * type. `address` and `recipient` need a single `@` with a non-empty local part
 * and a plausible domain; `domain` needs a bare plausible domain (no `@`).
 * Rejects any internal whitespace. Returns false for an unknown rule type.
 */
export function isValidBlockValue(ruleType: string, value: string): boolean {
  return blockValueError(ruleType, value) === null;
}
