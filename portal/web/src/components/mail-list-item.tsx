import {
  Ban,
  Download,
  MoreVertical,
  Paperclip,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
} from 'lucide-react';
import type { MailListItem } from '@mailhub/shared';
import { Highlight } from '@/components/highlight';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { api } from '@/lib/api';
import { addRuleAndToast, setSpamAndToast } from '@/lib/block-actions';
import { colorFromString, formatListDate, initials } from '@/lib/format';
import { cn } from '@/lib/utils';

interface Props {
  index: number;
  item: MailListItem;
  isSelected: boolean;
  isActive: boolean;
  query: string;
  /** When true the row toggles its checkbox instead of opening the mail. */
  selectionMode: boolean;
  /** Whether this row is checked in multi-select mode. */
  isChecked: boolean;
  onClick: () => void;
  onFocus: () => void;
  onToggleSelect: () => void;
  onToggleFavorite: (id: string, next: boolean) => void;
  /** Ask the list to confirm+delete this single mail (via the shared dialog). */
  onRequestDelete: (item: MailListItem) => void;
  /** Called after this mail moved to or out of spam, so the app can resync. */
  onSpamChanged: (id: string, isSpam: boolean) => void;
}

/**
 * A single row in the message list. Rendered as a semantic `<li>` with
 * non-nested sibling interactive controls: an optional selection checkbox,
 * a primary `<button>` for the message summary, a star toggle button, and
 * an overflow (⋯) actions menu trigger.
 */
export function MailListRow({
  index,
  item,
  isSelected,
  isActive,
  query,
  selectionMode,
  isChecked,
  onClick,
  onFocus,
  onToggleSelect,
  onToggleFavorite,
  onRequestDelete,
  onSpamChanged,
}: Props) {
  const display = item.fromName?.trim() || item.fromAddr;
  const subject = item.subject?.trim();
  const rowContext = subject ? `${display}, ${subject}` : display;
  const when = item.date ?? item.receivedAt;

  // Blocking the sender also moves this message to spam (starred mail excepted).
  async function handleBlock() {
    const isSpam = await addRuleAndToast('block', 'address', item.fromAddr, item);
    if (isSpam !== null) onSpamChanged(item.id, isSpam);
  }

  async function handleToggleSpam() {
    const next = !item.isSpam;
    if (await setSpamAndToast(item.id, next)) onSpamChanged(item.id, next);
  }

  return (
    <li
      data-index={index}
      className={cn(
        'group/row flex w-full items-stretch gap-3 px-4 py-3 transition-colors',
        isSelected ? 'bg-joy-selected' : 'hover:bg-joy-hover',
        isActive && 'ring-1 ring-joy-focus/60 ring-inset',
        selectionMode && isChecked && 'bg-joy-accent-soft',
      )}
    >
      {selectionMode && (
        <input
          type="checkbox"
          data-row-control="checkbox"
          checked={isChecked}
          onChange={onToggleSelect}
          onFocus={onFocus}
          aria-label={`Select mail from ${display}`}
          className="mt-2.5 size-4 shrink-0 accent-joy-accent outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus"
        />
      )}

      <button
        type="button"
        data-row-control="primary"
        aria-current={isSelected ? 'true' : undefined}
        onClick={selectionMode ? onToggleSelect : onClick}
        onFocus={onFocus}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 rounded-sm text-left outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-joy-focus"
      >
        <span
          aria-hidden
          className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-joy-on-accent"
          style={{ backgroundColor: colorFromString(item.fromAddr) }}
        >
          {initials(item.fromName, item.fromAddr)}
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className={cn('truncate text-sm text-joy-fg', isSelected ? 'font-semibold' : 'font-medium')}>
              <Highlight text={display} query={query} />
            </span>
            <time dateTime={when} className="shrink-0 text-xs text-joy-muted tabular-nums">
              {formatListDate(when)}
            </time>
          </span>

          <span className="mt-0.5 block truncate text-sm text-joy-fg-secondary">
            {item.subject ? (
              <Highlight text={item.subject} query={query} />
            ) : (
              <span className="italic text-joy-muted">(no subject)</span>
            )}
          </span>

          <span className="mt-0.5 flex items-center gap-2">
            <span className="truncate text-xs text-joy-muted">{item.snippet || ' '}</span>
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              {item.hasAttachments && (
                <Paperclip aria-label="Has attachments" className="size-3.5 text-joy-muted" />
              )}
              {item.isSpam && (
                <Badge variant="err">
                  <ShieldAlert className="size-3" aria-hidden /> Spam
                </Badge>
              )}
            </span>
          </span>
        </span>
      </button>

      {/* Right action column: star (top), overflow menu (bottom-right). */}
      <div className="flex shrink-0 flex-col items-center justify-between self-stretch">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={item.isFavorite ? `Unstar ${rowContext}` : `Star ${rowContext}`}
          aria-pressed={item.isFavorite}
          title={item.isFavorite ? 'Remove from Starred' : 'Add to Starred'}
          onClick={() => onToggleFavorite(item.id, !item.isFavorite)}
          onFocus={onFocus}
          className={cn(
            item.isFavorite
              ? 'text-joy-warn hover:text-joy-warn'
              : 'text-joy-faint hover:text-joy-warn lg:[@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 [[data-pointer="coarse"]_&]:opacity-100',
          )}
        >
          <Star className={cn('size-4', item.isFavorite && 'fill-current')} aria-hidden />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`More actions for ${rowContext}`}
              onFocus={onFocus}
              className="text-joy-muted hover:text-joy-fg lg:[@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [[data-pointer='coarse']_&]:opacity-100"
            >
              <MoreVertical className="size-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onToggleFavorite(item.id, !item.isFavorite)}>
              <Star className={cn('size-4', item.isFavorite && 'fill-current text-joy-warn')} />
              {item.isFavorite ? 'Remove star' : 'Star'}
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <a href={api.rawUrl(item.id)} download>
                <Download className="size-4" /> Download .eml
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void handleToggleSpam()}>
              {item.isSpam ? <ShieldCheck className="size-4" /> : <ShieldAlert className="size-4" />}
              {item.isSpam ? 'Not spam' : 'Mark as spam'}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!item.fromAddr}
              onSelect={() => void handleBlock()}
            >
              <Ban className="size-4" /> Block sender
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onRequestDelete(item)}>
              <Trash2 className="size-4" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}
