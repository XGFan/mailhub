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
  item: MailListItem;
  optionId: string;
  isSelected: boolean;
  isActive: boolean;
  query: string;
  /** When true the row toggles its checkbox instead of opening the mail. */
  selectionMode: boolean;
  /** Whether this row is checked in multi-select mode. */
  isChecked: boolean;
  onClick: () => void;
  onToggleSelect: () => void;
  onToggleFavorite: (id: string, next: boolean) => void;
  /** Ask the list to confirm+delete this single mail (via the shared dialog). */
  onRequestDelete: (item: MailListItem) => void;
  /** Called after this mail moved to or out of spam, so the app can resync. */
  onSpamChanged: (id: string, isSpam: boolean) => void;
}

/**
 * A single row in the message list. Rendered as a `role="option"` element (a div,
 * not a button, so the star toggle, checkbox, and the actions menu can nest
 * without invalid nested interactives). The overflow (⋯) menu sits at the
 * bottom-right, Outlook-style, and pops per-row actions.
 */
export function MailListRow({
  item,
  optionId,
  isSelected,
  isActive,
  query,
  selectionMode,
  isChecked,
  onClick,
  onToggleSelect,
  onToggleFavorite,
  onRequestDelete,
  onSpamChanged,
}: Props) {
  const display = item.fromName?.trim() || item.fromAddr;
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
    <div
      id={optionId}
      role="option"
      aria-selected={isSelected}
      tabIndex={-1}
      onClick={selectionMode ? onToggleSelect : onClick}
      className={cn(
        'group/row flex w-full cursor-pointer gap-3 px-4 py-3 text-left transition-colors outline-none',
        isSelected ? 'bg-joy-selected' : 'hover:bg-joy-hover',
        isActive && 'ring-1 ring-joy-focus/60 ring-inset',
        selectionMode && isChecked && 'bg-joy-accent-soft',
      )}
    >
      {selectionMode && (
        <input
          type="checkbox"
          checked={isChecked}
          onChange={onToggleSelect}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Select mail from ${display}`}
          className="mt-2.5 size-4 shrink-0 accent-joy-accent outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus"
        />
      )}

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

      {/* Right action column: star (top), overflow menu (bottom-right). */}
      <span className="flex shrink-0 flex-col items-center justify-between self-stretch">
        <button
          type="button"
          aria-label={item.isFavorite ? 'Unstar' : 'Star'}
          aria-pressed={item.isFavorite}
          title={item.isFavorite ? 'Remove from Starred' : 'Add to Starred'}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(item.id, !item.isFavorite);
          }}
          className={cn(
            'rounded-sm p-1 transition-colors outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus',
            item.isFavorite
              ? 'text-joy-warn'
              : 'text-joy-faint opacity-0 hover:text-joy-warn group-hover/row:opacity-100 focus-visible:opacity-100',
          )}
        >
          <Star className={cn('size-4', item.isFavorite && 'fill-current')} aria-hidden />
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="More actions"
              onClick={(e) => e.stopPropagation()}
              className="rounded-sm p-1 text-joy-muted opacity-0 transition-colors outline-none hover:bg-joy-hover hover:text-joy-fg focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus group-hover/row:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreVertical className="size-4" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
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
      </span>
    </div>
  );
}
