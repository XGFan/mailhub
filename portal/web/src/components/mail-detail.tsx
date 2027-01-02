import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  ArrowLeft,
  Ban,
  Download,
  ImageIcon,
  ImageOff,
  MailX,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import type { BlockRuleType, RuleAction } from '@mailhub/shared';
import { ApiError, api } from '@/lib/api';
import { addRuleAndToast, setSpamAndToast } from '@/lib/block-actions';
import { domainOf } from '@/lib/block-rules';
import { useMailDetail } from '@/hooks/use-mail-detail';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { MailAttachments } from '@/components/mail-attachments';
import { MailHtmlView } from '@/components/mail-html-view';
import { DetailPlaceholder, DetailSkeleton, ErrorState } from '@/components/states';
import { cn } from '@/lib/utils';
import { colorFromString, formatFullDate, initials } from '@/lib/format';

interface Props {
  id: string | null;
  /** Bumped by the app when the open mail changed elsewhere; refetches it. */
  version: number;
  /** Global "show remote images" setting; per-mail override is additive. */
  showRemoteImages: boolean;
  isMobile: boolean;
  onBack: () => void;
  /** Called after a star toggle succeeds so the list can resync. */
  onFavoriteChanged: () => void;
  /** Called after a successful delete so the caller can clear selection + resync. */
  onDeleted: (id: string) => void;
  /** Called after this mail moved to or out of spam. */
  onSpamChanged: (id: string, isSpam: boolean) => void;
  /** Optional ref attached to the mobile Back button for focus restoration. */
  backButtonRef?: RefObject<HTMLButtonElement | null>;
  /** Called when the delete confirmation dialog closes after deleting the open message. */
  onRestoreListFocus?: () => void;
}

export function MailDetailPane({
  id,
  version,
  showRemoteImages,
  isMobile,
  onBack,
  onFavoriteChanged,
  onDeleted,
  onSpamChanged,
  backButtonRef,
  onRestoreListFocus,
}: Props) {
  const { data, isStale, isLoading, isError, errorMessage, reload } = useMailDetail(id, version);
  const [remoteOverride, setRemoteOverride] = useState(false);
  // Optimistic star state so the toggle feels instant; null ⇒ use server value.
  const [favoriteOverride, setFavoriteOverride] = useState<boolean | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletedOnCloseRef = useRef(false);

  // Reset per-message overrides whenever a new message opens.
  useEffect(() => {
    setRemoteOverride(false);
    setConfirmOpen(false);
  }, [id]);

  // Freshly loaded data carries the current star state, so drop the override then.
  useEffect(() => {
    setFavoriteOverride(null);
  }, [data]);

  async function handleToggleFavorite() {
    if (!data) return;
    const next = !(favoriteOverride ?? data.isFavorite);
    setFavoriteOverride(next);
    try {
      await api.setFavorite(data.id, next);
      onFavoriteChanged();
    } catch (err) {
      setFavoriteOverride(!next); // revert
      toast.error(err instanceof ApiError ? err.message : 'Failed to update star');
    }
  }

  // Add a rule from the reading pane; this message moves to or out of spam with it.
  async function handleRule(action: RuleAction, ruleType: BlockRuleType, value: string) {
    if (!data) return;
    const isSpam = await addRuleAndToast(action, ruleType, value, {
      id: data.id,
      isFavorite: favoriteOverride ?? data.isFavorite,
      isSpam: data.isSpam,
    });
    if (isSpam !== null) onSpamChanged(data.id, isSpam);
  }

  async function handleToggleSpam() {
    if (!data) return;
    const next = !data.isSpam;
    if (await setSpamAndToast(data.id, next)) onSpamChanged(data.id, next);
  }

  async function handleDelete() {
    if (!data) return;
    setDeleting(true);
    try {
      await api.deleteMail(data.id);
      toast.success('Message deleted');
      deletedOnCloseRef.current = true;
      setConfirmOpen(false);
      onDeleted(data.id);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to delete message');
      setConfirmOpen(false);
    } finally {
      setDeleting(false);
    }
  }

  if (!id) return <DetailPlaceholder />;

  if (isLoading) {
    return (
      <Frame isMobile={isMobile} onBack={onBack} backButtonRef={backButtonRef}>
        <DetailSkeleton />
      </Frame>
    );
  }

  if (isError || !data) {
    return (
      <Frame isMobile={isMobile} onBack={onBack} backButtonRef={backButtonRef}>
        <ErrorState message={errorMessage} onRetry={reload} />
      </Frame>
    );
  }

  const allowRemote = showRemoteImages || remoteOverride;
  const display = data.fromName?.trim() || data.fromAddr;
  const senderDomain = domainOf(data.fromAddr);
  const isFavorite = favoriteOverride ?? data.isFavorite;
  const when = data.date ?? data.receivedAt;
  const hasHtml = Boolean(data.htmlSanitized);

  return (
    <Frame isMobile={isMobile} onBack={onBack} backButtonRef={backButtonRef}>
      <div className="flex h-full min-h-0 flex-col">
        {/* Header */}
        <div className="space-y-3 border-b border-joy-border px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <h1 className="min-w-0 flex-1 break-words text-(length:--joy-title-lg) leading-(--joy-title-lg-leading) font-semibold tracking-[-0.01em] text-joy-fg">
              {data.subject || <span className="italic text-joy-muted">(no subject)</span>}
            </h1>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                onClick={handleToggleFavorite}
                // A pending refetch would overwrite a newer star.
                disabled={isStale}
                aria-label={isFavorite ? 'Unstar' : 'Star'}
                aria-pressed={isFavorite}
                title={isFavorite ? 'Remove from Starred' : 'Add to Starred'}
                className={cn(isFavorite && 'text-joy-warn')}
              >
                <Star className={cn('size-4', isFavorite && 'fill-current')} />
              </Button>
              <Button asChild variant="outline">
                <a href={api.rawUrl(data.id)} download aria-label="Download original .eml">
                  <Download className="size-4" />
                  <span className="hidden sm:inline">Download .eml</span>
                </a>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    // Its actions depend on the mail's current star and spam state.
                    disabled={isStale}
                    aria-label="Spam and rules"
                    title="Spam and rules"
                    className="text-joy-muted hover:text-joy-err-text"
                  >
                    <Ban className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-w-[calc(100vw-1rem)]">
                  <DropdownMenuItem onSelect={() => void handleToggleSpam()}>
                    {data.isSpam ? (
                      <ShieldCheck className="size-4" />
                    ) : (
                      <ShieldAlert className="size-4" />
                    )}
                    {data.isSpam ? 'Not spam' : 'Mark as spam'}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={!data.fromAddr}
                    onSelect={() => void handleRule('block', 'address', data.fromAddr)}
                  >
                    <Ban className="size-4" /> Block sender
                  </DropdownMenuItem>
                  {senderDomain && (
                    <DropdownMenuItem
                      onSelect={() => void handleRule('block', 'domain', senderDomain)}
                    >
                      <Ban className="size-4" />
                      <span className="truncate">Block domain ({senderDomain})</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    disabled={!data.toAddr}
                    onSelect={() => void handleRule('block', 'recipient', data.toAddr)}
                  >
                    <MailX className="size-4" />
                    <span className="truncate">Block mail to {data.toAddr}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={!data.fromAddr}
                    onSelect={() => void handleRule('allow', 'address', data.fromAddr)}
                  >
                    <ShieldCheck className="size-4" /> Allow sender
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setConfirmOpen(true)}
                aria-label="Delete message"
                title="Delete message"
                className="text-joy-muted hover:text-joy-err-text"
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span
              aria-hidden
              className="flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-joy-on-accent"
              style={{ backgroundColor: colorFromString(data.fromAddr) }}
            >
              {initials(data.fromName, data.fromAddr)}
            </span>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-medium text-joy-fg">{display}</span>
                {isFavorite && (
                  <Star
                    className="size-3.5 shrink-0 fill-current text-joy-warn"
                    aria-label="Starred"
                  />
                )}
                {data.isSpam && (
                  <Badge variant="err" className="gap-1">
                    <ShieldAlert className="size-3" aria-hidden /> Spam
                  </Badge>
                )}
              </div>
              <div className="truncate text-xs text-joy-muted">
                {data.fromName ? `${data.fromAddr} · ` : ''}to {data.toAddr}
              </div>
              {data.replyToAddr && (
                <div className="truncate text-xs text-joy-muted">
                  Reply-To:{' '}
                  {data.replyToName
                    ? `${data.replyToName} <${data.replyToAddr}>`
                    : data.replyToAddr}
                </div>
              )}
              {data.envelopeFrom && (
                <div className="truncate text-xs text-joy-muted">
                  Return-Path: {data.envelopeFrom}
                </div>
              )}
            </div>
            <time dateTime={when} className="shrink-0 text-right text-xs text-joy-muted tabular-nums">
              {formatFullDate(when)}
            </time>
          </div>
        </div>

        {/* Remote-image notice */}
        {hasHtml && !allowRemote && (
          <div className="flex items-center justify-between gap-3 border-b border-joy-border bg-joy-bg-subtle px-5 py-2 text-xs text-joy-muted">
            <span className="flex items-center gap-2">
              <ImageOff className="size-4 shrink-0" aria-hidden />
              Remote images are blocked to protect your privacy.
            </span>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => setRemoteOverride(true)}
            >
              <ImageIcon className="size-3.5" aria-hidden /> Load images
            </Button>
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1">
          {hasHtml ? (
            <MailHtmlView html={data.htmlSanitized as string} allowRemote={allowRemote} subject={data.subject} />
          ) : (
            <ScrollArea className="h-full">
              <div className="px-5 py-4">
                {data.textBody ? (
                  <pre className="whitespace-pre-wrap break-words font-sans text-md text-joy-fg">
                    {data.textBody}
                  </pre>
                ) : (
                  <p className="text-sm italic text-joy-muted">
                    This message has no readable content.
                  </p>
                )}
              </div>
            </ScrollArea>
          )}
        </div>

        {/* Attachments */}
        {data.attachments.some((a) => !a.isInline) && (
          <div className="border-t border-joy-border px-5 py-3">
            <MailAttachments attachments={data.attachments} />
          </div>
        )}
      </div>

      <Dialog open={confirmOpen} onOpenChange={(open) => !deleting && setConfirmOpen(open)}>
        <DialogContent
          className="sm:max-w-sm"
          onCloseAutoFocus={(event) => {
            if (deletedOnCloseRef.current) {
              event.preventDefault();
              deletedOnCloseRef.current = false;
              onRestoreListFocus?.();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Delete this message?</DialogTitle>
            <DialogDescription>
              This permanently removes the message, its attachments, and the archived
              original from the server. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="destructive-solid" onClick={handleDelete} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Frame>
  );
}

function Frame({
  children,
  isMobile,
  onBack,
  backButtonRef,
}: {
  children: ReactNode;
  isMobile: boolean;
  onBack: () => void;
  backButtonRef?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <article className="flex h-full min-h-0 flex-col" aria-label="Message">
      {isMobile && (
        <div className="flex items-center border-b border-joy-border px-2 py-2">
          <Button ref={backButtonRef} variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="size-4" /> Back
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1">{children}</div>
    </article>
  );
}
