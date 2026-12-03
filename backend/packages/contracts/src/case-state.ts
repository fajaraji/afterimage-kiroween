/**
 * Case-state port (spec 06 task 5; AWS-8, CMD-5, CMD-10). Types and two constants only.
 *
 * Implementations: `InMemoryCaseState` and `InMemoryRestoreJournal` in `apps/api` (local shell and
 * tests) and `createCaseState` in `packages/aws-adapters` (the DynamoDB `Cases` table). Both pass the
 * same conformance suite (`case-state-conformance.ts`).
 *
 * Rules every implementation keeps:
 * - Reads are strongly consistent. An unknown, malformed or expired case ID reads as `undefined`.
 * - Every write sets an expiry `ttlSeconds` after that write. An item past its expiry reads as absent
 *   even if the store has not removed it yet (DynamoDB TTL deletion is lazy).
 * - `save` writes only if the stored revision still equals `expectedRevision`, so two writers that read
 *   the same revision cannot both succeed. The case file and the command that produced it are one
 *   write, so a reader never sees a case without its `lastCommand`, or the other way round.
 * - Returned objects are copies: changing them never changes the store.
 */
import type { CaseFile } from './casefile.js';
import type { SeedRecord } from './case-stores.js';

/** Default lifetime of every case item: 1 hour after its last write (AWS-7). */
export const DEFAULT_CASE_TTL_SECONDS = 3600;

/** The accepted command that produced a case revision. `fingerprint` identifies its request body. */
export interface CommandReceipt {
  commandId: string;
  fingerprint: string;
}

/** What the server keeps for one case. Only `file` is ever sent to the browser. */
export interface CaseState {
  file: CaseFile;
  /** What the seed wrote. Server-held, never sent to the browser or taken from a request. */
  seed: SeedRecord;
  /** The command that produced `file`. Absent at revision 0. */
  lastCommand?: CommandReceipt;
}

/** A command kept for replay after a later command has moved the case on. */
export interface LoggedCommand {
  fingerprint: string;
  /** The case file the command returned. */
  response: CaseFile;
}

export interface CaseStateStore {
  /** Writes a new case. Throws `CASE_EXISTS` if the ID is taken; the stored case is unchanged. */
  create(state: CaseState): Promise<void>;
  /** Strongly consistent read. `undefined` for an unknown, malformed or expired ID. */
  get(caseId: string): Promise<CaseState | undefined>;
  /**
   * Replaces the case only if its stored revision is `expectedRevision` and it has not expired.
   * `state.file.revision` must be `expectedRevision + 1` and `state.lastCommand` must be set, or the
   * call throws without writing. `stale` means nothing was written.
   */
  save(state: CaseState, expectedRevision: number): Promise<'saved' | 'stale'>;
  getCommand(caseId: string, commandId: string): Promise<LoggedCommand | undefined>;
  /** Keeps the first entry for a command ID; a later put for the same ID changes nothing. */
  putCommand(caseId: string, commandId: string, entry: LoggedCommand): Promise<void>;
}

// ---- Restore journal (spec 02 CMD-10) ----

export type RestorePhase = 'read' | 'written' | 'verified' | 'failed';

interface RestoreEntryBase {
  caseId: string;
  commandId: string;
  /** Snapshot that is imported, as named in the event detail. */
  snapshotRef: string;
}

/** From `written` on, `writtenAt` is the UTC time the import write returned. */
export type RestoreJournalEntry =
  | (RestoreEntryBase & { phase: 'read' })
  | (RestoreEntryBase & { phase: 'written' | 'verified' | 'failed'; writtenAt: string });

/**
 * One entry per case and restore `commandId`, written as the restore advances and kept apart from the
 * case, so that progress survives an invocation that dies before the case is saved.
 */
export interface RestoreJournal {
  get(caseId: string, commandId: string): Promise<RestoreJournalEntry | undefined>;
  /** Replaces the entry for the entry's case and command ID. */
  put(entry: RestoreJournalEntry): Promise<void>;
}
