/**
 * IN-MEMORY TEST FAKE for the four case stores. It only supports local development and tests.
 * It is not evidence about any real store. The AWS adapters in `packages/aws-adapters` (spec 06 task 4)
 * implement the same interfaces against DynamoDB and S3.
 *
 * The caller can name only a case ID and an allowlisted store ID. No keys, paths or ARNs.
 *
 * Reads and writes are separate objects (VERIFY-7): the `Verifier` gets only a `StoreReader`, and the
 * command path gets only a `StoreWriter`, so a write result can never be turned into a finding.
 * On AWS they are built from separate clients; here they only share the fake's data, which plays the
 * part of the store itself. The fake ignores the `SeedRecord` version IDs: it keeps one copy per store.
 */
import type { CaseStoreId, CaseStores, SeedRecord, StoreReader, StoreWriter } from '@afterimage/contracts';

export type { CaseStores, SeedRecord, StoreRead, StoreReader, StoreWriter } from '@afterimage/contracts';

const ALL: readonly CaseStoreId[] = ['primary', 'analytics', 'export', 'backup'];

/** The seed record the fake returns for every case. Its values mean nothing outside this fake. */
export const IN_MEMORY_SEED: SeedRecord = Object.freeze({
  exportVersionId: 'in-memory-export',
  snapshotVersionId: 'in-memory-snapshot',
  recordTag: 'in-memory-tag',
});

export class InMemoryCaseStores implements CaseStores {
  private readonly data = new Map<string, Set<CaseStoreId>>();
  private readonly down = new Set<CaseStoreId>();
  private failPrimaryAfterImport = false;

  readonly reader: StoreReader = {
    read: async (caseId, store) => {
      if (this.down.has(store)) return { state: 'UNKNOWN', errorCode: 'STORE_UNREACHABLE' };
      const held = this.data.get(caseId);
      if (!held) return { state: 'UNKNOWN', errorCode: 'CASE_NOT_SEEDED' };
      return { state: held.has(store) ? 'PRESENT' : 'ABSENT' };
    },
  };

  readonly writer: StoreWriter = {
    seed: async (caseId) => {
      this.data.set(caseId, new Set(ALL));
      return { ...IN_MEMORY_SEED };
    },
    remove: async (caseId, store) => {
      this.data.get(caseId)?.delete(store);
    },
    importBackupToPrimary: async (caseId) => {
      const held = this.data.get(caseId);
      if (!held || !held.has('backup') || held.has('primary')) return false;
      held.add('primary');
      if (this.failPrimaryAfterImport) {
        this.failPrimaryAfterImport = false;
        this.down.add('primary');
      }
      return true;
    },
  };

  /** Test switch: make a store unreadable. */
  setUnreachable(store: CaseStoreId, value: boolean): void {
    if (value) this.down.add(store);
    else this.down.delete(store);
  }

  /** Test switch: the primary becomes unreadable right after the next restore import. */
  failReadsAfterNextImport(): void {
    this.failPrimaryAfterImport = true;
  }

  /** Test switch: a copy written by something other than the API, such as the replica stream after a restore. */
  putOutOfBand(caseId: string, store: CaseStoreId): void {
    this.data.get(caseId)?.add(store);
  }
}
