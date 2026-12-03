/**
 * POST /cases/{id}/commands (spec 06 task 8.2; AWS-1, AWS-6, AWS-7, AWS-8). Runs as `CommandsRole`.
 *
 * Ports:
 * - case state and restore journal on `CASES_TABLE` (Lambda role): the conditional revision save, the
 *   command log for `commandId` replay and the journal that lets a retried restore resume;
 * - store writer (Lambda role) on `CUSTOMERS_TABLE`, `ANALYTICS_TABLE` and `BUCKET_NAME`: erasures and the
 *   restore import;
 * - store reader on the same stores, whose clients sign with the credentials of STS `AssumeRole` on
 *   `VERIFIER_ROLE_ARN`. Every finding comes from this reader; the writer's clients are separate;
 * - active-case cap on `CASES_TABLE` (Lambda role): the lease refresh before every save.
 */
import { createAwsActiveCases, createAwsCaseState, createAwsCaseStores, type Env } from '@afterimage/aws-adapters';
import { adapterOptions, createRoute, ROUTES, type RouteOptions, type RoutePorts } from './route.js';

export function commandPorts(env: Env, options: RouteOptions): RoutePorts {
  const sdk = adapterOptions(options);
  const { cases, journal } = createAwsCaseState(env, sdk);
  return { state: cases, journal, stores: createAwsCaseStores(env, sdk), activeCases: createAwsActiveCases(env, sdk) };
}

export function createPostCommandHandler(env: Env, options: RouteOptions = {}) {
  return createRoute(ROUTES.commands, env, commandPorts, options);
}

/** Built once per container from the environment the stack sets. */
export const handler = createPostCommandHandler(process.env);
