/**
 * Store adapter interfaces for the four case stores (spec 03 VERIFY-7, spec 06 task 4). Types only.
 *
 * Implementations: the in-memory test fake in `apps/api/src/case-stores.ts` and the AWS adapters in
 * `packages/aws-adapters`. They live here so both can implement the same interface without one
 * package importing the other.
 *
 * The caller names only a case ID, an allowlisted store ID, the server-held `SeedRecord` and, for a
 * restore read as well as the import, the command ID. No table names, keys, paths, ARNs or version IDs come from a request.
 *
 * Reads and writes are separate objects: the verifier gets only a `StoreReader`, and the command path
 * gets only a `StoreWriter`, so a write result can never be turned into a finding.
 */
import type { CaseStoreId } from './casefile.js';

/** Result of one direct read. Anything other than a successful, well-formed read is `UNKNOWN`. */
export type StoreRead = { state: 'PRESENT' | 'ABSENT' } | { state: 'UNKNOWN'; errorCode: string };

/** Result of the restore verification read of the primary. `FOREIGN` and `UNKNOWN` carry a short error code. */
export type ImportRead =
  | { state: 'PRESENT' }
  | { state: 'ABSENT' }
  | { state: 'FOREIGN'; errorCode: string }
  | { state: 'UNKNOWN'; errorCode: string };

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

/**
 * The import a verifying read must find on the primary (CMD-8): the snapshot version that was imported
 * and the command that imported it. Both are server-held values, never taken from a request.
 */
export interface ImportReference {
  snapshotVersionId: string;
  commandId: string;
}

/**
 * Read-only adapter. It has no way to change a store. Every read settles: a hang becomes `UNKNOWN`.
 * With `expectImport`, a primary read is PRESENT only if the record also names that import; a record
 * without it, or with another version or command, is `UNKNOWN` (`IMPORT_MISMATCH`). Other stores ignore it.
 */
export interface StoreReader {
  read(caseId: string, store: CaseStoreId, seed: SeedRecord, expectImport?: ImportReference): Promise<StoreRead>;
  /**
   * Restore verification read. Reads the primary only, strongly consistent. `seed.snapshotVersionId` and
   * `commandId` are the expected import reference. PRESENT: the record is this case's and names that
   * import. ABSENT: no record. FOREIGN: a record exists but is not this case's, or lacks or mismatches
   * the import reference. UNKNOWN: the read failed or was malformed.
   */
  readImport(caseId: string, seed: SeedRecord, commandId: string): Promise<ImportRead>;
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
