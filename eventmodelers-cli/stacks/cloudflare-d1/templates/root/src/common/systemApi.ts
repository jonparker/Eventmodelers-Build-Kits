import { NoContent, type WebApiSetup } from '@event-driven-io/emmett-honojs';
import { env } from 'cloudflare:workers';
import type { Context } from 'hono';
import { eventStore } from './eventStore';
import openApiDocument from './openapi.json';
import { runAutomations } from './automations';

// Set with `wrangler secret put MIGRATION_TOKEN` (deployed) or in .dev.vars (local).
const systemToken = (env as { MIGRATION_TOKEN?: string }).MIGRATION_TOKEN;

const isAuthorized = (context: Context) =>
  !!systemToken && context.req.header('Authorization') === `Bearer ${systemToken}`;

export const systemApi = (): WebApiSetup => (router) => {
  // Creates or updates the event store tables and every read model collection.
  router.post('/_system/migrations', async (context) => {
    if (!isAuthorized(context)) return context.body(null, 401);

    await eventStore.schema.migrate();

    return NoContent({ context });
  });

  // Runs every automation now, instead of waiting for the Cron Trigger. Answers
  // with what each todo processor handled; 500 when anything failed.
  router.post('/_system/processors', async (context) => {
    if (!isAuthorized(context)) return context.body(null, 401);

    const report = await runAutomations();

    return context.json(report, report.ok ? 200 : 500);
  });

  // OpenAPI document built from the @openapi blocks in src/slices/**/routes.ts
  // by scripts/openapi.ts.
  router.get('/swagger.json', (context) => context.json(openApiDocument));

  router.get('/api-docs', (context) =>
    context.html(`<!doctype html>
<html>
  <head>
    <title>API</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>SwaggerUIBundle({ url: '/swagger.json', dom_id: '#swagger-ui' });</script>
  </body>
</html>`),
  );
};
