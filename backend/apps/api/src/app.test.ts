import { afterEach, describe, expect, it } from 'vitest';
import { MAX_REQUEST_BODY_BYTES } from '@afterimage/contracts';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { createHandler } from './handler.js';
import type { RequestLogLine } from './log.js';

const ORIGIN = 'http://localhost:3000';
const VISITOR = { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'Mozilla/5.0 (VisitorAgent/9.9)' };

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function shell() {
  const lines: RequestLogLine[] = [];
  app = buildApp(createHandler({ allowedOrigin: ORIGIN, log: (l) => lines.push(l) }));
  return { app, lines };
}

describe('local Fastify shell (spec 06 task 7, AWS-7)', () => {
  it('refuses a body over the Fastify bodyLimit with the contract 413, CORS headers and no cookie', async () => {
    const { app, lines } = shell();
    const created = await app.inject({ method: 'POST', url: '/cases', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: '{}' });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;

    const big = JSON.stringify({ commandId: 'x'.repeat(MAX_REQUEST_BODY_BYTES), expectedRevision: 0, command: { type: 'scan' } });
    for (const url of ['/cases', `/cases/${id}/commands`]) {
      const r = await app.inject({ method: 'POST', url, headers: { ...VISITOR, origin: ORIGIN, 'content-type': 'application/json' }, payload: big });
      expect(r.statusCode).toBe(413);
      expect(r.json()).toEqual({ code: 'BODY_TOO_LARGE' });
      expect(r.headers['access-control-allow-origin']).toBe(ORIGIN);
      expect(r.headers['access-control-allow-credentials']).toBe('true');
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    const after = await app.inject({ method: 'GET', url: `/cases/${id}`, headers: { origin: ORIGIN } });
    expect(after.statusCode).toBe(200);
    expect(after.json().revision).toBe(0);

    expect(lines.map((l) => [l.route, l.status, l.code])).toEqual([
      ['/cases', 201, undefined],
      ['/cases', 413, 'BODY_TOO_LARGE'],
      ['/cases/{id}/commands', 413, 'BODY_TOO_LARGE'],
      ['/cases/{id}', 200, undefined],
    ]);
    const text = JSON.stringify(lines);
    for (const secret of [id, '203.0.113.7', 'VisitorAgent']) expect(text).not.toContain(secret);
  });

  it('accepts a body at the limit and leaves its validation to the handler', async () => {
    const { app } = shell();
    const r = await app.inject({ method: 'POST', url: '/cases', headers: { 'content-type': 'application/json' }, payload: ' '.repeat(MAX_REQUEST_BODY_BYTES - 2) + '{}' });
    expect(r.statusCode).toBe(201);
  });
});
