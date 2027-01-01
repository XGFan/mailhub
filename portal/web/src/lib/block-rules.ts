import type { BlockRuleType } from '@mailhub/shared';
import {
  blockValueError,
  normalizeBlockValue,
  type BlockValueInvalidReason,
} from '@mailhub/shared/block-rules';

const ERROR_MESSAGES: Record<BlockValueInvalidReason, string> = {
  empty: 'Enter a value',
  invalid_address: 'Enter a valid email address',
  domain_has_at: 'Enter a bare domain, without “@”',
  domain_missing_dot: 'Enter a valid domain (e.g. example.com)',
  invalid_domain: 'Enter a valid domain',
  unknown_rule_type: 'Invalid rule type',
};

/**
 * Validate a rule value for the given type. Returns a human-readable error
 * message, or `null` when the value looks acceptable. Delegates to the canonical
 * validator in `@mailhub/shared/block-rules` so the settings form and server
 * accept/reject the exact same inputs.
 */
export function validateBlockValue(ruleType: BlockRuleType, raw: string): string | null {
  const reason = blockValueError(ruleType, normalizeBlockValue(raw));
  return reason ? ERROR_MESSAGES[reason] : null;
}
