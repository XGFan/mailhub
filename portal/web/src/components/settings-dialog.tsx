import { useEffect, useState, type FormEvent } from 'react';
import { Settings, Trash2 } from 'lucide-react';
import type { BlockRuleType, RuleAction } from '@mailhub/shared';
import { ApiError, getStoredApiKey, setStoredApiKey } from '@/lib/api';
import { normalizeBlockValue, validateBlockValue } from '@/lib/block-rules';
import { useBlockRules, type BlockRulesState } from '@/hooks/use-block-rules';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { LiveRegion } from '@/components/ui/live-region';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

const RULE_TYPE_LABELS: Record<BlockRuleType, string> = {
  address: 'Sender',
  domain: 'Domain',
  recipient: 'Recipient',
};

interface Props {
  showRemoteImages: boolean;
  onShowRemoteImagesChange: (value: boolean) => void;
}

/** Gear button opening portal settings: remote images, mail rules, API key. */
export function SettingsDialog({ showRemoteImages, onShowRemoteImagesChange }: Props) {
  const [open, setOpen] = useState(false);
  const blockRules = useBlockRules();

  // Load rules when the dialog opens (lazy — not on app mount). `refresh` is a
  // stable useCallback so this only re-runs on open changes.
  useEffect(() => {
    if (open) void blockRules.refresh();
  }, [open, blockRules.refresh]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Settings">
          <Settings className="size-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>
            Preferences are stored on the portal and apply to every message.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-start justify-between gap-4 rounded-lg border border-joy-border p-4">
          <div className="space-y-1">
            <label htmlFor="show-remote-images" className="text-sm font-medium text-joy-fg">
              Show remote images
            </label>
            <p className="text-xs text-joy-muted">
              Load externally-hosted images in HTML mail. This reveals your IP to senders and can
              confirm your address to trackers. Images are fetched by your browser only, never the
              server.
            </p>
          </div>
          <Switch
            id="show-remote-images"
            checked={showRemoteImages}
            onCheckedChange={onShowRemoteImagesChange}
          />
        </div>

        <BlockRulesSection state={blockRules} />

        <ApiKeySection onSaved={() => void blockRules.refresh()} />
      </DialogContent>
    </Dialog>
  );
}

/** "Block and allow rules" section: list rules + an inline add form. */
function BlockRulesSection({ state }: { state: BlockRulesState }) {
  const { rules, isLoading, error, add, remove } = state;
  const [ruleType, setRuleType] = useState<BlockRuleType>('address');
  const [action, setAction] = useState<RuleAction>('block');
  const [value, setValue] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    const validationError = validateBlockValue(ruleType, value);
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await add(ruleType, normalizeBlockValue(value), action);
      setValue('');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setFormError('This rule already exists');
      else if (err instanceof ApiError && err.status === 400) setFormError('Invalid value');
      else setFormError(err instanceof ApiError ? err.message : 'Failed to add rule');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRemove(id: string) {
    try {
      await remove(id);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Failed to remove rule');
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-joy-border p-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-joy-fg">Block and allow rules</h3>
        <p className="text-xs text-joy-muted">
          Incoming mail that matches a block rule goes to spam. An allowed sender skips less specific
          block rules when the mail passes DMARC. Archived mail is not affected.
        </p>
      </div>

      <form onSubmit={handleAdd} className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          value={ruleType}
          onValueChange={(v) => v && setRuleType(v as BlockRuleType)}
          aria-label="Rule type"
          className="shrink-0"
        >
          <ToggleGroupItem value="address">Sender</ToggleGroupItem>
          <ToggleGroupItem value="domain">Domain</ToggleGroupItem>
          <ToggleGroupItem value="recipient" disabled={action === 'allow'}>
            Recipient
          </ToggleGroupItem>
        </ToggleGroup>
        <ToggleGroup
          type="single"
          value={action}
          onValueChange={(v) => v && setAction(v as RuleAction)}
          aria-label="Rule action"
          className="shrink-0"
        >
          <ToggleGroupItem value="block">Block</ToggleGroupItem>
          <ToggleGroupItem value="allow" disabled={ruleType === 'recipient'}>
            Allow
          </ToggleGroupItem>
        </ToggleGroup>
        {/* Wraps as one unit, so Add never ends up alone on a line. */}
        <FormField error={formError} className="min-w-60 flex-1 space-y-1.5">
          {(field) => (
            <div className="flex items-center gap-2">
              <Input
                {...field}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  setFormError(null);
                }}
                placeholder={ruleType === 'domain' ? 'example.com' : 'name@example.com'}
                aria-label="Address or domain"
                className="flex-1"
              />
              <Button type="submit" disabled={submitting || !value.trim()}>
                Add
              </Button>
            </div>
          )}
        </FormField>
      </form>

      <LiveRegion
        as="p"
        srOnly={!isLoading}
        className={isLoading ? 'text-xs text-joy-muted' : undefined}
      >
        {isLoading ? 'Loading…' : ''}
      </LiveRegion>
      <LiveRegion
        as="p"
        politeness="assertive"
        srOnly={isLoading || !error}
        className={!isLoading && error ? 'text-xs text-joy-err-text' : undefined}
      >
        {!isLoading && error ? error : ''}
      </LiveRegion>

      {!isLoading && !error && (
        rules.length === 0 ? (
          <p className="text-xs text-joy-muted">No rules yet.</p>
        ) : (
          <ul className="divide-y divide-joy-border">
            {rules.map((rule) => (
              <li
                key={rule.id}
                className="flex min-h-(--joy-row) items-center gap-2 py-1 text-sm"
              >
                <Badge variant={rule.action === 'allow' ? 'ok' : 'secondary'}>
                  {rule.action === 'allow' ? 'Allow' : 'Block'} · {RULE_TYPE_LABELS[rule.ruleType]}
                </Badge>
                <span className="min-w-0 flex-1 truncate text-joy-fg" title={rule.value}>
                  {rule.value}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove rule ${rule.value}`}
                  className="shrink-0 text-joy-muted hover:text-joy-err-text"
                  onClick={() => void handleRemove(rule.id)}
                >
                  <Trash2 className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )
      )}
    </div>
  );
}

/** "API key" section: a client-side-only key sent as the X-API-Key header. */
function ApiKeySection({ onSaved }: { onSaved: () => void }) {
  const [key, setKey] = useState(() => getStoredApiKey());
  const [saved, setSaved] = useState(false);

  function handleSave(e: FormEvent) {
    e.preventDefault();
    setStoredApiKey(key);
    setKey(getStoredApiKey()); // reflect the trimmed/cleared value
    setSaved(true);
    // Retry the block-rules load — an initial 401 (before a key was saved)
    // recovers here without a page reload.
    onSaved();
  }

  return (
    <div className="space-y-2 rounded-lg border border-joy-border p-4">
      <div className="space-y-1">
        <label htmlFor="api-key" className="text-sm font-semibold text-joy-fg">
          API key
        </label>
        <p className="text-xs text-joy-muted">
          Stored only in this browser and sent as the{' '}
          <code className="rounded-sm bg-joy-code-inline-bg px-1 py-0.5 font-mono text-(length:--joy-code)">
            X-API-Key
          </code>{' '}
          header. Needed only when the server has API keys enabled; leave blank otherwise.
        </p>
      </div>
      <div>
        <form onSubmit={handleSave} className="flex items-center gap-2">
          <Input
            id="api-key"
            type="password"
            value={key}
            onChange={(e) => {
              setKey(e.target.value);
              setSaved(false);
            }}
            placeholder="Paste your API key"
            autoComplete="off"
            className="flex-1"
          />
          <Button type="submit">
            Save
          </Button>
        </form>
        <LiveRegion
          as="p"
          srOnly={!saved}
          className={saved ? 'mt-2 text-xs text-joy-ok-text' : undefined}
        >
          {saved ? 'Saved.' : ''}
        </LiveRegion>
      </div>
    </div>
  );
}
