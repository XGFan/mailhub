import { beforeEach, describe, expect, it, vi } from 'vitest';

const createBlockRule = vi.fn();
const setSpam = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { createBlockRule, setSpam } };
});

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

const { ApiError } = await import('@/lib/api');
const { toast } = await import('sonner');
const { addRuleAndToast } = await import('./block-actions');

const mail = { id: 'm1', isFavorite: false, isSpam: false };

beforeEach(() => {
  vi.clearAllMocks();
  createBlockRule.mockResolvedValue({ id: 'r1' });
  setSpam.mockResolvedValue({ id: 'm1', isSpam: true });
});

describe('addRuleAndToast — block', () => {
  it('moves the mail the block was launched from to spam', async () => {
    const res = await addRuleAndToast('block', 'address', ' Spam@Example.COM ', mail);

    expect(createBlockRule).toHaveBeenCalledWith('address', 'spam@example.com', 'block');
    expect(setSpam).toHaveBeenCalledWith('m1', true);
    expect(res).toBe(true);
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('was moved to spam'));
  });

  it('keeps starred mail in place while still adding the rule', async () => {
    const res = await addRuleAndToast('block', 'domain', 'example.com', { ...mail, isFavorite: true });

    expect(createBlockRule).toHaveBeenCalledWith('domain', 'example.com', 'block');
    expect(setSpam).not.toHaveBeenCalled();
    expect(res).toBeNull();
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('starred message was kept'));
  });

  it('still moves the mail when the rule already exists (409)', async () => {
    createBlockRule.mockRejectedValue(new ApiError('duplicate_rule', 409));

    const res = await addRuleAndToast('block', 'address', 'spam@example.com', mail);

    expect(setSpam).toHaveBeenCalledWith('m1', true);
    expect(res).toBe(true);
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('already blocked'));
  });

  it('does not move anything when the rule could not be created', async () => {
    createBlockRule.mockRejectedValue(new ApiError('boom', 500));

    const res = await addRuleAndToast('block', 'address', 'spam@example.com', mail);

    expect(setSpam).not.toHaveBeenCalled();
    expect(res).toBeNull();
    expect(toast.error).toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('reports the block even when the follow-up move fails', async () => {
    setSpam.mockRejectedValue(new ApiError('nope', 500));

    const res = await addRuleAndToast('block', 'address', 'spam@example.com', mail);

    expect(res).toBeNull();
    expect(toast.error).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Blocked spam@example.com'));
  });
});

describe('addRuleAndToast — allow', () => {
  it('moves the mail out of spam, starred or not', async () => {
    const res = await addRuleAndToast('allow', 'address', 'a@example.com', {
      id: 'm1',
      isFavorite: true,
      isSpam: true,
    });

    expect(createBlockRule).toHaveBeenCalledWith('address', 'a@example.com', 'allow');
    expect(setSpam).toHaveBeenCalledWith('m1', false);
    expect(res).toBe(false);
  });

  it('leaves mail that is not spam alone', async () => {
    expect(await addRuleAndToast('allow', 'address', 'a@example.com', mail)).toBeNull();
    expect(setSpam).not.toHaveBeenCalled();
  });
});
