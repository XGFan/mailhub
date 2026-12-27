import { serve } from '@hono/node-server';
import { app, clientApp } from './api/index';
import { config } from './config';
import { runMigrations } from './db/migrate';
import { startPolling, stopPolling } from './ingestor';
import { shutdownParseWorker } from './parse-isolation';
import { startPurgeScheduler, stopPurgeScheduler } from './purge';

/**
 * Portal entrypoint: apply migrations (best-effort — the API still comes up so
 * probes are reachable if the DB is briefly unavailable), serve the HTTP API,
 * then start the singleton ingestor loop and the retention auto-purge task.
 */
async function main(): Promise<void> {
  try {
    await runMigrations();
    console.log('[portal] migrations applied');
  } catch (err) {
    console.error(
      '[portal] migrations failed — the ingestor will keep retrying. ' +
        'Run `pnpm db:migrate` once the database is reachable.',
      err,
    );
  }

  const server = serve({ fetch: app.fetch, port: config.port });
  console.log(`[portal] API listening on http://0.0.0.0:${config.port}`);
  const clientServer = serve({ fetch: clientApp.fetch, port: config.clientPort });
  console.log(`[portal] client API listening on http://0.0.0.0:${config.clientPort}`);

  startPolling();
  startPurgeScheduler();

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[portal] received ${signal}, shutting down`);
    stopPolling();
    stopPurgeScheduler();
    server.close();
    clientServer.close();
    void shutdownParseWorker().finally(() => process.exit(0));
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[portal] fatal startup error', err);
  process.exit(1);
});
