import { useEffect, useMemo, useRef, useState } from 'react';
import { PanelLeftOpen } from 'lucide-react';
import { toast } from 'sonner';
import type { MailSort, SearchField } from '@mailhub/shared';
import { ApiError, api } from '@/lib/api';
import {
  buildFilterKey,
  deriveEffectivePage,
  shouldRefetchAfterIngest,
  type MailFlagPatch,
  type PageState,
} from '@/lib/mail-state';
import { useDebouncedValue } from '@/hooks/use-debounce';
import { useIsMobile } from '@/hooks/use-media-query';
import { useMailDetail } from '@/hooks/use-mail-detail';
import { useMailSearch } from '@/hooks/use-mail-search';
import { useSelectedMail } from '@/hooks/use-selected-mail';
import { MAX_LIST_WIDTH, MIN_LIST_WIDTH, useResizableWidth } from '@/hooks/use-resizable-width';
import { useSettings } from '@/hooks/use-settings';
import { useThemeColor } from '@/hooks/use-theme-color';
import { AppHeader } from '@/components/app-header';
import { MailDetailPane } from '@/components/mail-detail';
import { MailList } from '@/components/mail-list';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 50;
const LIST_WIDTH_KEY = 'mailhub:list-width';
const LIST_COLLAPSED_KEY = 'mailhub:list-collapsed';
const DEFAULT_LIST_WIDTH = 400;

export default function App() {
  const [rawQuery, setRawQuery] = useState('');
  const [field, setField] = useState<SearchField>('all');
  const [includeSpam, setIncludeSpam] = useState(false);
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [sort, setSort] = useState<MailSort>('date-desc');
  // Lives in the URL hash so a reload reopens the same mail.
  const [selectedId, setSelectedId] = useSelectedMail();
  const [activeIndex, setActiveIndex] = useState(0);
  const [isFetching, setIsFetching] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [listCollapsed, setListCollapsed] = useState<boolean>(
    () => globalThis.localStorage?.getItem(LIST_COLLAPSED_KEY) === '1',
  );

  const isMobile = useIsMobile();
  useThemeColor();
  const debouncedQuery = useDebouncedValue(rawQuery.trim(), 300);
  const { settings, setShowRemoteImages } = useSettings();
  const { width, resizing, startResize, onSeparatorKeyDown } = useResizableWidth(
    LIST_WIDTH_KEY,
    DEFAULT_LIST_WIDTH,
  );

  const filterKey = buildFilterKey({
    debouncedQuery,
    field,
    sort,
    includeSpam,
    favoriteOnly,
  });
  const [pageState, setPageState] = useState<PageState>(() => ({ page: 1, filterKey }));
  const effectivePage = deriveEffectivePage(pageState, filterKey);
  if (pageState.filterKey !== filterKey) {
    setPageState({ page: 1, filterKey });
  }

  const params = useMemo(
    () => ({
      q: debouncedQuery || undefined,
      field,
      sort,
      page: effectivePage,
      pageSize: PAGE_SIZE,
      includeSpam,
      favorite: favoriteOnly || undefined,
    }),
    [debouncedQuery, field, sort, effectivePage, includeSpam, favoriteOnly],
  );

  const { data, isLoading, isError, errorMessage, refetch, patchItem, patchItems } =
    useMailSearch(params);
  const detail = useMailDetail(selectedId);
  const items = data?.items ?? [];
  const total = data?.total ?? 0;

  // Clamp the keyboard-active row to the current result set.
  useEffect(() => {
    setActiveIndex((i) => Math.min(Math.max(0, i), Math.max(0, items.length - 1)));
  }, [items.length]);

  // Selection is per-page (batch actions only see the visible rows), so drop it
  // whenever the page changes — otherwise the "N selected" count would count
  // rows the batch buttons can't act on.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [effectivePage]);

  // A mail restored from the URL is opened before the list has loaded, so park
  // the keyboard cursor on its row once it shows up. Only for that first
  // restore — afterwards the cursor is the user's to move.
  const cursorRestored = useRef(selectedId === null);
  useEffect(() => {
    if (cursorRestored.current || !data) return;
    cursorRestored.current = true; // first loaded page decides — hit or miss
    const index = data.items.findIndex((i) => i.id === selectedId);
    if (index >= 0) setActiveIndex(index);
  }, [data, selectedId]);

  function openIndex(index: number) {
    const item = items[index];
    if (!item) return;
    setActiveIndex(index);
    setSelectedId(item.id);
  }

  async function handleFetchNow() {
    setIsFetching(true);
    try {
      const res = await api.runIngest();
      if (res.alreadyRunning) {
        toast.info('A fetch is already running…');
      } else if (typeof res.processed === 'number') {
        toast.success(
          res.processed > 0
            ? `Fetched ${res.processed} new message${res.processed === 1 ? '' : 's'}`
            : 'No new mail',
        );
      } else {
        toast.success('Fetch started');
      }
      if (shouldRefetchAfterIngest(res)) refetch();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to fetch mail');
    } finally {
      setIsFetching(false);
    }
  }

  function toggleListCollapsed() {
    setListCollapsed((c) => {
      const next = !c;
      try {
        globalThis.localStorage?.setItem(LIST_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage failures (private mode / disabled) — state still applies.
      }
      return next;
    });
  }

  function toggleSelectionMode() {
    setSelectionMode((on) => {
      if (on) setSelectedIds(new Set()); // leaving selection clears the checks
      return !on;
    });
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // Apply an authoritative star change in place; only refetch when unstarring
  // inside the Starred filter so pagination and total counts stay exact.
  function handleFavoriteChanged(id: string, isFavorite: boolean) {
    patchItem(id, { isFavorite });
    detail.patch(id, { isFavorite });
    if (latest.current.favoriteOnly && !isFavorite) refetch();
  }

  // Star toggle from a list row / row menu.
  async function handleToggleFavorite(id: string, next: boolean) {
    try {
      const res = await api.setFavorite(id, next);
      handleFavoriteChanged(res.id, res.isFavorite);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to update star');
    }
  }

  async function handleBatchFavorite(ids: string[], next: boolean) {
    if (ids.length === 0) return;
    const results = await Promise.allSettled(ids.map((id) => api.setFavorite(id, next)));
    const patches = new Map<string, MailFlagPatch>();
    let failed = 0;
    for (const result of results) {
      if (result.status === 'fulfilled') {
        patches.set(result.value.id, { isFavorite: result.value.isFavorite });
      } else {
        failed += 1;
      }
    }
    if (failed > 0) toast.error(`Failed to update ${failed} of ${ids.length} message(s)`);
    setSelectedIds(new Set());
    if (patches.size === 0) return;
    patchItems(patches);
    const open = latest.current.selectedId;
    const openPatch = open ? patches.get(open) : undefined;
    if (open && openPatch) detail.patch(open, openPatch);
    if (latest.current.favoriteOnly && !next) refetch();
  }

  // Delete one or many mails (already confirmed by the list's dialog).
  async function handleDeleteMany(ids: string[]) {
    if (ids.length === 0) return;
    const results = await Promise.allSettled(ids.map((id) => api.deleteMail(id)));
    const failed = results.filter((r) => r.status === 'rejected').length;
    const ok = ids.length - failed;
    if (ok > 0) toast.success(`Deleted ${ok} message${ok === 1 ? '' : 's'}`);
    if (failed > 0) toast.error(`Failed to delete ${failed} message${failed === 1 ? '' : 's'}`);
    if (selectedId && ids.includes(selectedId)) setSelectedId(null);
    setSelectedIds(new Set());
    refetch();
  }

  // Requests may finish after the user opened another mail or toggled filters,
  // so their handlers read the current values instead of the captured ones.
  const latest = useRef({ selectedId, includeSpam, favoriteOnly });
  latest.current = { selectedId, includeSpam, favoriteOnly };

  // A single mail left the list — deleted from the reading pane's own confirm
  // dialog, or moved to spam while spam is hidden.
  function handleRemoved(id: string) {
    if (latest.current.selectedId === id) setSelectedId(null);
    setSelectedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    refetch();
  }

  // A mail moved to or out of spam from a row menu or the reading pane.
  function handleSpamChanged(id: string, isSpam: boolean) {
    if (isSpam && !latest.current.includeSpam) {
      handleRemoved(id);
      return;
    }
    patchItem(id, { isSpam });
    detail.patch(id, { isSpam });
  }

  // On mobile the two panes swap; which one shows follows the open mail, so
  // browser Back (which clears the hash) lands on the list like the Back button.
  const showList = !isMobile || selectedId === null;
  const showDetail = !isMobile || selectedId !== null;
  const desktopCollapsed = !isMobile && listCollapsed;

  return (
    // `overflow-hidden` keeps the document itself from ever scrolling sideways:
    // without it an over-wide pane pushes the (100%-wide) header and toolbars
    // off-screen too, not just the mail body.
    // `h-dvh`, not `h-screen`: 100vh in iOS Safari includes the strip behind the
    // floating address bar, which would cover the pager and the attachment bar.
    <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-joy-bg text-joy-fg">
      <AppHeader
        onFetchNow={handleFetchNow}
        isFetching={isFetching}
        showRemoteImages={settings.showRemoteImages}
        onShowRemoteImagesChange={setShowRemoteImages}
      />

      <main className={cn('flex min-h-0 flex-1', resizing && 'select-none')}>
        {/* Slim rail with the expand control when the list is collapsed (desktop). */}
        {desktopCollapsed && (
          <div className="flex w-10 shrink-0 flex-col items-center justify-end border-r border-joy-border bg-joy-bg-subtle py-2">
            <button
              type="button"
              onClick={toggleListCollapsed}
              aria-label="Expand list"
              title="Expand list"
              className="flex size-(--joy-control) items-center justify-center rounded-md text-joy-fg-secondary transition-colors outline-none hover:bg-joy-hover hover:text-joy-fg focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus"
            >
              <PanelLeftOpen className="size-4" aria-hidden />
            </button>
          </div>
        )}

        <section
          id="mail-list-pane"
          aria-label="Message list"
          style={!isMobile && !desktopCollapsed ? { width } : undefined}
          className={cn(
            'min-h-0 min-w-0 flex-col border-r border-joy-border bg-joy-bg-subtle',
            isMobile ? 'w-full' : 'shrink-0',
            showList && !desktopCollapsed ? 'flex' : 'hidden',
          )}
        >
          <MailList
            items={items}
            total={total}
            page={effectivePage}
            pageSize={PAGE_SIZE}
            selectedId={selectedId}
            activeIndex={activeIndex}
            query={debouncedQuery}
            rawQuery={rawQuery}
            onQueryChange={setRawQuery}
            field={field}
            onFieldChange={setField}
            hasQuery={debouncedQuery.length > 0}
            favoriteOnly={favoriteOnly}
            onFavoriteOnlyChange={setFavoriteOnly}
            includeSpam={includeSpam}
            onIncludeSpamChange={setIncludeSpam}
            sort={sort}
            onSortChange={setSort}
            selectionMode={selectionMode}
            onToggleSelectionMode={toggleSelectionMode}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
            onSelectAll={() => setSelectedIds(new Set(items.map((i) => i.id)))}
            onClearSelection={() => setSelectedIds(new Set())}
            onBatchFavorite={handleBatchFavorite}
            canCollapse={!isMobile}
            onCollapse={toggleListCollapsed}
            isLoading={isLoading}
            isError={isError}
            errorMessage={errorMessage}
            onRetry={refetch}
            onOpen={openIndex}
            onActiveIndexChange={setActiveIndex}
            onPageChange={(nextPage) => setPageState({ page: nextPage, filterKey })}
            onToggleFavorite={handleToggleFavorite}
            onDeleteMany={handleDeleteMany}
            onSpamChanged={handleSpamChanged}
          />
        </section>

        {/* Drag handle between the two panes (desktop, expanded only). */}
        {!isMobile && !desktopCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize message list"
            aria-controls="mail-list-pane"
            aria-valuemin={MIN_LIST_WIDTH}
            aria-valuemax={MAX_LIST_WIDTH}
            aria-valuenow={Math.round(width)}
            tabIndex={0}
            onPointerDown={startResize}
            onKeyDown={onSeparatorKeyDown}
            className={cn(
              'w-1 shrink-0 cursor-col-resize bg-transparent transition-colors outline-none hover:bg-joy-accent/50 focus-visible:bg-joy-focus focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-0 focus-visible:outline-joy-focus',
              resizing && 'bg-joy-accent',
            )}
          />
        )}

        <section
          aria-label="Reading pane"
          className={cn(
            'min-h-0 min-w-0 flex-1 bg-joy-bg',
            showDetail ? 'flex' : 'hidden',
            resizing && 'pointer-events-none',
          )}
        >
          <div className="min-h-0 min-w-0 flex-1">
            <MailDetailPane
              id={selectedId}
              data={detail.data}
              isLoading={detail.isLoading}
              isError={detail.isError}
              errorMessage={detail.errorMessage}
              onRetry={detail.reload}
              showRemoteImages={settings.showRemoteImages}
              isMobile={isMobile}
              onBack={() => setSelectedId(null)}
              onFavoriteChanged={handleFavoriteChanged}
              onDeleted={handleRemoved}
              onSpamChanged={handleSpamChanged}
            />
          </div>
        </section>
      </main>
    </div>
  );
}
