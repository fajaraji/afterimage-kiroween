/**
 * Verifier (spec 03 task 1: VERIFY-1, VERIFY-2, VERIFY-6, VERIFY-7).
 *
 * The only path from a store to a finding. It holds a read-only adapter and a clock and nothing
 * else, so it cannot write, and the command path, which holds only the writer, cannot produce an
 * observation. Any read that does not return a well-formed PRESENT or ABSENT, including a rejected
 * read, a denied read or a client-reported time-out, becomes UNKNOWN with a short code.
 *
 * A read that hangs: the AWS reader (`packages/aws-adapters`, spec 06 task 4) races every read against
 * a deadline and aborts the request, so it settles as UNKNOWN `READ_TIMEOUT`. The in-memory fake
 * never hangs.
 */
import type { CaseStoreId, ImportReference } from '@afterimage/contracts';
import type { SeedRecord, StoreReader } from './case-stores.js';

export interface Observation {
  store: CaseStoreId;
  state: 'PRESENT' | 'ABSENT' | 'UNKNOWN';
  /** UTC ISO time at which the read returned. The case uses it as `checkedAt` only for PRESENT or ABSENT. */
  checkedAt: string;
  /** Short code for UNKNOWN, such as `AccessDenied`. Never raw error text. */
  errorCode?: string;
}

export interface ImportObservation {
  store: 'primary';
  /** FOREIGN: the primary holds a record that this import did not write. */
  state: 'PRESENT' | 'ABSENT' | 'FOREIGN' | 'UNKNOWN';
  checkedAt: string;
  /** Short code for FOREIGN or UNKNOWN. Never raw error text. */
  errorCode?: string;
}

const SAFE_CODE = /^[A-Za-z0-9_]{1,64}$/;

/** Reduces a thrown error to its name, or a generic code. The message is never used. */
function codeOf(err: unknown): string {
  const name = (err as { name?: unknown } | null)?.name;
  return typeof name === 'string' && SAFE_CODE.test(name) ? name : 'READ_FAILED';
}

export class Verifier {
  constructor(
    private readonly reader: StoreReader,
    private readonly now: () => Date,
  ) {}

  async observe(caseId: string, store: CaseStoreId, seed: SeedRecord, expectImport?: ImportReference): Promise<Observation> {
    let result: unknown;
    try {
      result = await this.reader.read(caseId, store, seed, expectImport);
    } catch (err) {
      return { store, state: 'UNKNOWN', checkedAt: this.now().toISOString(), errorCode: codeOf(err) };
    }
    const checkedAt = this.now().toISOString();
    const state = (result as { state?: unknown } | null)?.state;
    if (state === 'PRESENT' || state === 'ABSENT') return { store, state, checkedAt };
    if (state === 'UNKNOWN') {
      const code = (result as { errorCode?: unknown }).errorCode;
      return { store, state: 'UNKNOWN', checkedAt, errorCode: typeof code === 'string' && SAFE_CODE.test(code) ? code : 'READ_FAILED' };
    }
    return { store, state: 'UNKNOWN', checkedAt, errorCode: 'READ_INVALID' };
  }

  /**
   * Restore verification read of the primary (spec restore-verification-integrity-fix 2.1, 2.2, 2.4).
   * PRESENT only when the reader recognizes this import; FOREIGN is a record this import did not write.
   * A throw, a reader without `readImport` or a result of unknown shape is UNKNOWN.
   */
  async observeImport(caseId: string, seed: SeedRecord, commandId: string): Promise<ImportObservation> {
    const store = 'primary' as const;
    let result: unknown;
    try {
      result = await this.reader.readImport(caseId, seed, commandId);
    } catch (err) {
      return { store, state: 'UNKNOWN', checkedAt: this.now().toISOString(), errorCode: codeOf(err) };
    }
    const checkedAt = this.now().toISOString();
    const state = (result as { state?: unknown } | null)?.state;
    if (state === 'PRESENT' || state === 'ABSENT') return { store, state, checkedAt };
    if (state === 'UNKNOWN' || state === 'FOREIGN') {
      const code = (result as { errorCode?: unknown }).errorCode;
      return { store, state, checkedAt, errorCode: typeof code === 'string' && SAFE_CODE.test(code) ? code : 'READ_FAILED' };
    }
    return { store, state: 'UNKNOWN', checkedAt, errorCode: 'READ_INVALID' };
  }
}
