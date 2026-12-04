/**
 * Verifier-side reader for the four stores (spec 06 task 4; VERIFY-2, VERIFY-3, VERIFY-4, VERIFY-7).
 *
 * Read scope per store:
 * - primary, analytics: `GetItem` with `ConsistentRead: true` on the base table (no index), by the
 *   case's key. No item is ABSENT. In analytics only, an exact replica tombstone (`isReplicaTombstone`:
 *   key, sequence guard, `replicaRemoved: true`, `expiresAt`, nothing else) is also ABSENT: the
 *   replica applied the primary's REMOVE and kept no attribute of the record (spec 06 task 6).
 * - export: `GetObject` of the CURRENT version of `cases/{caseId}/exports/customers.csv`. A 404 is
 *   ABSENT only when S3 also says the current version is not a delete marker, which means the key has
 *   no versions at all. A delete marker (older versions may remain) or a 404 whose headers cannot be
 *   seen is UNKNOWN. A noncurrent version written by something else would not be seen by this read;
 *   the writer erases the export by deleting the exact seeded version, so its own erase leaves none.
 * - backup: `GetObject` of `cases/{caseId}/snapshots/SNP-0042.json` with the `VersionId` recorded at
 *   seed. That version is the whole scope: a delete marker on the key does not hide it, and
 *   `NoSuchVersion` (that version was deleted) is ABSENT.
 *
 * - `readImport` (restore verification): one consistent `GetItem` of the primary item on the customers
 *   table, same deadline as `read`. PRESENT only if the item is this case's record and its
 *   `restoredFrom` names the snapshot, the seeded snapshot version and the given command ID. A matching
 *   record without that reference is FOREIGN; no item is ABSENT; a failed or malformed read is UNKNOWN.
 *
 * PRESENT needs the payload to name this case, subject and record tag. Every other outcome, including
 * a denied read (403), throttling, a malformed response and a read that passes the deadline, is
 * UNKNOWN with a short code. Invalid input throws before any client call.
 */
import type { CaseStoreId, ImportRead, ImportReference, SeedRecord, StoreRead, StoreReader } from '@afterimage/contracts';
import { parseReaderConfig, type ReaderConfig } from './config.js';
import { AdapterConfigError, safeErrorCode, withDeadline } from './errors.js';
import { customerKey, exportKey, parseCaseId, parseCommandId, parseStoreId, snapshotKey, type AdapterStoreId } from './keys.js';
import type { GetObjectResult, ReadPorts } from './ports.js';
import { isReplicaTombstone, namesImport, parseSeedRecord, recognizeImportedItem, recognizeExport, recognizeItem, recognizeSnapshot, type Recognized, type RecognizedSnapshot } from './records.js';

/** Per-read deadline. Four sequential reads in a scan stay inside the 10 s Lambda timeout. */
export const DEFAULT_READ_TIMEOUT_MS = 2000;

export interface StoreReaderOptions {
  /** Deadline for one read in milliseconds, 1 to 10000. */
  timeoutMs?: number;
}

const unknown = (errorCode: string): StoreRead => ({ state: 'UNKNOWN', errorCode });

/** Returns the port result if it has one of the two documented shapes, else undefined. */
function checked(got: unknown): GetObjectResult | undefined {
  const g = got as Partial<Record<string, unknown>> | null;
  if (typeof g !== 'object' || g === null) return undefined;
  if (g.kind === 'object') {
    return typeof g.body === 'string' && (g.versionId === undefined || typeof g.versionId === 'string') ? (g as GetObjectResult) : undefined;
  }
  if (g.kind === 'missing') {
    return (g.code === 'NoSuchKey' || g.code === 'NoSuchVersion') && (g.deleteMarker === undefined || typeof g.deleteMarker === 'boolean')
      ? (g as GetObjectResult)
      : undefined;
  }
  return undefined;
}

function fromRecognized(r: Recognized | RecognizedSnapshot): StoreRead {
  if (typeof r === 'object') return unknown(r.invalid);
  switch (r) {
    case 'present': return { state: 'PRESENT' };
    case 'absent': return { state: 'ABSENT' };
    case 'mismatch': return unknown('RECORD_MISMATCH');
    case 'invalid': return unknown('READ_INVALID');
  }
}

export function createStoreReader(ports: ReadPorts, config: ReaderConfig, options: StoreReaderOptions = {}): StoreReader {
  const { customersTable, analyticsTable, bucketName } = parseReaderConfig(config);
  const timeoutMs = options.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) throw new AdapterConfigError('INVALID_READ_TIMEOUT');
  const { dynamo, s3 } = ports;

  async function readOne(caseId: string, store: AdapterStoreId, seed: SeedRecord, signal: AbortSignal, expectImport?: ImportReference): Promise<StoreRead> {
    switch (store) {
      case 'primary':
      case 'analytics': {
        const TableName = store === 'primary' ? customersTable : analyticsTable;
        const out: unknown = await dynamo.getItem({ TableName, Key: customerKey(caseId), ConsistentRead: true }, signal);
        if (typeof out !== 'object' || out === null) return unknown('READ_INVALID');
        const item = (out as { Item?: unknown }).Item;
        // Only the replica writes tombstones, and only in analytics; one in primary is a mismatch.
        if (store === 'analytics' && isReplicaTombstone(item, caseId)) return { state: 'ABSENT' };
        const recognized = recognizeItem(item, caseId, seed.recordTag);
        // CMD-8: a verifying read of the primary must find this import, not just any matching record.
        if (store === 'primary' && expectImport && recognized === 'present' && !namesImport(item, expectImport)) return unknown('IMPORT_MISMATCH');
        return fromRecognized(recognized);
      }
      case 'export': {
        const got = checked(await s3.getObject({ Bucket: bucketName, Key: exportKey(caseId) }, signal));
        if (!got) return unknown('READ_INVALID');
        if (got.kind === 'missing') {
          if (got.code !== 'NoSuchKey') return unknown('READ_INVALID');
          if (got.deleteMarker === true) return unknown('DELETE_MARKER');
          if (got.deleteMarker !== false) return unknown('VERSION_SCOPE_UNKNOWN');
          return { state: 'ABSENT' };
        }
        return fromRecognized(recognizeExport(got.body, caseId, seed.recordTag));
      }
      case 'backup': {
        const VersionId = seed.snapshotVersionId;
        const got = checked(await s3.getObject({ Bucket: bucketName, Key: snapshotKey(caseId), VersionId }, signal));
        if (!got) return unknown('READ_INVALID');
        // Only that version is in scope, so "no such version" (or no such key) is a sound ABSENT.
        if (got.kind === 'missing') return { state: 'ABSENT' };
        if (got.versionId !== undefined && got.versionId !== VersionId) return unknown('VERSION_MISMATCH');
        return fromRecognized(recognizeSnapshot(got.body, caseId, seed.recordTag));
      }
    }
  }

  const read = async (caseId: string, store: CaseStoreId, seed: SeedRecord, expectImport?: ImportReference): Promise<StoreRead> => {
    const id = parseCaseId(caseId);
    const target = parseStoreId(store);
    const ref = parseSeedRecord(seed);
    try {
      return await withDeadline(timeoutMs, (signal) => readOne(id, target, ref, signal, expectImport));
    } catch (err) {
      return unknown(safeErrorCode(err));
    }
  };

  const readImport = async (caseId: string, seed: SeedRecord, commandId: string): Promise<ImportRead> => {
    const id = parseCaseId(caseId);
    const ref = parseSeedRecord(seed);
    const cmd = parseCommandId(commandId);
    try {
      return await withDeadline(timeoutMs, async (signal): Promise<ImportRead> => {
        const out: unknown = await dynamo.getItem({ TableName: customersTable, Key: customerKey(id), ConsistentRead: true }, signal);
        if (typeof out !== 'object' || out === null) return { state: 'UNKNOWN', errorCode: 'READ_INVALID' };
        return recognizeImportedItem((out as { Item?: unknown }).Item, id, ref, cmd);
      });
    } catch (err) {
      return { state: 'UNKNOWN', errorCode: safeErrorCode(err) };
    }
  };

  return Object.freeze({ read, readImport });
}
