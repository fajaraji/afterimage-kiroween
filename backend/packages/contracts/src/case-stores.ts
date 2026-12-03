/**
 * Store adapter interfaces for the four case stores (spec 03 VERIFY-7, spec 06 task 4). Types only.
 *
 * Implementations: the in-memory test fake in `apps/api/src/case-stores.ts` and the AWS adapters in
 * `packages/aws-adapters`. They live here so both can implement the same interface without one
 * package importing the other.
 *
 * The caller names only a case ID, an allowlisted store ID, the server-held `SeedRecord` and, for a
 * restore, the command ID. No table names, keys, paths, ARNs or version IDs come from a request.
 *
 * Reads and writes are separate objects: the verifier gets only a `StoreReader`, and the command path
 * gets only a `StoreWriter`, so a write result can never be turned into a finding.
 */
import type { CaseStoreId } from './casefile.js';

/** Result of one direct read. Anything other than a successful, well-formed read is `UNKNOWN`. */
export type StoreRead = { state: 'PRESENT' | 'ABSENT' } | { state: 'UNKNOWN'; errorCode: string };

/**
 * What the seed wrote, as reported by the stores. The server keeps it with the case and never sends it
 * to the browser or takes it from a request. It names the object versions that later reads and
 * deletes refer to.
 */
export interface SeedRecord {
  /** S3 `VersionId` returned when the export object was written. Erasing the export deletes this version. */
  exportVersionId: string;
  /** S3 `VersionId` returned when the snapshot was written. The backup read covers exactly this version. */
  snapshotVersionId: string;
  /** Random tag in the fictional payload, so a read can tell this case's record from any other write. */
  recordTag: string;
}

/** Read-only adapter. It has no way to change a store. Every read settles: a hang becomes `UNKNOWN`. */
export interface StoreReader {
  read(caseId: string, store: CaseStoreId, seed: SeedRecord): Promise<StoreRead>;
}

/** Write side. It returns no evidence about the stores. */
export interface StoreWriter {
  /** Seeds the fictional record for one case and returns what was written. Fails if any write fails. */
  seed(caseId: string): Promise<SeedRecord>;
  /** Removes the record from one store. */
  remove(caseId: string, store: CaseStoreId, seed: SeedRecord): Promise<void>;
  /**
   * Conditional import of the retained snapshot version into the primary. Returns false when nothing was
   * imported: the primary already holds a record, or the snapshot version is gone or does not hold this
   * case's subject.
   */
  importBackupToPrimary(caseId: string, seed: SeedRecord, commandId: string): Promise<boolean>;
}

export interface CaseStores {
  readonly reader: StoreReader;
  readonly writer: StoreWriter;
}
