/**
 * POST /cases (spec 06 task 8.2; AWS-2, AWS-3, AWS-7). Runs as `CreateCaseRole`.
 *
 * Ports, all with the Lambda's own role:
 * - active-case cap on `CASES_TABLE` with `MAX_ACTIVE_CASES`: a claim before the seed (429
 *   `CASE_LIMIT_REACHED` when full, before any store write) and a release if the seed or the case write fails;
 * - store writer on `CUSTOMERS_TABLE` and `BUCKET_NAME`: seeds the primary item, the export CSV and the
 *   snapshot and returns the S3 `VersionId`s;
 * - case state on `CASES_TABLE`: writes the new case.
 * No reader and no journal: this route makes no evidence read, and the role can read neither the customer
 * stores nor any case's state (only the active-case lease item).
 */
import { createAwsActiveCases, createAwsCaseState, createAwsStoreWriter, type Env } from '@afterimage/aws-adapters';
import { adapterOptions, createRoute, ROUTES, unavailable, type RouteOptions, type RoutePorts } from './route.js';

export function createCasePorts(env: Env, options: RouteOptions): RoutePorts {
  const sdk = adapterOptions(options);
  return {
    activeCases: createAwsActiveCases(env, sdk),
    stores: { reader: unavailable.stores.reader, writer: createAwsStoreWriter(env, sdk) },
    state: createAwsCaseState(env, sdk).cases,
    journal: unavailable.journal,
  };
}

export function createCreateCaseHandler(env: Env, options: RouteOptions = {}) {
  return createRoute(ROUTES.create, env, createCasePorts, options);
}

/** Built once per container from the environment the stack sets. */
export const handler = createCreateCaseHandler(process.env);
