/**
 * Abuse limits for the public case API (spec 06 task 7; AWS-3, AWS-7). Types and constants only.
 *
 * None of these limits uses visitor identity (ADR-0008): no IP address, user agent or cookie.
 * - Request size: bodies over `MAX_REQUEST_BODY_BYTES` get 413 `BODY_TOO_LARGE`.
 * - Active cases: `POST /cases` gets 429 `CASE_LIMIT_REACHED` once `maxActive` cases hold a live lease.
 * - Rate: API Gateway stage throttling (`infra/lib/afterimage-stack.ts`), not enforced here.
 *
 * Implementations of `ActiveCaseCap`: `InMemoryActiveCases` in `apps/api` (local shell and tests) and
 * `createActiveCaseCap` in `packages/aws-adapters` (one lease item on the DynamoDB `Cases` table). Both
 * pass the same conformance cases (`activeCaseCapConformance` in `case-state-conformance.ts`).
 */

/** Largest accepted request body. The command envelope is under 200 bytes; 16 KiB leaves room. */
export const MAX_REQUEST_BODY_BYTES = 16 * 1024;

/** Default global cap on active cases. */
export const DEFAULT_MAX_ACTIVE_CASES = 100;
/** Highest configurable cap. Keeps the one DynamoDB lease item far below the 400 KB item limit. */
export const MAX_ACTIVE_CASES_LIMIT = 2000;

/**
 * A lease lasts `ttlSeconds` plus this margin after its last claim or refresh. The lease is written
 * before the case item it covers, so the margin keeps the lease alive at least as long as the case for
 * any invocation shorter than the margin (the API Lambdas time out after 10 s).
 */
export const ACTIVE_CASE_LEASE_MARGIN_SECONDS = 60;

/**
 * Counts active cases with one lease per case. A lease that is past its expiry stops counting at once,
 * even if the store has not removed it yet, so capacity never leaks for longer than one lease.
 *
 * Callers: `claim` before a new case is seeded, `refresh` before every case save, `release` when a
 * claimed case could not be created. All three take only a case ID in the API's format; a malformed ID
 * throws `INVALID_CASE_ID` before any write.
 */
export interface ActiveCaseCap {
  /**
   * Counts `caseId` as active. `full` when `maxActive` other cases hold live leases; nothing is written
   * then. A case that already holds a live lease is claimed again without taking a second slot.
   */
  claim(caseId: string): Promise<'claimed' | 'full'>;
  /** Extends the lease of a case that is about to be saved. Never refuses, also above the cap. */
  refresh(caseId: string): Promise<void>;
  /** Drops the lease of `caseId`. A case without a lease changes nothing. */
  release(caseId: string): Promise<void>;
}

export function parseMaxActiveCases(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_ACTIVE_CASES_LIMIT) {
    throw Object.assign(new Error('INVALID_MAX_ACTIVE_CASES'), { name: 'INVALID_MAX_ACTIVE_CASES' });
  }
  return value;
}
