import { DEFAULT_CASE_TTL_SECONDS, DEFAULT_MAX_ACTIVE_CASES, MAX_ACTIVE_CASES_LIMIT } from '@afterimage/contracts';
import { buildApp } from './app.js';
import { createHandler } from './handler.js';
import { jsonLine } from './log.js';

// Local development shell only. Not deployed. All data is fictional and held in memory.
// Fastify's logger is off and the handler logs only allowlisted fields, so no remote address, user agent
// or case ID is written anywhere (ADR-0008, AWS-7).

/** A whole number from the environment within [min, max], or `fallback` when unset. */
function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`);
  return value;
}

const handle = createHandler({
  allowedOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  maxActiveCases: envInt('MAX_ACTIVE_CASES', DEFAULT_MAX_ACTIVE_CASES, 1, MAX_ACTIVE_CASES_LIMIT),
  ttlSeconds: envInt('CASE_TTL_SECONDS', DEFAULT_CASE_TTL_SECONDS, 60, 86_400),
  log: jsonLine,
});
const app = buildApp(handle);

const host = process.env.API_HOST ?? '127.0.0.1';
const port = envInt('API_PORT', 8787, 1, 65_535);
try {
  await app.listen({ host, port });
  process.stdout.write(`${JSON.stringify({ code: 'LISTENING', port })}\n`);
} catch (error) {
  process.stderr.write(`${JSON.stringify({ code: 'LISTEN_FAILED', error: (error as { code?: unknown } | null)?.code ?? 'UNKNOWN' })}\n`);
  process.exitCode = 1;
}
