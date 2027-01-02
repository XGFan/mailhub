import { describe, expect, it } from 'vitest';
import type { MailDetail, MailListItem, SearchResponse } from '@mailhub/shared';
import {
  buildFilterKey,
  deriveEffectivePage,
  patchMailDetail,
  patchSearchItems,
  shouldRefetchAfterIngest,
  type FilterKeyInputs,
  type MailFlagPatch,
} from './mail-state';

function makeItem(overrides: Partial<MailListItem> = {}): MailListItem {
  return {
    id: 'm1',
    fromAddr: 'alice@example.com',
    fromName: 'Alice',
    toAddr: 'me@example.com',
    subject: 'Hello',
    snippet: 'Preview text',
    date: '2026-01-01T12:00:00Z',
    receivedAt: '2026-01-01T12:00:01Z',
    hasAttachments: false,
    isSpam: false,
    isFavorite: false,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<MailDetail> = {}): MailDetail {
  return {
    ...makeItem(overrides),
    htmlSanitized: '<p>Hello</p>',
    textBody: 'Hello',
    attachments: [],
    ...overrides,
  };
}

function makeSearchResponse(items: MailListItem[]): SearchResponse {
  return {
    items,
    page: 1,
    pageSize: 50,
    total: items.length,
  };
}

describe('patchSearchItems', () => {
  it('patches isFavorite and isSpam on matching items in place', () => {
    const m1 = makeItem({ id: 'm1', isFavorite: false, isSpam: false });
    const m2 = makeItem({ id: 'm2', isFavorite: false, isSpam: false });
    const data = makeSearchResponse([m1, m2]);

    const next = patchSearchItems(
      data,
      new Map<string, MailFlagPatch>([
        ['m1', { isFavorite: true }],
        ['m2', { isSpam: true }],
      ]),
    );

    expect(next).not.toBe(data);
    expect(next?.items[0]).toEqual({ ...m1, isFavorite: true });
    expect(next?.items[1]).toEqual({ ...m2, isSpam: true });
    expect(next?.total).toBe(2);
    expect(next?.page).toBe(1);
    expect(next?.pageSize).toBe(50);
  });

  it('preserves references for untouched items in a batch patch', () => {
    const m1 = makeItem({ id: 'm1', isFavorite: false });
    const m2 = makeItem({ id: 'm2', isFavorite: false });
    const data = makeSearchResponse([m1, m2]);

    const next = patchSearchItems(data, new Map([['m1', { isFavorite: true }]]));

    expect(next?.items[0].isFavorite).toBe(true);
    expect(next?.items[1]).toBe(m2);
  });

  it('returns null unchanged when data is null', () => {
    expect(patchSearchItems(null, new Map([['m1', { isFavorite: true }]]))).toBeNull();
  });

  it('returns the original reference when patches are empty, unmatched, or no-op', () => {
    const m1 = makeItem({ id: 'm1', isFavorite: true, isSpam: false });
    const data = makeSearchResponse([m1]);

    expect(patchSearchItems(data, new Map())).toBe(data);
    expect(patchSearchItems(data, new Map([['other', { isFavorite: false }]]))).toBe(data);
    expect(patchSearchItems(data, new Map([['m1', { isFavorite: true }]]))).toBe(data);
    expect(patchSearchItems(data, new Map([['m1', { isSpam: false }]]))).toBe(data);
  });
});

describe('patchMailDetail', () => {
  it('patches isFavorite and isSpam when id matches', () => {
    const detail = makeDetail({ id: 'm1', isFavorite: false, isSpam: false });

    const starred = patchMailDetail(detail, 'm1', { isFavorite: true });
    expect(starred).not.toBe(detail);
    expect(starred?.isFavorite).toBe(true);
    expect(starred?.isSpam).toBe(false);

    const spammed = patchMailDetail(starred, 'm1', { isSpam: true });
    expect(spammed).not.toBe(starred);
    expect(spammed?.isFavorite).toBe(true);
    expect(spammed?.isSpam).toBe(true);
  });

  it('guards against races by ignoring patches for a different message id', () => {
    const detail = makeDetail({ id: 'm2', isFavorite: false, isSpam: false });
    const next = patchMailDetail(detail, 'm1', { isFavorite: true, isSpam: true });

    expect(next).toBe(detail);
    expect(next?.isFavorite).toBe(false);
    expect(next?.isSpam).toBe(false);
  });

  it('returns null unchanged when no message is open', () => {
    expect(patchMailDetail(null, 'm1', { isFavorite: true })).toBeNull();
  });

  it('returns the original reference when patch values already match', () => {
    const detail = makeDetail({ id: 'm1', isFavorite: true, isSpam: false });
    expect(patchMailDetail(detail, 'm1', { isFavorite: true })).toBe(detail);
    expect(patchMailDetail(detail, 'm1', { isSpam: false })).toBe(detail);
  });
});

describe('shouldRefetchAfterIngest', () => {
  it('skips refetch when an ingest pass is already running', () => {
    expect(shouldRefetchAfterIngest({ started: false, alreadyRunning: true })).toBe(false);
    expect(
      shouldRefetchAfterIngest({ started: false, alreadyRunning: true, processed: 5 }),
    ).toBe(false);
  });

  it('skips refetch when ingest processed 0 messages', () => {
    expect(
      shouldRefetchAfterIngest({ started: true, alreadyRunning: false, processed: 0 }),
    ).toBe(false);
  });

  it('refetches when ingest processed new messages or count is omitted', () => {
    expect(
      shouldRefetchAfterIngest({ started: true, alreadyRunning: false, processed: 1 }),
    ).toBe(true);
    expect(
      shouldRefetchAfterIngest({ started: true, alreadyRunning: false, processed: 12 }),
    ).toBe(true);
    expect(shouldRefetchAfterIngest({ started: true, alreadyRunning: false })).toBe(true);
  });
});

describe('synchronous page derivation', () => {
  const baseInputs: FilterKeyInputs = {
    debouncedQuery: '',
    field: 'all',
    sort: 'date-desc',
    includeSpam: false,
    favoriteOnly: false,
  };

  it('preserves the stored page when filters have not changed', () => {
    const key = buildFilterKey(baseInputs);
    expect(deriveEffectivePage({ page: 3, filterKey: key }, key)).toBe(3);
  });

  it.each<[string, Partial<FilterKeyInputs>]>([
    ['debouncedQuery', { debouncedQuery: 'invoice' }],
    ['field', { field: 'from' }],
    ['sort', { sort: 'date-asc' }],
    ['includeSpam', { includeSpam: true }],
    ['favoriteOnly', { favoriteOnly: true }],
  ])('resets effective page synchronously to 1 when %s changes', (_name, delta) => {
    const initialKey = buildFilterKey(baseInputs);
    const nextKey = buildFilterKey({ ...baseInputs, ...delta });

    expect(nextKey).not.toBe(initialKey);
    expect(deriveEffectivePage({ page: 4, filterKey: initialKey }, nextKey)).toBe(1);
  });

  it('avoids key collisions when query contains special characters', () => {
    const a = buildFilterKey({ ...baseInputs, debouncedQuery: 'a|from' });
    const b = buildFilterKey({ ...baseInputs, debouncedQuery: 'a', field: 'from' });
    expect(a).not.toBe(b);
  });
});
