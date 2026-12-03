/**
 * GET /cases/{id} (spec 06 task 8.2; AWS-3, AWS-7). Runs as `GetCaseRole`, which can only read the
 * Cases table.
 *
 * The one port is the case-state store on `CASES_TABLE`: a `GetItem` with `ConsistentRead: true` of the
 * case's `STATE` item, where an item past `expiresAt` reads as absent (404 `CASE_NOT_FOUND`). Stores,
 * journal and active-case cap are `unavailable`: this route never writes and never reads a customer store.
 */
import { createAwsCaseState, type Env } from '@afterimage/aws-adapters';
import { adapterOptions, createRoute, ROUTES, unavailable, type RouteOptions, type RoutePorts } from './route.js';

export function getCasePorts(env: Env, options: RouteOptions): RoutePorts {
  return { state: createAwsCaseState(env, adapterOptions(options)).cases, ...unavailable };
}

export function createGetCaseHandler(env: Env, options: RouteOptions = {}) {
  return createRoute(ROUTES.get, env, getCasePorts, options);
}

/** Built once per container from the environment the stack sets. */
export const handler = createGetCaseHandler(process.env);
