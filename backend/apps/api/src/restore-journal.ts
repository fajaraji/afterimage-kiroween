/**
 * Restore journal (spec 02 CMD-10, design "Restore flow"), in memory.
 *
 * One entry per case and restore `commandId`, written as the restore advances and kept apart from
 * the case snapshot, so that progress survives an invocation that dies before the case is saved.
 * A retry of the same command that finds the entry past `read` resumes at the verifying read and
 * never imports again.
 *
 * IN MEMORY ONLY, for the local shell and tests. The DynamoDB journal on the `Cases` table is
 * `createCaseState` in `packages/aws-adapters` (spec 06 task 5). Both pass the conformance cases in
 * `@afterimage/contracts`, including the expiry rule: an entry expires `ttlSeconds` after its write.
 */
import { DEFAULT_CASE_TTL_SECONDS, type RestoreJournal, type RestoreJournalEntry } from '@afterimage/contracts';

export type { RestoreJournal, RestoreJournalEntry, RestorePhase } from '@afterimage/contracts';

export interface InMemoryExpiryOptions {
  now?: () => Date;
  ttlSeconds?: number;
}

export class InMemoryRestoreJournal implements RestoreJournal {
  private readonly entries = new Map<string, { entry: RestoreJournalEntry; expiresAt: number }>();
  private readonly now: () => Date;
  private readonly ttlSeconds: number;

  constructor(options: InMemoryExpiryOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_CASE_TTL_SECONDS;
  }

  private nowSeconds(): number {
    return Math.floor(this.now().getTime() / 1000);
  }

  async get(caseId: string, commandId: string): Promise<RestoreJournalEntry | undefined> {
    const held = this.entries.get(JSON.stringify([caseId, commandId]));
    return held && held.expiresAt > this.nowSeconds() ? { ...held.entry } : undefined;
  }

  async put(entry: RestoreJournalEntry): Promise<void> {
    this.entries.set(JSON.stringify([entry.caseId, entry.commandId]), { entry: { ...entry }, expiresAt: this.nowSeconds() + this.ttlSeconds });
  }
}
