import { toast } from 'sonner';
import type { BlockRuleType, RuleAction } from '@mailhub/shared';
import { normalizeBlockValue } from '@mailhub/shared/block-rules';
import { ApiError, api } from '@/lib/api';

/** The mail a rule action was launched from (row menu / reading pane). */
export interface RuleSourceMail {
  id: string;
  isFavorite: boolean;
  isSpam: boolean;
}

/** Report a failed request with its own message, or `fallback` for other errors. */
function toastError(err: unknown, fallback: string): void {
  toast.error(err instanceof ApiError ? err.message : fallback);
}

/** Move one mail to or out of spam and toast the outcome. Returns whether it worked. */
export async function setSpamAndToast(id: string, spam: boolean): Promise<boolean> {
  try {
    await api.setSpam(id, spam);
  } catch (err) {
    toastError(err, 'Failed to update spam state');
    return false;
  }
  toast.success(spam ? 'Moved to spam.' : 'Moved out of spam.');
  return true;
}

/**
 * Create a block or allow rule from a mail and toast the outcome. Shared by the
 * reading pane and the row menu so the copy stays identical.
 *
 * Rules only affect future mail, so the mail the action was launched from is
 * moved along with it: to spam when blocking, out of spam when allowing. The
 * rest of the archive is untouched. Starred mail is never moved to spam.
 *
 * Returns the mail's new spam state, or null when it did not change.
 */
export async function addRuleAndToast(
  action: RuleAction,
  ruleType: BlockRuleType,
  value: string,
  source: RuleSourceMail,
): Promise<boolean | null> {
  const normalized = normalizeBlockValue(value);
  const blocking = action === 'block';

  // A duplicate rule is not a failure here: the rule the user asked for is in
  // place, so the source mail should still be moved.
  let duplicate = false;
  try {
    await api.createBlockRule(ruleType, normalized, action);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 409)) {
      toastError(err, 'Failed to add rule');
      return null;
    }
    duplicate = true;
  }

  const kept = blocking && source.isFavorite && !source.isSpam;
  let moved = false;
  if (source.isSpam !== blocking && !kept) {
    try {
      await api.setSpam(source.id, blocking);
      moved = true;
    } catch (err) {
      // The rule stuck; only the move failed — report it separately so the rule
      // itself is still confirmed below.
      toastError(err, 'Failed to move this message');
    }
  }

  const verb = blocking ? 'blocked' : 'allowed';
  let tail = blocking
    ? ' Future mail goes to spam.'
    : ' Future mail that passes DMARC skips less specific block rules.';
  if (moved) tail += blocking ? ' This message was moved to spam.' : ' This message was moved out of spam.';
  else if (kept) tail += ' This starred message was kept.';

  if (duplicate) toast.info(`${normalized} is already ${verb}.${tail}`);
  else toast.success(`${blocking ? 'Blocked' : 'Allowed'} ${normalized}.${tail}`);

  return moved ? blocking : null;
}
