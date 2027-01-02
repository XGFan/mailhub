import type {
  IngestRunResponse,
  MailDetail,
  MailListItem,
  MailSort,
  SearchField,
  SearchResponse,
} from '@mailhub/shared';

/** Mutable boolean flags that can be patched in place without refetching. */
export type MailFlagPatch = Partial<Pick<MailListItem, 'isFavorite' | 'isSpam'>>;

/**
 * Patch matching items inside a `SearchResponse` in place.
 * Returns the original object reference when nothing changes.
 */
export function patchSearchItems(
  data: SearchResponse | null,
  patches: ReadonlyMap<string, MailFlagPatch>,
): SearchResponse | null {
  if (!data || patches.size === 0) return data;
  let changed = false;
  const items = data.items.map((item) => {
    const patch = patches.get(item.id);
    if (!patch) return item;
    if (
      (patch.isFavorite === undefined || patch.isFavorite === item.isFavorite) &&
      (patch.isSpam === undefined || patch.isSpam === item.isSpam)
    ) {
      return item;
    }
    changed = true;
    return { ...item, ...patch };
  });
  return changed ? { ...data, items } : data;
}

/**
 * Patch the currently open `MailDetail` in place, guarded by `id` so an
 * in-flight mutation never modifies a different message opened afterwards.
 * Returns the original object reference when nothing changes.
 */
export function patchMailDetail(
  data: MailDetail | null,
  id: string,
  patch: MailFlagPatch,
): MailDetail | null {
  if (!data || data.id !== id) return data;
  if (
    (patch.isFavorite === undefined || patch.isFavorite === data.isFavorite) &&
    (patch.isSpam === undefined || patch.isSpam === data.isSpam)
  ) {
    return data;
  }
  return { ...data, ...patch };
}

/**
 * Decide whether a manual "Fetch now" response warrants refetching the mail
 * list. Skips refetch when an ingest pass was already running or when the pass
 * explicitly reported 0 processed messages.
 */
export function shouldRefetchAfterIngest(res: IngestRunResponse): boolean {
  return !res.alreadyRunning && (typeof res.processed !== 'number' || res.processed > 0);
}

/** All search/filter/sort inputs that reset pagination back to page 1. */
export interface FilterKeyInputs {
  debouncedQuery: string;
  field: SearchField;
  sort: MailSort;
  includeSpam: boolean;
  favoriteOnly: boolean;
}

/** Stored page paired with the filter key it was selected under. */
export interface PageState {
  page: number;
  filterKey: string;
}

/** Serialize the active search/filter/sort inputs into a comparable key. */
export function buildFilterKey(inputs: FilterKeyInputs): string {
  return JSON.stringify([
    inputs.debouncedQuery,
    inputs.field,
    inputs.sort,
    inputs.includeSpam,
    inputs.favoriteOnly,
  ]);
}

/**
 * Synchronously derive the effective page: returns `1` whenever the current
 * filter key differs from the filter key the stored page belongs to.
 */
export function deriveEffectivePage(state: PageState, currentFilterKey: string): number {
  return state.filterKey === currentFilterKey ? state.page : 1;
}
