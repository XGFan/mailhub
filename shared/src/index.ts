/**
 * @mailhub/shared — the MailHub API contract.
 *
 * Zod schemas are the single source of truth for every request and response
 * shape. The portal backend (portal/server) validates request bodies with them
 * and generates its OpenAPI document (served at `GET /api/openapi.json`) from
 * them, field descriptions included; the web client (portal/web) imports only
 * the inferred types (`import type`) from this root entry so zod never reaches
 * its bundle (Zod-free subpaths such as `@mailhub/shared/block-rules` may be
 * imported at runtime).
 *
 * Field semantics are derived from the approved plan (§5.3 API / §5.4 data
 * model). Notably, `toAddr` is the *envelope* recipient (what the address
 * actually received — authoritative for recipient search), and `date` is the
 * parsed header date which may be missing, whereas `receivedAt` is always
 * present (derived from the R2 object key epoch, spoof-proof).
 */
import { z } from 'zod';

// `meta` instead of z.uuid() / z.iso.datetime(): those document a long regex
// pattern, and responses are never validated against these schemas anyway.
const uuid = (description: string) => z.string().meta({ format: 'uuid', description });
const dateTime = (description: string) =>
  z.string().meta({ format: 'date-time', description });

/** A single row in the mail list / search results. */
export const MailListItemSchema = z
  .object({
    id: uuid('Server-generated UUID.'),
    fromAddr: z.string().meta({
      description:
        'Header From address (the human-meaningful sender); the SMTP envelope sender only when the header is absent. May be empty.',
    }),
    fromName: z
      .string()
      .optional()
      .meta({ description: 'Display name from the From header; omitted when there is none.' }),
    toAddr: z.string().meta({
      description: 'Envelope recipient: the address that actually received this mail.',
    }),
    subject: z.string().meta({ description: 'RFC 2047-decoded subject; may be empty.' }),
    snippet: z.string().meta({
      description: 'Plain-text preview: first ~140 characters, HTML stripped, whitespace collapsed.',
    }),
    date: z.string().nullable().meta({
      format: 'date-time',
      description: 'Header Date (set by the sender), or null when absent or unparseable.',
    }),
    receivedAt: dateTime('When MailHub received the mail; always present.'),
    hasAttachments: z
      .boolean()
      .meta({ description: 'Whether the mail has one or more non-inline attachments.' }),
    isSpam: z.boolean().meta({
      description:
        'Mail that matched a block rule, failed sender authentication, or was marked as spam by the user. Spam is left out of lists unless includeSpam is set.',
    }),
    isFavorite: z.boolean().meta({
      description: 'Starred by the user; starred mail is exempt from the retention auto-purge.',
    }),
  })
  .meta({ id: 'MailListItem' });
export type MailListItem = z.infer<typeof MailListItemSchema>;

/** Metadata for a single parsed attachment (bytes served separately). */
export const AttachmentSchema = z
  .object({
    id: uuid('Download the bytes with GET /api/attachments/{id}.'),
    filename: z.string().meta({
      description: 'Original filename, for display only (never used as a path); may be empty.',
    }),
    mimeType: z.string().meta({
      description: 'Declared MIME type; downloads are always sent as application/octet-stream.',
    }),
    sizeBytes: z.number().int().meta({ description: 'Size in bytes.' }),
    isInline: z.boolean().meta({
      description: 'An inline (cid:) part referenced by the HTML body, not a regular attachment.',
    }),
  })
  .meta({ id: 'Attachment' });
export type Attachment = z.infer<typeof AttachmentSchema>;

/** Full mail detail returned by GET /api/mails/:id. */
export const MailDetailSchema = MailListItemSchema.extend({
  htmlSanitized: z.string().nullable().meta({
    description:
      'Server-sanitized HTML body (scripts, styles, forms and event handlers removed; remote image URLs kept), or null.',
  }),
  textBody: z.string().nullable().meta({ description: 'Plain-text body, or null.' }),
  attachments: z
    .array(AttachmentSchema)
    .meta({ description: 'All attachments, inline and regular.' }),
  authResults: z.string().optional().meta({
    description: 'Raw Authentication-Results header (SPF/DKIM/DMARC); omitted when absent.',
  }),
  envelopeFrom: z.string().optional().meta({
    description:
      'SMTP envelope sender (MAIL FROM / Return-Path, e.g. a bounce address); present only when it differs from fromAddr.',
  }),
  replyToAddr: z.string().optional().meta({
    description: 'Reply-To address; present only when set and different from fromAddr.',
  }),
  replyToName: z
    .string()
    .optional()
    .meta({ description: 'Display name from the Reply-To header, if any.' }),
}).meta({ id: 'MailDetail' });
export type MailDetail = z.infer<typeof MailDetailSchema>;

/** Which column(s) a search query targets. `all` ORs to/from/subject. */
export const SearchFieldSchema = z.enum(['all', 'to', 'from', 'subject']);
export type SearchField = z.infer<typeof SearchFieldSchema>;

/** Sort order for the mail list: newest-first (default) or oldest-first. */
export const MailSortSchema = z.enum(['date-desc', 'date-asc']);
export type MailSort = z.infer<typeof MailSortSchema>;

/** Query parameters accepted by GET /api/mails. */
export interface SearchQuery {
  /** Free-text substring (case-insensitive). Omit/empty ⇒ list newest. */
  q?: string;
  /** Target field; defaults to `all`. */
  field?: SearchField;
  /** Sort order; defaults to `date-desc` (newest first). */
  sort?: MailSort;
  /** 1-based page number; defaults to 1. */
  page?: number;
  /** Page size; defaults to 50, bounded to a server maximum (100). */
  pageSize?: number;
  /** Include spam/junk in results; defaults to false. */
  includeSpam?: boolean;
  /** Restrict results to starred mail only; defaults to false. */
  favorite?: boolean;
}

/** Paginated response from GET /api/mails. */
export const SearchResponseSchema = z
  .object({
    items: z.array(MailListItemSchema),
    page: z.number().int().meta({ description: '1-based page number.' }),
    pageSize: z.number().int(),
    total: z.number().int().meta({ description: 'Matching mails across all pages.' }),
  })
  .meta({ id: 'SearchResponse' });
export type SearchResponse = z.infer<typeof SearchResponseSchema>;

/** Response from POST /api/ingest/run (the manual "Fetch now" trigger). */
export const IngestRunResponseSchema = z
  .object({
    started: z.boolean().meta({ description: 'Whether this call started a new ingest pass.' }),
    alreadyRunning: z.boolean().meta({
      description: 'A pass was already running, so this call started nothing.',
    }),
    processed: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Number of messages processed, when known.' }),
  })
  .meta({ id: 'IngestRunResponse' });
export type IngestRunResponse = z.infer<typeof IngestRunResponseSchema>;

/** Request body of PUT /api/mails/:id/favorite (the star toggle). */
export const FavoriteRequestSchema = z
  .object({ favorite: z.boolean().meta({ description: 'true stars the mail, false unstars it.' }) })
  .meta({ id: 'FavoriteRequest' });
export type FavoriteRequest = z.infer<typeof FavoriteRequestSchema>;

/** Response from PUT /api/mails/:id/favorite (the star toggle). */
export const FavoriteResponseSchema = z
  .object({ id: uuid('The mail.'), isFavorite: z.boolean() })
  .meta({ id: 'FavoriteResponse' });
export type FavoriteResponse = z.infer<typeof FavoriteResponseSchema>;

/** Request body of PUT /api/mails/:id/spam (Mark as spam / Not spam). */
export const SpamRequestSchema = z
  .object({ spam: z.boolean().meta({ description: 'true moves the mail to spam, false out of it.' }) })
  .meta({ id: 'SpamRequest' });
export type SpamRequest = z.infer<typeof SpamRequestSchema>;

/** Response from PUT /api/mails/:id/spam. */
export const SpamResponseSchema = z
  .object({ id: uuid('The mail.'), isSpam: z.boolean() })
  .meta({ id: 'SpamResponse' });
export type SpamResponse = z.infer<typeof SpamResponseSchema>;

/** Client-configurable portal settings. */
export const PortalSettingsSchema = z
  .object({
    showRemoteImages: z.boolean().meta({
      description:
        'When true, remote images in HTML mail load in the web UI (client-side, never fetched by the server).',
    }),
  })
  .meta({ id: 'PortalSettings' });
export type PortalSettings = z.infer<typeof PortalSettingsSchema>;

/**
 * What a rule matches against: the sender's full address, the sender's domain
 * (which also covers all of its subdomains), or the address the mail was sent to.
 */
export const BlockRuleTypeSchema = z.enum(['address', 'domain', 'recipient']).meta({
  description:
    'address: that exact sender address. domain: the sender domain and all of its subdomains. recipient: the exact address the mail was sent to.',
});
export type BlockRuleType = z.infer<typeof BlockRuleTypeSchema>;

/** What happens to matching mail. */
export const RuleActionSchema = z.enum(['block', 'allow']).meta({
  description:
    'block: the mail is archived as spam. allow: a DMARC-verified sender is exempt from less specific block rules.',
});
export type RuleAction = z.infer<typeof RuleActionSchema>;

/** A single block (拒收) or allow rule, applied at ingest time. */
export const BlockRuleSchema = z
  .object({
    id: uuid('Server-generated UUID.'),
    ruleType: BlockRuleTypeSchema,
    action: RuleActionSchema,
    value: z.string().meta({
      description: 'Lowercased address ("a@example.com") or bare domain ("example.com").',
    }),
    createdAt: dateTime('When the rule was created.'),
  })
  .meta({ id: 'BlockRule' });
export type BlockRule = z.infer<typeof BlockRuleSchema>;

/** Request body of POST /api/block-rules. */
export const CreateBlockRuleRequestSchema = z
  .object({
    ruleType: BlockRuleTypeSchema,
    action: RuleActionSchema.default('block'),
    value: z.string().max(320).meta({
      description:
        'A full address for address and recipient rules, a bare dotted domain for domain rules; trimmed and lowercased by the server.',
      examples: ['alice@example.com', 'example.com'],
    }),
  })
  .refine((r) => r.ruleType !== 'recipient' || r.action === 'block', {
    message: 'recipient rules can only block',
  })
  .meta({ id: 'CreateBlockRuleRequest' });
export type CreateBlockRuleRequest = z.infer<typeof CreateBlockRuleRequestSchema>;

/** Response from GET /api/block-rules (newest first). */
export const BlockRulesResponseSchema = z
  .object({ rules: z.array(BlockRuleSchema) })
  .meta({ id: 'BlockRulesResponse' });
export type BlockRulesResponse = z.infer<typeof BlockRulesResponseSchema>;
