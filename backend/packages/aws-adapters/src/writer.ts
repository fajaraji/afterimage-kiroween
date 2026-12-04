/**
 * Command-side writer for the four stores (spec 06 task 4; AWS-2, CMD-1, CMD-3, CMD-7, CMD-13).
 * It runs with the Lambda's own role and returns no evidence: every finding comes from the reader.
 *
 * - seed: `PutItem` of the primary item (with `expiresAt` for the table TTL, and only if no item
 *   exists), then `PutObject` of the export CSV and of the snapshot. It returns the `VersionId` S3
 *   reported for each object and the record tag, and fails if S3 reported no version (bucket not
 *   versioned): a backup read by version would otherwise have nothing to name.
 *   The analytics copy is not written here (CreateCaseRole has no access to CustomerAnalytics). The
 *   replica Lambda copies the primary item from the Customers stream (spec 06 task 6); until it has,
 *   a read of analytics finds nothing.
 * - remove: `DeleteItem` for primary and analytics. For export and backup, `DeleteObject` with the
 *   exact `VersionId` recorded at seed, which deletes that version permanently instead of adding a
 *   delete marker, and touches no other object or version.
 * - importBackupToPrimary: `GetObject` of the recorded snapshot version, checks case, subject and
 *   record tag, then writes that payload to the primary with `attribute_not_exists(pk)` so it never
 *   overwrites a live record. The item names the snapshot version and the command that imported it.
 *
 * Errors are thrown as `StoreWriteError` with a short code only.
 */
import type { CaseStoreId, SeedRecord, StoreWriter } from '@afterimage/contracts';
import { randomBytes } from 'node:crypto';
import { parseWriterConfig, type WriterConfig } from './config.js';
import { AdapterConfigError, StoreWriteError, safeErrorCode } from './errors.js';
import { customerKey, exportKey, parseCaseId, parseCommandId, parseStoreId, snapshotKey } from './keys.js';
import type { WritePorts } from './ports.js';
import { customerItem, exportCsv, isVersionId, parseSeedRecord, readSnapshot, restoredItem, snapshotJson } from './records.js';

/** Default item lifetime: 1 hour after the write (AWS-7). */
export const DEFAULT_TTL_SECONDS = 3600;

export interface StoreWriterOptions {
  /** Item lifetime in seconds after each write, 60 to 86400. */
  ttlSeconds?: number;
  now?: () => Date;
  /** Random record tag for the fictional payload. */
  newRecordTag?: () => string;
}

const ONLY_IF_ABSENT = { ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } } as const;

/** Runs one store call and reduces any failure to a short code. */
async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof StoreWriteError) throw err;
    throw new StoreWriteError(safeErrorCode(err, 'WRITE_FAILED'));
  }
}

export function createStoreWriter(ports: WritePorts, config: WriterConfig, options: StoreWriterOptions = {}): StoreWriter {
  const { customersTable, analyticsTable, bucketName } = parseWriterConfig(config);
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 86_400) throw new AdapterConfigError('INVALID_TTL');
  const now = options.now ?? (() => new Date());
  const newRecordTag = options.newRecordTag ?? (() => randomBytes(12).toString('base64url'));
  const expiresAt = () => Math.floor(now().getTime() / 1000) + ttlSeconds;
  const { dynamo, s3 } = ports;

  async function putVersioned(Key: string, Body: string, ContentType: string): Promise<string> {
    const out = await guarded(() => s3.putObject({ Bucket: bucketName, Key, Body, ContentType }));
    if (!isVersionId(out?.versionId)) throw new StoreWriteError('BUCKET_NOT_VERSIONED');
    return out.versionId;
  }

  const seed = async (caseId: string): Promise<SeedRecord> => {
    const id = parseCaseId(caseId);
    const recordTag = newRecordTag();
    const put = await guarded(() => dynamo.putItem({ TableName: customersTable, Item: customerItem(id, recordTag, expiresAt()), ...ONLY_IF_ABSENT }));
    if (put !== 'written') throw new StoreWriteError('CASE_ALREADY_SEEDED');
    const exportVersionId = await putVersioned(exportKey(id), exportCsv(id, recordTag), 'text/csv; charset=utf-8');
    const snapshotVersionId = await putVersioned(snapshotKey(id), snapshotJson(id, recordTag), 'application/json');
    return parseSeedRecord({ exportVersionId, snapshotVersionId, recordTag });
  };

  const remove = async (caseId: string, store: CaseStoreId, seedRecord: SeedRecord): Promise<void> => {
    const id = parseCaseId(caseId);
    const target = parseStoreId(store);
    const ref = parseSeedRecord(seedRecord);
    switch (target) {
      case 'primary':
        return guarded(() => dynamo.deleteItem({ TableName: customersTable, Key: customerKey(id) }));
      case 'analytics':
        if (analyticsTable === undefined) throw new StoreWriteError('NOT_CONFIGURED');
        return guarded(() => dynamo.deleteItem({ TableName: analyticsTable, Key: customerKey(id) }));
      case 'export':
        return guarded(() => s3.deleteObject({ Bucket: bucketName, Key: exportKey(id), VersionId: ref.exportVersionId }));
      case 'backup':
        return guarded(() => s3.deleteObject({ Bucket: bucketName, Key: snapshotKey(id), VersionId: ref.snapshotVersionId }));
    }
  };

  const importBackupToPrimary = async (caseId: string, seedRecord: SeedRecord, commandId: string): Promise<boolean> => {
    const id = parseCaseId(caseId);
    const ref = parseSeedRecord(seedRecord);
    const cmd = parseCommandId(commandId);
    const VersionId = ref.snapshotVersionId;
    const got = await guarded(() => s3.getObjectVersion({ Bucket: bucketName, Key: snapshotKey(id), VersionId }));
    if (got?.kind !== 'object' || typeof got.body !== 'string' || (got.versionId !== undefined && got.versionId !== VersionId)) return false;
    const snap = readSnapshot(got.body, id, ref.recordTag);
    if (snap.kind !== 'record' || snap.record.recordTag !== ref.recordTag) return false;
    const item = restoredItem(id, snap.record, { snapshotVersionId: VersionId, commandId: cmd }, expiresAt());
    const put = await guarded(() => dynamo.putItem({ TableName: customersTable, Item: item, ...ONLY_IF_ABSENT }));
    return put === 'written';
  };

  return Object.freeze({ seed, remove, importBackupToPrimary });
}
