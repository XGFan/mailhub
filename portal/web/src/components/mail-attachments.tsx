import { Download, File as FileIcon, FileArchive, FileText, ImageIcon } from 'lucide-react';
import type { Attachment } from '@mailhub/shared';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/format';

function iconFor(mime: string) {
  if (mime.startsWith('image/')) return ImageIcon;
  if (mime.includes('zip') || mime.includes('compressed') || mime.includes('tar')) return FileArchive;
  if (mime.startsWith('text/') || mime.includes('pdf')) return FileText;
  return FileIcon;
}

/** Downloadable attachment chips (inline `cid:` parts are excluded). */
export function MailAttachments({ attachments }: { attachments: Attachment[] }) {
  const files = attachments.filter((a) => !a.isInline);
  if (files.length === 0) return null;

  return (
    <div>
      <h2 className="mb-2 text-xs font-medium text-joy-muted">
        {files.length} attachment{files.length === 1 ? '' : 's'}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {files.map((a) => {
          const Icon = iconFor(a.mimeType);
          return (
            <li key={a.id} className="min-w-0 max-w-full">
              <a
                href={api.attachmentUrl(a.id)}
                download
                className="flex items-center gap-2 rounded-md border border-joy-border bg-joy-surface px-3 py-2 text-sm text-joy-fg transition-colors outline-none hover:bg-joy-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus"
              >
                <Icon aria-hidden className="size-4 shrink-0 text-joy-muted" />
                <span className="max-w-[220px] truncate">{a.filename || 'attachment'}</span>
                <span className="shrink-0 text-xs text-joy-muted tabular-nums">
                  {formatBytes(a.sizeBytes)}
                </span>
                <Download aria-hidden className="size-3.5 text-joy-muted" />
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
