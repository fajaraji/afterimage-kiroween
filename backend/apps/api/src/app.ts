/**
 * Local Fastify shell around the framework-neutral handler (spec 06 tasks 1 and 7). Not deployed.
 *
 * - Fastify's own logger is off, so it never writes a request line or an error line with the caller's
 *   address, user agent or the raw URL (which holds the case ID). The handler's `log` option is the only
 *   log, and it holds allowlisted fields only (`log.ts`).
 * - `bodyLimit` is `MAX_REQUEST_BODY_BYTES`. When Fastify refuses a larger body, the request still goes
 *   through the handler with `bodyTooLarge`, so the reply is the contract's 413 `BODY_TOO_LARGE` with
 *   the CORS headers, not Fastify's own error body. Every other Fastify error keeps its default handling.
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { MAX_REQUEST_BODY_BYTES } from '@afterimage/contracts';
import type { HttpRequest, HttpResponse } from './handler.js';

export function buildApp(handle: (req: HttpRequest) => Promise<HttpResponse>): FastifyInstance {
  // `logger: false` turns off request and error logging entirely (no `disableRequestLogging` needed).
  const app = Fastify({ logger: false, bodyLimit: MAX_REQUEST_BODY_BYTES });

  // Take the raw body as a string; the handler owns JSON parsing and validation.
  app.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => done(null, body));
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  async function forward(request: FastifyRequest, reply: FastifyReply, extra: Pick<HttpRequest, 'body' | 'bodyTooLarge'>) {
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(request.headers)) headers[k] = Array.isArray(v) ? v[0] : v;
    const out = await handle({ method: request.method, path: request.url, headers, ...extra });
    reply.code(out.status).headers(out.headers);
    return reply.send(out.body);
  }

  app.setErrorHandler(async (error, request, reply) => {
    if ((error as { code?: unknown }).code !== 'FST_ERR_CTP_BODY_TOO_LARGE') throw error;
    return forward(request, reply, { bodyTooLarge: true });
  });

  app.all('/*', (request, reply) => forward(request, reply, { body: typeof request.body === 'string' ? request.body : undefined }));
  return app;
}
