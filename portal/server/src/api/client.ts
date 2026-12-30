import { FavoriteRequestSchema } from '@mailhub/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { describeRoute, openAPIRouteHandler, resolver } from 'hono-openapi';
import { config } from '../config';
import { clientDetail, Detail, Download, Favorite, Id, MailPage, SearchQuery } from './client-schema';
import { listClientMails } from './client-search';
import {
  apiError, clientAuth, documentation, ErrorSchema, type JoyApiEnv, notFound, onError, parseClientKeys,
} from './joy-api';
import { downloadAttachment, downloadRawMail, getMail, setMailFavorite } from './mail-store';
import { MAX_JSON_BODY_BYTES, rateLimitMiddleware, securityHeaders } from './middleware';
import { ID_PARAMETER, jsonBody, jsonResponse, queryParameters, RATE_LIMIT_NOTE } from './openapi';

const errors = {
  401: jsonResponse('Missing or invalid bearer token.', ErrorSchema),
  404: jsonResponse('Resource not found or client access disabled.', ErrorSchema),
  422: jsonResponse('Invalid request parameters.', ErrorSchema),
  500: jsonResponse('Internal server error.', ErrorSchema),
};
const limited = {
  429: {
    ...jsonResponse('Rate limit exceeded.', ErrorSchema),
    headers: { 'Retry-After': { description: 'Seconds to wait.', schema: { type: 'integer' as const } } },
  },
};

function rateLimit(): MiddlewareHandler<JoyApiEnv> {
  return rateLimitMiddleware<JoyApiEnv>({
    capacity: 30,
    refillPerSec: 10,
    key: (c) => c.get('caller'),
    onLimit: () => {
      throw apiError(429, 'rate_limited', 'Rate limit exceeded', { 'Retry-After': '1' });
    },
  });
}

export function createClientApp(keys: ReadonlyMap<string, string>) {
  const app = new Hono<JoyApiEnv>();
  app.onError(onError);
  app.notFound(notFound);
  app.use('*', securityHeaders);
  app.get('/v1/openapi.json', c => c.redirect('/openapi.json', 302));
  app.use('/v1/*', clientAuth(keys));
  app.use(
    '/v1/*',
    bodyLimit({
      maxSize: MAX_JSON_BODY_BYTES,
      onError: (c) => c.json({ error: 'payload_too_large', message: 'Request body too large' }, 413),
    }),
  );

  app.get('/v1/mails', describeRoute({
    operationId: 'listMails',
    summary: 'List or search archived mail',
    description: `Newest header date first by default, then receipt time. Keep filters and sort unchanged when passing next_cursor as cursor. ${RATE_LIMIT_NOTE}`,
    parameters: queryParameters(SearchQuery),
    responses: { 200: jsonResponse('One page of mail.', MailPage), ...errors, ...limited },
  }), rateLimit(), async c => {
    return c.json(await listClientMails(SearchQuery.parse(c.req.query())));
  });

  app.get('/v1/mails/:id', describeRoute({
    operationId: 'getMail',
    summary: 'Read a message with its bodies and attachment metadata',
    parameters: ID_PARAMETER,
    responses: { 200: jsonResponse('Archived message.', Detail), ...errors },
  }), async c => {
    const mail = await getMail(Id.parse(c.req.param('id')));
    return mail ? c.json(clientDetail(mail)) : c.notFound();
  });

  for (const [path, download, operationId, summary] of [
    ['/v1/mails/:id/raw', downloadRawMail, 'downloadRawMail', 'Download the original .eml file'],
    ['/v1/attachments/:id', downloadAttachment, 'downloadAttachment', 'Download an attachment by its attachment ID'],
  ] as const) {
    app.get(path, describeRoute({
      operationId, summary, parameters: ID_PARAMETER,
      responses: {
        200: {
          description: 'File bytes served as a download.',
          content: { 'application/octet-stream': { schema: resolver(Download) } },
        },
        ...errors,
      },
    }), async c => {
      const response = await download(Id.parse(c.req.param('id')));
      return response?.ok ? response : c.notFound();
    });
  }

  app.put('/v1/mails/:id/favorite', describeRoute({
    operationId: 'setMailFavorite',
    summary: 'Star or unstar a message',
    description: `Starred messages are exempt from automatic deletion. ${RATE_LIMIT_NOTE}`,
    parameters: ID_PARAMETER,
    requestBody: jsonBody(FavoriteRequestSchema),
    responses: {
      200: jsonResponse('Updated star state.', Favorite),
      400: jsonResponse('Malformed JSON body.', ErrorSchema),
      413: jsonResponse('Request body exceeds the size limit.', ErrorSchema),
      ...errors, ...limited,
    },
  }), rateLimit(), async c => {
    const id = Id.parse(c.req.param('id'));
    const { favorite } = FavoriteRequestSchema.parse(await c.req.json());
    const result = await setMailFavorite(id, favorite);
    return result ? c.json({ id: result.id, is_favorite: result.isFavorite }) : c.notFound();
  });

  app.get('/openapi.json', openAPIRouteHandler(app, {
    documentation: documentation({
      title: 'MailHub',
      summary: 'Search, read, download and star archived email.',
      description: [
        'Use MailHub to search inbound mail and retrieve message bodies, originals and attachments.',
        'Ask the owner for a client key and send it as a Bearer token.',
        'To find a verification code by recipient, call GET /v1/mails?field=to&q=<URL-encoded address>.',
        'Check to_addr and the sender on the newest matches, then call GET /v1/mails/{id} and read text_body or html_sanitized.',
        'If the message has not arrived, wait a few seconds before searching again.',
      ].join(' '),
      publicUrl: config.publicUrl,
    }),
    exclude: ['/openapi.json', '/v1/openapi.json'],
  }));
  return app;
}

export const clientApp = createClientApp(parseClientKeys(process.env.CLIENT_API_KEYS ?? ''));
