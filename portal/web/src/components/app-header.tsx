import { Mail, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SettingsDialog } from '@/components/settings-dialog';
import { ThemeToggle } from '@/components/theme-toggle';
import { cn } from '@/lib/utils';

interface Props {
  onFetchNow: () => void;
  isFetching: boolean;
  showRemoteImages: boolean;
  onShowRemoteImagesChange: (value: boolean) => void;
}

/**
 * The top app bar: branding plus the global actions (fetch, settings, theme).
 * Search now lives above the mail list (Outlook-style), so it's no longer here.
 */
export function AppHeader({
  onFetchNow,
  isFetching,
  showRemoteImages,
  onShowRemoteImagesChange,
}: Props) {
  return (
    <header className="flex min-h-(--joy-header) shrink-0 items-center border-b border-joy-border bg-joy-bg">
      <div className="flex w-full items-center gap-3 px-4 py-1.5">
        <div className="flex shrink-0 items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-joy-accent text-joy-on-accent">
            <Mail className="size-4" />
          </span>
          <span className="text-sm font-semibold text-joy-fg">MailHub</span>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button
            variant="outline"
            onClick={onFetchNow}
            disabled={isFetching}
            aria-label="Fetch now"
          >
            <RefreshCw className={cn('size-4', isFetching && 'animate-spin')} />
            <span className="hidden sm:inline">Fetch now</span>
          </Button>
          <SettingsDialog
            showRemoteImages={showRemoteImages}
            onShowRemoteImagesChange={onShowRemoteImagesChange}
          />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
