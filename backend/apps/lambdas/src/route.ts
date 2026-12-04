/**
 * Shared wrapper of the three route Lambdas (spec 06 task 8.2; AWS-1 to AWS-4, AWS-7, AWS-8).
 *
 * The route logic is the framework-neutral handler of the local shell, `createHandler` from
 * `@afterimage/api/handler` (routing, envelope parser, `CaseService`, `Verifier`, status codes, error
 * codes and log lines), so the Lambdas and the Fastify shell answer the same way. This file only turns an
 * API Gateway payload format 2.0 event into that handler's request, turns its response back, and hands it
 * the AWS ports the route may use.
 *
 * - Ports: `RoutePorts` requires all four, so a Lambda can never fall back to the handler's in-memory
 *   defaults. Each route builds AWS adapters only for what its role allows and passes `unavailable` for
 *   the rest; those throw `PORT_NOT_AVAILABLE` and are not on that route's code path.
 * - Config: read once per container, when the module loads, from the environment the stack sets. A
 *   missing or invalid value makes every request answer 500 `CONFIG_INVALID` before any AWS call; the log
 *   line names the variable (`INVALID_CASES_TABLE`), never its value.
 * - Request: only the Lambda's own `routeKey` is served; any other gets 404 `NOT_FOUND` with no store
 *   call. The path is built from the route template and `pathParameters.id`, URL-encoded, so the
 *   handler's ID check sees exactly one segment. Of the headers only `origin` is passed on. The source
 *   IP, user agent, cookies and every other event field are never read (AWS-3).
 * - CORS (AWS-4): API Gateway answers preflight, adds the configured CORS headers to every integration
 *   response and ignores CORS headers that the integration returns. The handler still compares `Origin`
 *   with `FRONTEND_ORIGIN` and answers 403 `ORIGIN_NOT_ALLOWED` for another origin, as the local shell
 *   does; this wrapper drops the `access-control-*` headers the handler adds, so API Gateway is their only
 *   source.
 * - Errors: anything the handler throws (an unmapped store error, see VERIFY-6) becomes 500
 *   `INTERNAL_ERROR` with no error text; the handler has already logged the error's short code. Returning
 *   instead of throwing also keeps API Gateway's CORS headers on that 500.
 */
import { createHandler, type HandlerOptions, type HttpRequest, type HttpResponse } from '@afterimage/api/handler';
import { AdapterConfigError, jsonLog, safeErrorCode, type Env, type SdkOptions } from '@afterimage/aws-adapters';
import { codeResult, rejectOversized, type HttpApiResult } from './http.js';

export const ROUTES = Object.freeze({
  create: 'POST /cases',
  get: 'GET /cases/{id}',
  commands: 'POST /cases/{id}/commands',
} as const);
export type RouteKey = (typeof ROUTES)[keyof typeof ROUTES];

/** Every port the shared handler takes. All required: no in-memory default can be used by mistake. */
export type RoutePorts = Required<Pick<HandlerOptions, 'stores' | 'state' | 'journal' | 'activeCases'>>;
/** One request log line: allowlisted fields only (`apps/api/src/log.ts`). */
export type RouteLogLine = Parameters<NonNullable<HandlerOptions['log']>>[0];

export interface RouteOptions extends SdkOptions {
  /** Clock of the case service and of every adapter. Default: the system clock. */
  now?: () => Date;
  /** Receives one line per request. Default: one JSON line on stdout, which Lambda sends to the function's log group. */
  log?: (line: RouteLogLine) => void;
}

export type PortBuilder = (env: Env, options: RouteOptions) => RoutePorts;

class PortNotAvailable extends Error {
  constructor() {
    super('PORT_NOT_AVAILABLE');
    this.name = 'PORT_NOT_AVAILABLE';
  }
}
const refuse = async (): Promise<never> => {
  throw new PortNotAvailable();
};

/** Ports a route's role may not use. Not on that route's code path; a call throws `PORT_NOT_AVAILABLE`. */
export const unavailable: Readonly<Omit<RoutePorts, 'state'>> = Object.freeze({
  stores: Object.freeze({
    reader: Object.freeze({ read: refuse, readImport: refuse }),
    writer: Object.freeze({ seed: refuse, remove: refuse, importBackupToPrimary: refuse }),
  }),
  journal: Object.freeze({ get: refuse, put: refuse }),
  activeCases: Object.freeze({ claim: refuse, refresh: refuse, release: refuse }),
});

/** The SDK and clock options for the adapters, without unset keys. */
export function adapterOptions(options: RouteOptions): SdkOptions & { now?: () => Date } {
  const { region, requestHandler, credentials, now } = options;
  return {
    ...(region === undefined ? {} : { region }),
    ...(requestHandler === undefined ? {} : { requestHandler }),
    ...(credentials === undefined ? {} : { credentials }),
    ...(now === undefined ? {} : { now }),
  };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * `FRONTEND_ORIGIN`: one exact origin, the same rule as `infra/lib/frontend-origin.ts`, which the stack
 * applies before it sets the variable. The error names the variable, never its value.
 */
export function parseFrontendOrigin(value: unknown): string {
  const invalid = () => new AdapterConfigError('INVALID_FRONTEND_ORIGIN');
  if (typeof value !== 'string' || value === '' || value.includes('*')) throw invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  if (url.origin !== value) throw invalid();
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) throw invalid();
  return value;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : {});

/** The handler request for a payload format 2.0 event of this route. */
function toRequest(method: string, template: string, event: Rec): HttpRequest {
  const id = rec(event.pathParameters).id;
  const path = template.replace('{id}', encodeURIComponent(typeof id === 'string' ? id : ''));
  const origin = rec(event.headers).origin;
  const raw = event.body;
  const body = typeof raw !== 'string' ? undefined : event.isBase64Encoded === true ? Buffer.from(raw, 'base64').toString('utf8') : raw;
  return { method, path, headers: typeof origin === 'string' ? { origin } : {}, ...(body === undefined ? {} : { body }) };
}

/** The Lambda result for a handler response, without the CORS headers API Gateway owns. */
function toResult(res: HttpResponse): HttpApiResult {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(res.headers)) {
    if (!name.toLowerCase().startsWith('access-control-')) headers[name] = value;
  }
  return { statusCode: res.status, headers, body: res.body };
}

/**
 * Builds the Lambda handler of one route. `ports` runs once, now; the returned function serves every
 * invocation of the container.
 */
export function createRoute(route: RouteKey, env: Env, ports: PortBuilder, options: RouteOptions = {}): (event: unknown) => Promise<HttpApiResult> {
  const [method, template] = route.split(' ') as [RouteLogLine['method'], RouteLogLine['route']];
  const log = options.log ?? jsonLog;
  const own = { method, route: template };
  let handle: ((req: HttpRequest) => Promise<HttpResponse>) | undefined;
  let configCode = 'CONFIG_INVALID';
  try {
    const allowedOrigin = parseFrontendOrigin(env.FRONTEND_ORIGIN);
    handle = createHandler({ allowedOrigin, ...ports(env, options), ...(options.now === undefined ? {} : { now: options.now }), log });
  } catch (err) {
    configCode = safeErrorCode(err, 'CONFIG_INVALID');
  }

  return async (event) => {
    const oversized = rejectOversized(event);
    if (oversized) {
      log({ ...own, status: 413, code: 'BODY_TOO_LARGE' });
      return oversized;
    }
    if (!handle) {
      log({ ...own, status: 500, code: configCode });
      return codeResult(500, 'CONFIG_INVALID');
    }
    const e = rec(event);
    if (e.routeKey !== route) {
      log({ ...own, status: 404, code: 'ROUTE_MISMATCH' });
      return codeResult(404, 'NOT_FOUND');
    }
    try {
      return toResult(await handle(toRequest(method, template, e)));
    } catch {
      // The handler logged this request with the error's short code before it threw.
      return codeResult(500, 'INTERNAL_ERROR');
    }
  };
}
