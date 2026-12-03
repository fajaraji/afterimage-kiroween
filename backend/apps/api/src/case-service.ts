/**
 * Case state machine behind the browser API. Mirrors the frontend demo semantics (lib/case.ts runDemo),
 * but every finding comes from a direct read through the `Verifier`; a failed read is `unreachable`.
 *
 * One deliberate difference from runDemo (spec 02 CMD-11): after a verified return, analytics keeps its
 * finding but gets `pendingCheck: true`, because the replica stream may copy the restored record.
 *
 * Case state, command log and restore journal live behind the case-state port (spec 06 task 5):
 * in memory for the local shell, the DynamoDB `Cases` table on AWS. A command is saved with a
 * conditional write on `revision`, so of two invocations that read the same revision only one saves;
 * the other answers `stale` (409). The case file and the command that produced it (`lastCommand`) are
 * one write. A command is copied to the command log only when the next command is about to replace
 * `lastCommand`, so every accepted command stays replayable and a log entry never names a revision
 * that was not saved.
 *
 * AWS-8: nothing is written to the case before the final save. An invocation that dies earlier leaves
 * the case at its previous revision; one that dies after the save leaves the new revision, and a retry
 * of its `commandId` gets the saved result. Store writes made before such a crash are not recorded in
 * the case, but no finding claims otherwise: findings change only through a read.
 *
 * AWS-7 (spec 06 task 7): `create` claims a slot of the global active-case cap before the seed and
 * throws `CaseLimitReached` when the cap is reached; every command that is about to be saved refreshes
 * the case's lease first, so a case kept alive by commands keeps counting.
 *
 * Commands on one case also run one at a time within one process. That saves wasted store calls in
 * the local shell; correctness across processes comes from the conditional save alone. The `SeedRecord`
 * from the seed is kept in the case state and never appears in the `CaseFile`.
 */
import { randomBytes } from 'node:crypto';
import type { ActiveCaseCap, CaseEvent, CaseFile, CaseState, CaseStateStore, CaseStoreId, StoreEvidence } from '@afterimage/contracts';
import { InMemoryActiveCases } from './active-cases.js';
import { InMemoryCaseState } from './case-state.js';
import type { CaseStores, SeedRecord, StoreWriter } from './case-stores.js';
import { InMemoryRestoreJournal, type RestoreJournal } from './restore-journal.js';
import { Verifier, type Observation } from './verifier.js';

export type Command =
  | { type: 'erase-primary' | 'scan' | 'restore' }
  | { type: 'erase-copy' | 'inspect'; store: CaseStoreId };

export type ApplyResult =
  | { kind: 'ok'; file: CaseFile }
  | { kind: 'not-found' }
  | { kind: 'stale' }
  | { kind: 'reused' }
  | { kind: 'rejected'; code: string };

export interface CaseServiceOptions {
  now?: () => Date;
  newId?: () => string;
  /** Case state and command log. Defaults to in-memory. */
  state?: CaseStateStore;
  /** Restore progress kept outside the case snapshot (CMD-10). Defaults to an in-memory journal. */
  journal?: RestoreJournal;
  /** Global active-case cap (AWS-7). Defaults to an in-memory cap of `DEFAULT_MAX_ACTIVE_CASES`. */
  activeCases?: ActiveCaseCap;
}

/** `create` refused a new case because the global active-case cap is reached (HTTP 429). */
export class CaseLimitReached extends Error {
  constructor() {
    super('CASE_LIMIT_REACHED');
    this.name = 'CASE_LIMIT_REACHED';
  }
}

const STORE_IDS: readonly CaseStoreId[] = ['primary', 'analytics', 'export', 'backup'];
const NAMES: Record<CaseStoreId, string> = {
  primary: 'Primary database',
  analytics: 'Analytics replica',
  export: 'File export',
  backup: 'Backup vault',
};
const RESOURCES: Record<CaseStoreId, string> = {
  primary: 'customers',
  analytics: 'customer-analytics',
  export: 'exports/customers.csv',
  backup: 'snapshots/SNP-0042',
};
const LABEL: Record<StoreEvidence['finding'], string> = {
  unchecked: 'Unchecked',
  found: 'Copy found',
  clear: 'Verified clear',
  returned: 'Resurrected',
  unreachable: 'Unverified',
};
const SNAPSHOT = 'SNP-0042';

const CASE_ID = /^[A-Za-z0-9_-]{16,64}$/;
export const isCaseIdShape = (v: string) => CASE_ID.test(v);

class Rejected extends Error {
  constructor(readonly code: string) { super(code); }
}

const find = (file: CaseFile, id: CaseStoreId) => file.stores.find((s) => s.id === id)!;
const outcome = (s: StoreEvidence): 'clear' | 'found' | 'unverified' => {
  if (s.pendingCheck) return 'unverified';
  if (s.finding === 'clear') return 'clear';
  if (s.finding === 'found' || s.finding === 'returned') return 'found';
  return 'unverified';
};

export class CaseService {
  /** Tail of the command queue per case, in this process only. */
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly writer: StoreWriter;
  private readonly verifier: Verifier;
  private readonly state: CaseStateStore;
  private readonly journal: RestoreJournal;
  private readonly activeCases: ActiveCaseCap;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(stores: CaseStores, options: CaseServiceOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => randomBytes(16).toString('base64url'));
    this.state = options.state ?? new InMemoryCaseState();
    this.journal = options.journal ?? new InMemoryRestoreJournal();
    this.activeCases = options.activeCases ?? new InMemoryActiveCases();
    this.writer = stores.writer;
    this.verifier = new Verifier(stores.reader, this.now);
  }

  /**
   * Opens a new case. The active-case slot is claimed before anything is written, so a refused case
   * (`CaseLimitReached`) costs no store write. If the seed or the case write fails, the slot is
   * released and the original error is thrown; if the release fails too, the slot frees itself when
   * its lease expires.
   */
  async create(): Promise<CaseFile> {
    const id = this.newId();
    if ((await this.activeCases.claim(id)) === 'full') throw new CaseLimitReached();
    try {
      const at = this.now().toISOString();
      const seed = await this.writer.seed(id);
      const file: CaseFile = {
        version: 1, id, revision: 0, reference: 'ER-017',
        subject: { name: 'Evelyn Marlow', id: 'CUS-0713' }, startedAt: at, erasureRequested: false,
        stores: STORE_IDS.map((s) => ({
          id: s, resource: RESOURCES[s], finding: 'unchecked', pendingCheck: false, checkedAt: null,
          sourceId: s === 'primary' ? null : 'primary',
        })),
        events: [{ seq: 1, at, kind: 'opened', title: 'Case opened', detail: 'A fictional customer record was seeded across four storage locations.', store: null }],
      };
      await this.state.create({ file, seed: { ...seed } });
      return structuredClone(file);
    } catch (error) {
      await this.activeCases.release(id).catch(() => undefined);
      throw error;
    }
  }

  /** The stored case, or `undefined` for an unknown or expired ID. */
  async get(id: string): Promise<CaseFile | undefined> {
    return (await this.state.get(id))?.file;
  }

  apply(id: string, commandId: string, expectedRevision: number, command: Command): Promise<ApplyResult> {
    return this.exclusive(id, () => this.applyNow(id, commandId, expectedRevision, command));
  }

  /** Runs `task` after every earlier task for the same case has settled. */
  private exclusive<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const result = previous.then(task, task);
    const tail = result.catch(() => undefined);
    this.queues.set(id, tail);
    void tail.then(() => {
      if (this.queues.get(id) === tail) this.queues.delete(id);
    });
    return result;
  }

  private async applyNow(id: string, commandId: string, expectedRevision: number, command: Command): Promise<ApplyResult> {
    const stored = await this.state.get(id);
    if (!stored) return { kind: 'not-found' };
    const fingerprint = JSON.stringify([expectedRevision, command]);
    // A replayed commandId gets its stored result before the revision check.
    const replayed = await this.replay(stored, commandId, fingerprint);
    if (replayed) return replayed;
    if (expectedRevision !== stored.file.revision) return { kind: 'stale' };

    const next = structuredClone(stored.file);
    try {
      await this.run(next, stored.seed, command, this.now().toISOString(), commandId);
    } catch (error) {
      if (error instanceof Rejected) return { kind: 'rejected', code: error.code };
      throw error;
    }
    next.revision += 1;
    // The save below extends the case's expiry, so extend its active-case lease first (AWS-7). The lease
    // is written before the case, which keeps it at least as long as the case.
    await this.activeCases.refresh(id);
    // The save below replaces `lastCommand`. Log the command it replaces first, so it stays replayable
    // even if this invocation dies between the two writes. The entry is the response that command saved.
    if (stored.lastCommand) {
      await this.state.putCommand(id, stored.lastCommand.commandId, { fingerprint: stored.lastCommand.fingerprint, response: stored.file });
    }
    const saved = await this.state.save({ file: next, seed: stored.seed, lastCommand: { commandId, fingerprint } }, expectedRevision);
    if (saved === 'saved') return { kind: 'ok', file: structuredClone(next) };
    // Another invocation saved first. If it ran this same command, answer with its saved result.
    const current = await this.state.get(id);
    if (!current) return { kind: 'not-found' };
    return (await this.replay(current, commandId, fingerprint)) ?? { kind: 'stale' };
  }

  /** The saved result of `commandId`, `reused` if that ID was saved with another body, or undefined. */
  private async replay(stored: CaseState, commandId: string, fingerprint: string): Promise<ApplyResult | undefined> {
    const answer = (savedFingerprint: string, file: CaseFile): ApplyResult =>
      savedFingerprint === fingerprint ? { kind: 'ok', file } : { kind: 'reused' };
    if (stored.lastCommand?.commandId === commandId) return answer(stored.lastCommand.fingerprint, stored.file);
    const logged = await this.state.getCommand(stored.file.id, commandId);
    return logged ? answer(logged.fingerprint, logged.response) : undefined;
  }

  private async run(file: CaseFile, seed: SeedRecord, command: Command, at: string, commandId: string): Promise<void> {
    const log = (kind: CaseEvent['kind'], title: string, detail: string, store: CaseStoreId | null, when = at) =>
      file.events.push({ seq: file.events.at(-1)!.seq + 1, at: when, kind, title, detail, store });

    /**
     * Records one observation as the store's finding. Returns true only for a read that confirms a restore.
     * Every read event names its store, its UTC read time and its result in `detail` (spec 05 REPORT-1,
     * spec 03 VERIFY-5), so the certificate can set the primary reads before and after a restore side by
     * side. `afterRestore` is the snapshot reference of the import this read verifies. The error code of
     * a failed read stays out of `detail`; the read is only reported as failed and unverified (REPORT-2).
     */
    const record = (obs: Observation, afterRestore?: string): boolean => {
      const id = obs.store;
      const item = find(file, id);
      const read = `${NAMES[id]} read at ${obs.checkedAt}`;
      const importNote = afterRestore ? ` after the import of snapshot ${afterRestore}` : '';
      if (obs.state === 'UNKNOWN') {
        item.finding = 'unreachable';
        item.checkedAt = null;
        log('inspection', `${NAMES[id]} · ${LABEL.unreachable}`, `${read} failed${importNote}. This location is unverified.`, id, obs.checkedAt);
        return false;
      }
      const present = obs.state === 'PRESENT';
      item.finding = present ? (afterRestore || item.finding === 'returned' ? 'returned' : 'found') : 'clear';
      item.checkedAt = obs.checkedAt;
      item.pendingCheck = false;
      if (afterRestore && present) {
        log('return', `${NAMES[id]} · ${LABEL.returned}`, `${read} confirmed the record returned from snapshot ${afterRestore} in the backup vault.`, id, obs.checkedAt);
        return true;
      }
      log('inspection', `${NAMES[id]} · ${LABEL[item.finding]}`,
        present ? `${read} returned a matching customer record${importNote}.` : `${read} found no matching customer record${importNote}.`, id, obs.checkedAt);
      return false;
    };
    const inspect = async (id: CaseStoreId, afterRestore?: string) => record(await this.verifier.observe(file.id, id, seed), afterRestore);

    if (command.type === 'erase-primary') {
      if (file.erasureRequested) throw new Rejected('ALREADY_REQUESTED');
      await this.writer.remove(file.id, 'primary', seed);
      file.erasureRequested = true;
      find(file, 'primary').pendingCheck = true;
      log('erasure', 'Primary erasure requested', 'The active record was removed. A new inspection is due.', 'primary');
      return;
    }
    if (!file.erasureRequested) throw new Rejected('ERASE_PRIMARY_FIRST');
    switch (command.type) {
      case 'scan':
        // One read after another, so the events keep the order of the stores and of their read times.
        for (const id of STORE_IDS) await inspect(id);
        return;
      case 'inspect':
        await inspect(command.store);
        return;
      case 'erase-copy': {
        if (outcome(find(file, command.store)) !== 'found') throw new Rejected('INSPECT_FIRST');
        await this.writer.remove(file.id, command.store, seed);
        find(file, command.store).pendingCheck = true;
        log('erasure', 'Copy erasure requested', `${NAMES[command.store]} awaits an independent recheck.`, command.store);
        return;
      }
      case 'restore': {
        const entry = await this.journal.get(file.id, commandId);
        const base = { caseId: file.id, commandId, snapshotRef: entry?.snapshotRef ?? SNAPSHOT };
        let writtenAt: string;
        if (entry && entry.phase !== 'read') {
          // CMD-10: an earlier delivery of this command already imported. Resume at the verifying read.
          writtenAt = entry.writtenAt;
        } else {
          if (outcome(find(file, 'primary')) !== 'clear' || outcome(find(file, 'backup')) !== 'found') throw new Rejected('RESTORE_NOT_ALLOWED');
          await this.journal.put({ ...base, phase: 'read' });
          if (!(await this.writer.importBackupToPrimary(file.id, seed, commandId))) throw new Rejected('RESTORE_NOT_ALLOWED');
          writtenAt = this.now().toISOString();
          await this.journal.put({ ...base, phase: 'written', writtenAt });
        }
        find(file, 'primary').sourceId = 'backup';
        log('restore', 'Backup restored', `Snapshot ${base.snapshotRef} was imported from the backup vault into the primary database.`, 'backup', writtenAt);
        const returned = await inspect('primary', base.snapshotRef);
        // CMD-11: the replica may repopulate from the restored record. Keep its finding, require a new read.
        if (returned) find(file, 'analytics').pendingCheck = true;
        await this.journal.put({ ...base, phase: returned ? 'verified' : 'failed', writtenAt });
        return;
      }
    }
  }
}
