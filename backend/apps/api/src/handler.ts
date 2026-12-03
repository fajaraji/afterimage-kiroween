/**
 * Framework-neutral handler for the three-route browser API (docs/backend-contract.md).
 * Fastify (local dev, `app.ts`) and the route Lambdas (`apps/lambdas/src/route.ts`, which imports this
 * module as `@afterimage/api/handler`) only translate to and from HttpRequest/HttpResponse.
 * The local shell defaults to the in-memory store fake, in-memory case state, journal and active-case
 * cap, all on the `now` clock. The Lambdas pass the AWS adapters for `stores`, `state`, `journal` and
 * `activeCases` and never rely on these defaults.
 *
 * No cookies are ever set (ADR-0008). Nothing about the caller is stored or logged: the handler never
 * reads IP addresses or user agents. Errors are short codes, never stack traces or resource names.
 *
 * Abuse limits (spec 06 task 7, AWS-7), none of them based on visitor identity:
 * - A body over `MAX_REQUEST_BODY_BYTES`, or one the transport refused as too large, gets 413
 *   `BODY_TOO_LARGE` before routing, so no case is read or changed.
 * - `POST /cases` gets 429 `CASE_LIMIT_REACHED` when the global active-case cap is reached.
 * - An unknown or expired case ID gets 404 `CASE_NOT_FOUND` on GET and on commands.
 * - `log` gets one `RequestLogLine` per request (see `log.ts`): no case ID, header or body.
 */
import { MAX_REQUEST_BODY_BYTES, parseStoreId, type ActiveCaseCap, type CaseFile, type CaseStateStore, type RestoreJournal } from '@afterimage/contracts';
import { InMemoryActiveCases } from './active-cases.js';
import { CaseLimitReached, CaseService, isCaseIdShape, type ApplyResult, type Command } from './case-service.js';
import { InMemoryCaseState } from './case-state.js';
import { InMemoryCaseStores, type CaseStores } from './case-stores.js';
import { caseLogId, errorCode, loggedMethod, type LoggedRoute, type RequestLogLine } from './log.js';
import { InMemoryRestoreJournal } from './restore-journal.js';

export interface HttpRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body?: string;
  /** Set by a transport that refused to read a body over `MAX_REQUEST_BODY_BYTES` (the Fastify bodyLimit). */
  bodyTooLarge?: boolean;
}
export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}
export interface HandlerOptions {
  /** The one exact frontend origin that may call the API. */
  allowedOrigin: string;
  stores?: CaseStores;
  state?: CaseStateStore;
  journal?: RestoreJournal;
  /** Global active-case cap (AWS-7). Defaults to an in-memory cap of `maxActiveCases`. */
  activeCases?: ActiveCaseCap;
  /** Cap of the default in-memory counter, 1 to `MAX_ACTIVE_CASES_LIMIT`. Ignored when `activeCases` is set. */
  maxActiveCases?: number;
  /** Item lifetime in seconds of the default in-memory state, journal and cap. Default 3600. */
  ttlSeconds?: number;
  now?: () => Date;
  newId?: () => string;
  /** Receives one line per request. Default: nothing is logged. */
  log?: (line: RequestLogLine) => void;
}

export const MAX_BODY_BYTES = MAX_REQUEST_BODY_BYTES;
const COMMAND_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SIMPLE_COMMANDS = ['erase-primary', 'scan', 'restore'];
const STORE_COMMANDS = ['erase-copy', 'inspect'];

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

function hasOnly(o: Rec, keys: readonly string[]): boolean {
  return Object.keys(o).every((k) => keys.includes(k)) && keys.every((k) => k in o);
}

/** Runtime parser for the command envelope. Returns null when the body is not exactly the contract. */
function parseEnvelope(v: unknown): { commandId: string; expectedRevision: number; command: Command } | null {
  if (!isRec(v) || !hasOnly(v, ['commandId', 'expectedRevision', 'command'])) return null;
  const { commandId, expectedRevision, command } = v;
  if (typeof commandId !== 'string' || !COMMAND_ID.test(commandId)) return null;
  if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return null;
  if (!isRec(command) || typeof command.type !== 'string') return null;
  if (SIMPLE_COMMANDS.includes(command.type) && hasOnly(command, ['type'])) {
    return { commandId, expectedRevision, command: { type: command.type as 'scan' } };
  }
  if (STORE_COMMANDS.includes(command.type) && hasOnly(command, ['type', 'store'])) {
    const store = parseStoreId(command.store);
    if (store.ok) return { commandId, expectedRevision, command: { type: command.type as 'inspect', store: store.value } };
  }
  return null;
}

/** Route template and path segments. Only `/cases`, `/cases/{id}` and `/cases/{id}/commands` are routes. */
function routeOf(path: string): { route: LoggedRoute; parts: string[] } {
  const parts = path.split('?')[0]!.split('/').filter((p, i) => !(i === 0 && p === ''));
  if (parts[0] !== 'cases' || parts.length > 3 || (parts.length === 3 && parts[2] !== 'commands')) return { route: 'other', parts };
  return { route: parts.length === 1 ? '/cases' : parts.length === 2 ? '/cases/{id}' : '/cases/{id}/commands', parts };
}

const tooLarge = (req: HttpRequest) =>
  req.bodyTooLarge === true || (req.body !== undefined && Buffer.byteLength(req.body, 'utf8') > MAX_REQUEST_BODY_BYTES);

export function createHandler(options: HandlerOptions): (req: HttpRequest) => Promise<HttpResponse> {
  const expiry = { now: options.now, ttlSeconds: options.ttlSeconds };
  const service = new CaseService(options.stores ?? new InMemoryCaseStores(), {
    now: options.now,
    newId: options.newId,
    state: options.state ?? new InMemoryCaseState(expiry),
    journal: options.journal ?? new InMemoryRestoreJournal(expiry),
    activeCases: options.activeCases ?? new InMemoryActiveCases({ ...expiry, maxActive: options.maxActiveCases }),
  });
  const log = options.log ?? (() => undefined);

  return async function handle(req: HttpRequest): Promise<HttpResponse> {
    const { route, parts } = routeOf(req.path);
    const line: Omit<RequestLogLine, 'status'> = { method: loggedMethod(req.method), route };
    if ((route === '/cases/{id}' || route === '/cases/{id}/commands') && isCaseIdShape(parts[1]!)) line.case = caseLogId(parts[1]!);
    try {
      const res = await answer(req, parts, line);
      log({ ...line, status: res.status });
      return res;
    } catch (err) {
      log({ ...line, status: 500, code: errorCode(err) });
      throw err;
    }
  };

  async function answer(req: HttpRequest, parts: string[], line: Omit<RequestLogLine, 'status'>): Promise<HttpResponse> {
    const origin = req.headers['origin'];
    const headers: Record<string, string> = { 'Cache-Control': 'no-store', Vary: 'Origin' };
    const reply = (status: number, payload?: unknown, extra: Record<string, string> = {}): HttpResponse => {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries({ ...headers, ...extra })) out[k.toLowerCase()] = v;
      if (payload === undefined) return { status, headers: out, body: '' };
      out['content-type'] = 'application/json; charset=utf-8';
      return { status, headers: out, body: JSON.stringify(payload) };
    };
    const error = (status: number, code: string, extra?: Record<string, string>) => {
      line.code = code;
      return reply(status, { code }, extra);
    };

    if (origin !== undefined) {
      if (origin !== options.allowedOrigin) return error(403, 'ORIGIN_NOT_ALLOWED');
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
    }

    if (req.method === 'OPTIONS') {
      if (origin === undefined) return reply(204);
      return reply(204, undefined, {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
      });
    }

    // AWS-7: refuse an oversized body before routing, so no case is read or changed.
    if (tooLarge(req)) return error(413, 'BODY_TOO_LARGE');

    if (line.route === 'other') return error(404, 'NOT_FOUND');

    if (parts.length === 1) {
      if (req.method !== 'POST') return error(405, 'METHOD_NOT_ALLOWED', { Allow: 'POST, OPTIONS' });
      const body = parseJson(req.body);
      if (!body.ok) return error(400, body.code);
      if (!(body.value === undefined || (isRec(body.value) && Object.keys(body.value).length === 0))) return error(400, 'INVALID_REQUEST');
      let file: CaseFile;
      try {
        file = await service.create();
      } catch (err) {
        if (err instanceof CaseLimitReached) return error(429, 'CASE_LIMIT_REACHED');
        throw err;
      }
      line.case = caseLogId(file.id);
      return reply(201, file);
    }

    const id = parts[1]!;
    if (parts.length === 2) {
      if (req.method !== 'GET') return error(405, 'METHOD_NOT_ALLOWED', { Allow: 'GET, OPTIONS' });
      const file = isCaseIdShape(id) ? await service.get(id) : undefined;
      return file ? reply(200, file) : error(404, 'CASE_NOT_FOUND');
    }

    if (req.method !== 'POST') return error(405, 'METHOD_NOT_ALLOWED', { Allow: 'POST, OPTIONS' });
    const body = parseJson(req.body);
    if (!body.ok) return error(400, body.code);
    if (!isCaseIdShape(id) || !(await service.get(id))) return error(404, 'CASE_NOT_FOUND');
    const envelope = parseEnvelope(body.value);
    if (!envelope) return error(400, 'INVALID_REQUEST');
    line.command = envelope.command.type;
    return respond(await service.apply(id, envelope.commandId, envelope.expectedRevision, envelope.command));

    function respond(result: ApplyResult): HttpResponse {
      switch (result.kind) {
        case 'ok': return reply(200, result.file);
        case 'not-found': return error(404, 'CASE_NOT_FOUND');
        case 'stale': return error(409, 'STALE_REVISION');
        case 'reused': return error(409, 'COMMAND_ID_REUSED');
        case 'rejected': return error(422, result.code);
      }
    }
  }
}

function parseJson(raw: string | undefined): { ok: true; value: unknown } | { ok: false; code: string } {
  if (raw === undefined || raw === '') return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, code: 'INVALID_JSON' };
  }
}
