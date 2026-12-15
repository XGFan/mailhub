import {
  AttachmentSchema, MailDetailSchema, MailListItemSchema, MailSortSchema, SearchFieldSchema,
  type MailDetail, type MailListItem,
} from '@mailhub/shared';
import { z } from 'zod';
import { PageQuery, pageSchema } from './joy-api';

const flag = z.enum(['true', 'false', '1', '0']).default('false');
export const SearchQuery = PageQuery.extend({
  q: z.string().trim().optional().describe('Case-insensitive substring. Omit to list mail.'),
  field: SearchFieldSchema.default('all').describe('Match the recipient, sender, subject or all three.'),
  sort: MailSortSchema.default('date-desc'),
  include_spam: flag.describe('Include mail marked as spam.'),
  favorite: flag.describe('Show only starred mail.'),
}).strict();

export const Id = z.guid();
const item = MailListItemSchema.shape;
const Mail = z.strictObject({
  id: Id,
  from_addr: item.fromAddr,
  from_name: item.fromName,
  to_addr: item.toAddr,
  subject: item.subject,
  snippet: item.snippet,
  sent_at: z.iso.datetime().nullable().describe('Header Date, if available.'),
  received_at: z.iso.datetime(),
  has_attachments: item.hasAttachments,
  is_spam: z.boolean(),
  is_favorite: item.isFavorite,
}).meta({ id: 'Mail' });

export const MailPage = pageSchema(Mail).meta({ id: 'MailPage' });
const attachment = AttachmentSchema.shape;
const detail = MailDetailSchema.shape;
export const Detail = Mail.extend({
  html_sanitized: detail.htmlSanitized,
  text_body: detail.textBody,
  auth_results: detail.authResults,
  envelope_from: z.string().optional(),
  reply_to_addr: z.string().optional(),
  reply_to_name: detail.replyToName,
  attachments: z.array(z.strictObject({
    id: Id.describe('Download with GET /v1/attachments/{id}.'),
    filename: attachment.filename,
    mime_type: attachment.mimeType,
    size_bytes: attachment.sizeBytes,
    is_inline: attachment.isInline,
  })),
}).meta({ id: 'MailDetail' });

export const Favorite = z.strictObject({ id: Id, is_favorite: z.boolean() }).meta({ id: 'Favorite' });
export const Download = z.file();

export function clientMail(m: MailListItem): z.infer<typeof Mail> {
  return {
    id: m.id,
    from_addr: m.fromAddr,
    from_name: m.fromName,
    to_addr: m.toAddr,
    subject: m.subject,
    snippet: m.snippet,
    sent_at: m.date,
    received_at: m.receivedAt,
    has_attachments: m.hasAttachments,
    is_spam: m.isSpam,
    is_favorite: m.isFavorite,
  };
}

export function clientDetail(m: MailDetail): z.infer<typeof Detail> {
  return {
    ...clientMail(m),
    html_sanitized: m.htmlSanitized,
    text_body: m.textBody,
    auth_results: m.authResults,
    envelope_from: m.envelopeFrom,
    reply_to_addr: m.replyToAddr,
    reply_to_name: m.replyToName,
    attachments: m.attachments.map(a => ({
      id: a.id,
      filename: a.filename,
      mime_type: a.mimeType,
      size_bytes: a.sizeBytes,
      is_inline: a.isInline,
    })),
  };
}
