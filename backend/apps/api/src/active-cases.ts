/**
 * IN-MEMORY global active-case cap for the local shell and tests (spec 06 task 7, AWS-7). It is not
 * evidence about any real store. The DynamoDB implementation is `createActiveCaseCap` in
 * `packages/aws-adapters` (one lease item on the `Cases` table); both pass `activeCaseCapConformance`.
 *
 * One lease per case ID, `ttlSeconds + ACTIVE_CASE_LEASE_MARGIN_SECONDS` after its last claim or
 * refresh. Expired leases are dropped before every count, so an expired case stops counting at once.
 */
import {
  ACTIVE_CASE_LEASE_MARGIN_SECONDS,
  DEFAULT_CASE_TTL_SECONDS,
  DEFAULT_MAX_ACTIVE_CASES,
  parseMaxActiveCases,
  type ActiveCaseCap,
} from '@afterimage/contracts';
import type { InMemoryExpiryOptions } from './restore-journal.js';

/** The API's case ID format (`packages/aws-adapters/src/keys.ts`). */
const CASE_ID = /^[A-Za-z0-9_-]{22}$/;

export interface InMemoryActiveCasesOptions extends InMemoryExpiryOptions {
  /** 1 to `MAX_ACTIVE_CASES_LIMIT`. Default `DEFAULT_MAX_ACTIVE_CASES`. */
  maxActive?: number;
}

function checkId(caseId: string): void {
  if (!CASE_ID.test(caseId)) throw Object.assign(new Error('INVALID_CASE_ID'), { name: 'INVALID_CASE_ID' });
}

export class InMemoryActiveCases implements ActiveCaseCap {
  private readonly leases = new Map<string, number>();
  private readonly now: () => Date;
  private readonly leaseSeconds: number;
  private readonly maxActive: number;

  constructor(options: InMemoryActiveCasesOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.leaseSeconds = (options.ttlSeconds ?? DEFAULT_CASE_TTL_SECONDS) + ACTIVE_CASE_LEASE_MARGIN_SECONDS;
    this.maxActive = parseMaxActiveCases(options.maxActive ?? DEFAULT_MAX_ACTIVE_CASES);
  }

  private nowSeconds(): number {
    return Math.floor(this.now().getTime() / 1000);
  }

  /** Drops every lease at or past its expiry. */
  private prune(): void {
    const at = this.nowSeconds();
    for (const [id, expiresAt] of this.leases) if (expiresAt <= at) this.leases.delete(id);
  }

  async claim(caseId: string): Promise<'claimed' | 'full'> {
    checkId(caseId);
    this.prune();
    if (!this.leases.has(caseId) && this.leases.size >= this.maxActive) return 'full';
    this.leases.set(caseId, this.nowSeconds() + this.leaseSeconds);
    return 'claimed';
  }

  async refresh(caseId: string): Promise<void> {
    checkId(caseId);
    this.prune();
    this.leases.set(caseId, this.nowSeconds() + this.leaseSeconds);
  }

  async release(caseId: string): Promise<void> {
    checkId(caseId);
    this.leases.delete(caseId);
  }
}
