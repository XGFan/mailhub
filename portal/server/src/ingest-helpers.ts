/**
 * Pure helpers used by the ingestor, factored out so their security-relevant
 * logic (path safety AC11, spam detection, received_at derivation, snippet /
 * cid-map building) is unit-testable without a DB, R2, or worker.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ParsedAttachment } from './parser';

/**
 * Resolve a server-generated storage path for an attachment. The filename is
 * NEVER used — a fresh UUID is, and the result is asserted to stay under
 * `attachmentDir` so a filename like `../../evil` cannot escape (AC11/sec-H4).
 */
export function resolveAttachmentPath(attachmentDir: string, uuid = randomUUID()): string {
  const base = path.resolve(attachmentDir);
  const target = path.resolve(base, uuid);
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  if (target !== base && !target.startsWith(prefix)) {
    throw new Error(`refusing attachment path outside ATTACHMENT_DIR: ${target}`);
  }
  return target;
}

/** Path for the archived raw .eml (also under ATTACHMENT_DIR, in raw/). */
export function resolveRawPath(attachmentDir: string, mailId: string): string {
  const base = path.resolve(attachmentDir);
  const rawDir = path.resolve(base, 'raw');
  const target = path.resolve(rawDir, `${mailId}.eml`);
  const prefix = rawDir.endsWith(path.sep) ? rawDir : rawDir + path.sep;
  if (!target.startsWith(prefix)) {
    throw new Error(`refusing raw path outside ATTACHMENT_DIR: ${target}`);
  }
  return target;
}

/**
 * Derive the received time from the R2 key `inbox/<epochMs>-<uuid>.eml`. Falls
 * back to now() if the key doesn't carry a parseable epoch (spoof-proof enough:
 * the Worker, not the sender, mints the key).
 */
export function receivedAtFromKey(key: string, now: () => number = Date.now): Date {
  const base = key.slice(key.lastIndexOf('/') + 1);
  const dash = base.indexOf('-');
  const epochStr = dash === -1 ? base : base.slice(0, dash);
  const epoch = Number(epochStr);
  if (Number.isFinite(epoch) && epoch > 0) return new Date(epoch);
  return new Date(now());
}

/**
 * The Authentication-Results line written by Cloudflare Email Routing, lowercased,
 * or null. `header` holds one header per line, top-most first. Cloudflare prepends
 * its own, so any other one came with the message and may be forged.
 */
export function trustedAuthResults(header: string | null): string | null {
  const line = header?.split('\n', 1)[0].toLowerCase() ?? '';
  return /^mx\.cloudflare\.net[\s;]/.test(line) ? line : null;
}

/**
 * All results of one method, e.g. ['none', 'pass'] for spf (`policy.dmarc=` is a
 * property, not a result). This deliberately scans comments and quoted strings
 * too: Cloudflare may echo sender-controlled text there (DKIM selector, envelope
 * sender), and skipping them would let an unbalanced quote hide a real result.
 * Scanning everything, such text can only add results. A result must stand alone
 * between separators, so an address like `dmarc=fail+x@a.com` is not one.
 */
function methodResults(auth: string, method: 'spf' | 'dkim' | 'dmarc'): string[] {
  return [...auth.matchAll(new RegExp(`[\\s;]${method}=(\\w+)(?=[\\s;(]|$)`, 'g'))].map((m) => m[1]);
}

/**
 * Does sender authentication mark this mail as spam? DMARC decides when it has a
 * verdict: forwarding and extra signatures make single SPF/DKIM failures normal.
 * Without one, mail that passed neither SPF nor DKIM is spam. No verdict at all,
 * or a temporary DNS error, never hides mail.
 */
export function isSpamFromAuth(auth: string | null): boolean {
  if (!auth) return false;
  const dmarc = methodResults(auth, 'dmarc');
  if (dmarc.includes('fail')) return true;
  if (dmarc.includes('pass')) return false;
  const checks = [...methodResults(auth, 'spf'), ...methodResults(auth, 'dkim')];
  return (
    checks.length > 0 &&
    !checks.includes('pass') &&
    ![...checks, ...dmarc].includes('temperror')
  );
}

/**
 * The From domain DMARC vouches for, or null. Strict, because allow rules rely on
 * it: a second DMARC result means injected text, and so may a result that follows
 * a quote or comment.
 */
export function verifiedFromDomain(auth: string | null): string | null {
  if (!auth || methodResults(auth, 'dmarc').length !== 1) return null;
  return /^[^"(]*[\s;]dmarc=pass\s+header\.from=([^\s;"()]+)/.exec(auth)?.[1] ?? null;
}

/** First ~140 chars of plain text (falling back to stripped HTML), collapsed. */
export function buildSnippet(
  textBody: string | null,
  htmlRaw: string | null,
  max = 140,
): string {
  let source = textBody ?? '';
  if (!source.trim() && htmlRaw) {
    // Drop script/style blocks entirely (their inner text is not readable
    // content) before stripping the remaining tags. Both patterns match to `$`
    // when unclosed so a missing `>` or closing tag consumes the rest of the
    // input once instead of re-scanning to EOF from every subsequent `<`
    // (quadratic backtracking on crafted HTML).
    source = htmlRaw
      .replace(/<(script|style)\b[^>]*(?:>[\s\S]*?(?:<\/\1\s*>|$)|$)/gi, ' ')
      .replace(/<[a-z\/!?][^>]*(?:>|$)/gi, ' ');
  }
  const collapsed = source.replace(/\s+/g, ' ').trim();
  return collapsed.length > max ? collapsed.slice(0, max) : collapsed;
}

/** Is this attachment an inline (cid-referenced) part? */
export function isInlineAttachment(a: ParsedAttachment): boolean {
  return a.disposition === 'inline' || (a.contentId != null && a.disposition == null);
}

/** Build the cid -> data: URI map from a mail's inline attachments. */
export function buildCidMap(attachments: ParsedAttachment[]): Record<string, string> {
  const map: Record<string, string> = Object.create(null);
  for (const a of attachments) {
    if (a.contentId && isInlineAttachment(a)) {
      map[a.contentId] = `data:${a.mimeType};base64,${a.content.toString('base64')}`;
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Block (拒收) / allow rules — pure matching + value validation, shared by the
// ingestor and the block-rules route so both agree on semantics.
// ---------------------------------------------------------------------------

/** The minimal shape of a rule the matcher needs (a DB row is a superset). */
export interface MailRule {
  ruleType: string;
  action: string;
  value: string;
}

/** The parts of a mail the rules look at. */
export interface RuleSubject {
  fromAddr: string | null;
  toAddr: string | null;
  /** From domain vouched for by DMARC (see verifiedFromDomain), or null. */
  verifiedDomain: string | null;
}

/** Lowercased address domain, or null if `addr` carries no `@`. */
function addrDomain(addr: string): string | null {
  const at = addr.lastIndexOf('@');
  return at === -1 ? null : addr.slice(at + 1);
}

/** How specifically a rule matches (higher wins), or -1 when it does not. */
function matchRank(rule: MailRule, from: string, to: string): number {
  const value = rule.value.toLowerCase();
  if (rule.ruleType === 'recipient') return to === value ? 0 : -1;
  if (rule.ruleType === 'address') return from === value ? Infinity : -1;
  const domain = addrDomain(from);
  const matches =
    rule.ruleType === 'domain' &&
    domain !== null &&
    (domain === value || domain.endsWith(`.${value}`));
  return matches ? value.length : -1;
}

/**
 * The action of the most specific matching rule, or null when none matches:
 * sender address, then the longest sender domain, then recipient. A domain rule
 * covers subdomains (`foo.com` matches `a@news.foo.com` but NOT `a@evilfoo.com`).
 *
 * An allow rule counts only when DMARC verified the displayed From domain;
 * otherwise anyone could skip the block rules by forging an allowed sender. The
 * domains are compared because duplicate From headers can make the address we
 * display differ from the one Cloudflare checked.
 */
export function matchRules(
  mail: RuleSubject,
  rules: readonly MailRule[],
): 'block' | 'allow' | null {
  const from = mail.fromAddr?.trim().toLowerCase() ?? '';
  const to = mail.toAddr?.trim().toLowerCase() ?? '';
  const verified = mail.verifiedDomain !== null && addrDomain(from) === mail.verifiedDomain;

  let action: 'block' | 'allow' | null = null;
  let best = -1;
  for (const rule of rules) {
    const rank = matchRank(rule, from, to);
    if (rank <= best) continue;
    if (rule.action === 'allow' && !verified) continue;
    best = rank;
    action = rule.action === 'allow' ? 'allow' : 'block';
  }
  return action;
}

/** Trim + lowercase a raw block-rule value into its canonical stored form. */
export function normalizeBlockValue(value: string): string {
  return value.trim().toLowerCase();
}

/** RFC 1035 / RFC 5321 length limits for domains and email addresses. */
const MAX_DOMAIN_LENGTH = 253;
const MAX_DOMAIN_LABEL_LENGTH = 63;
const MAX_LOCAL_PART_LENGTH = 64;
const MAX_ADDRESS_LENGTH = 320;

/** A plausible bare domain: dotted, RFC 1035 length bounds, no `@`, sane charset, no leading/trailing/`..`. */
function isPlausibleDomain(domain: string): boolean {
  return (
    domain.length > 0 &&
    domain.length <= MAX_DOMAIN_LENGTH &&
    domain.includes('.') &&
    /^[a-z0-9.-]+$/.test(domain) &&
    !domain.startsWith('.') &&
    !domain.endsWith('.') &&
    !domain.includes('..') &&
    domain.split('.').every((label) => label.length <= MAX_DOMAIN_LABEL_LENGTH)
  );
}

/**
 * Validate an already-normalized (trimmed + lowercased) block-rule value for its
 * type. `address` and `recipient` need a single `@` with a non-empty local part
 * (<= 64 chars), a plausible domain (<= 253 chars, labels <= 63 chars), and total
 * length <= 320 chars; `domain` needs a bare plausible domain (no `@`). Rejects
 * any internal whitespace. Returns false for an unknown rule type.
 */
export function isValidBlockValue(ruleType: string, value: string): boolean {
  if (!value || /\s/.test(value)) return false;
  if (ruleType === 'address' || ruleType === 'recipient') {
    if (value.length > MAX_ADDRESS_LENGTH) return false;
    const at = value.indexOf('@');
    if (at === -1 || at !== value.lastIndexOf('@')) return false;
    const local = value.slice(0, at);
    const domain = value.slice(at + 1);
    return local.length > 0 && local.length <= MAX_LOCAL_PART_LENGTH && isPlausibleDomain(domain);
  }
  if (ruleType === 'domain') {
    return !value.includes('@') && isPlausibleDomain(value);
  }
  return false;
}
