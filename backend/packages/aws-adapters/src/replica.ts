/**
 * Analytics replica from the Customers stream (spec 06 task 6; AWS-5, AWS-7).
 *
 * The stream Lambda (`apps/lambdas/src/replica.ts`) hands each batch to `apply`. For each record, in
 * stream order, it writes the CustomerAnalytics item with the same key (`CASE#{caseId}`,
 * `SUBJECT#CUS-0713`):
 * - INSERT or MODIFY: the new image as delivered, plus `replicaSeq` and the replica's own `expiresAt`.
 * - REMOVE: a tombstone: the key, `replicaSeq`, `replicaRemoved: true` and `expiresAt`, and no
 *   attribute of the record. The reader counts an exact tombstone in analytics as ABSENT.
 *
 * Idempotency: every write is one PutItem with `attribute_not_exists(#seq) OR #seq < :seq`, so a change
 * applies only if it is newer than the last change applied to that key.
 * - A redelivered record has the same sequence number, fails the condition and changes nothing.
 * - An older record that arrives after a newer one (a retried or bisected batch) changes nothing, also
 *   after a REMOVE, because the tombstone keeps the guard.
 * - A restore import is a new INSERT on the primary with a higher sequence number, so the copy reappears.
 *
 * Why a tombstone and not DeleteItem: a delete would drop the guard, and a retried batch could then
 * re-apply an older INSERT and bring the copy back. Each replica item expires `ttlSeconds` (1 hour by
 * default, like every case item) after its write, and the event source mapping drops records older than
 * 1 hour, so a record older than a tombstone can no longer arrive once that tombstone has expired.
 * Scope limits: while a tombstone lives, its key still names the case and the fictional subject ID.
 * The commands Lambda's analytics erase deletes the item, guard included.
 *
 * Sequence numbers: DynamoDB Streams sends them as decimal strings of 21 to 40 digits. Those are past
 * Number.MAX_SAFE_INTEGER, and 40 digits is more than a DynamoDB number keeps (38 significant digits),
 * so neither a JS number nor an N attribute holds them exactly. The guard is an S attribute, the number
 * zero-padded to 40 digits (`sequenceSortKey`, via BigInt). DynamoDB compares two strings by their
 * UTF-8 bytes, which for digit strings of equal length is numeric order.
 *
 * Outcomes per record: a failed condition is a successful no-op (`REPLICA_STALE`). A malformed record, or
 * one whose key is not a case's customer item, is skipped (`REPLICA_RECORD_INVALID`,
 * `REPLICA_KEY_REJECTED`): a retry cannot make it valid, and the verifier reads the analytics store
 * directly either way. Any other write error stops the batch and returns that record's sequence number in
 * `batchItemFailures` (the mapping enables ReportBatchItemFailures). Lambda then retries from that record
 * in order; the records after it are not attempted in this invocation. An event that is not a list of
 * records throws, so it is never reported as applied.
 *
 * The table name comes from config (`ANALYTICS_TABLE`), never from the event. Log lines carry short
 * codes, the event name and a truncated case ID hash only.
 */
import { DEFAULT_CASE_TTL_SECONDS } from '@afterimage/contracts';
import { parseTableName, type ReplicaConfig } from './config.js';
import { AdapterConfigError, AdapterInputError, safeErrorCode } from './errors.js';
import { CASE_ID_PATTERN, customerKey } from './keys.js';
import { caseLogId, jsonLog } from './log.js';
import type { AttributeMap, AttributeValue, ReplicaPutInput, ReplicaTablePort } from './ports.js';
import { REPLICA_REMOVED_ATTRIBUTE, REPLICA_SEQUENCE_ATTRIBUTE, SEQUENCE_DIGITS } from './records.js';

export const REPLICA_CONDITION = 'attribute_not_exists(#seq) OR #seq < :seq';

/** A Lambda event source mapping delivers at most 10,000 records per batch. */
const MAX_RECORDS = 10_000;
/** The primary item is a few hundred bytes. An image far larger, wider or deeper is not one of ours. */
const MAX_IMAGE_CHARS = 16 * 1024;
const MAX_ATTRIBUTES = 64;
const MAX_DEPTH = 4;
const SEQUENCE_NUMBER = /^[0-9]{1,40}$/;
const NUMBER = /^-?[0-9]{1,38}(\.[0-9]{1,38})?([eE][+-]?[0-9]{1,3})?$/;
const ATTRIBUTE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const EVENT_NAMES = ['INSERT', 'MODIFY', 'REMOVE'] as const;
type EventName = (typeof EVENT_NAMES)[number];

export type ReplicaLogCode = 'REPLICA_APPLIED' | 'REPLICA_STALE' | 'REPLICA_RECORD_INVALID' | 'REPLICA_KEY_REJECTED' | 'REPLICA_WRITE_FAILED';

export interface ReplicaLogLine {
  code: ReplicaLogCode;
  /** The stream event name. */
  event?: EventName;
  /** `caseLogId` of the case, when the record names a valid one. */
  case?: string;
  /** Short error code of a failed write. */
  error?: string;
}

export interface ReplicaOptions {
  /** Replica item lifetime in seconds after each write, 60 to 86400. Default 3600 (AWS-7). */
  ttlSeconds?: number;
  now?: () => Date;
  /** Defaults to one JSON line on stdout. */
  log?: (line: ReplicaLogLine) => void;
}

/** The partial batch response Lambda reads when the mapping enables ReportBatchItemFailures. */
export interface StreamBatchResponse {
  batchItemFailures: { itemIdentifier: string }[];
}

export interface Replica {
  apply(event: unknown): Promise<StreamBatchResponse>;
}

/** Zero-pads a stream sequence number to 40 digits, so string order is numeric order. */
export function sequenceSortKey(sequenceNumber: string): string {
  if (typeof sequenceNumber !== 'string' || !SEQUENCE_NUMBER.test(sequenceNumber)) throw new AdapterInputError('INVALID_SEQUENCE_NUMBER');
  return BigInt(sequenceNumber).toString().padStart(SEQUENCE_DIGITS, '0');
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function isAttributeValue(v: unknown, depth: number): v is AttributeValue {
  if (!isObject(v)) return false;
  const types = Object.keys(v);
  if (types.length !== 1) return false;
  const type = types[0]!;
  const x = v[type];
  switch (type) {
    case 'S':
      return typeof x === 'string';
    case 'N':
      return typeof x === 'string' && NUMBER.test(x);
    case 'BOOL':
      return typeof x === 'boolean';
    case 'NULL':
      return x === true;
    case 'M':
      return depth < MAX_DEPTH && isAttributeMap(x, depth + 1);
    case 'L':
      return depth < MAX_DEPTH && Array.isArray(x) && x.length <= MAX_ATTRIBUTES && x.every((e) => isAttributeValue(e, depth + 1));
    default:
      return false;
  }
}

function isAttributeMap(v: unknown, depth: number): v is AttributeMap {
  if (!isObject(v)) return false;
  const entries = Object.entries(v);
  return entries.length <= MAX_ATTRIBUTES && entries.every(([name, value]) => ATTRIBUTE_NAME.test(name) && isAttributeValue(value, depth));
}

const isStringValue = (v: unknown): v is { S: string } => isObject(v) && Object.keys(v).length === 1 && typeof v.S === 'string';

/** The case ID if `keys` is exactly the customer key of a case, else undefined. */
function caseIdOfKey(keys: unknown): string | undefined {
  if (!isObject(keys) || Object.keys(keys).sort().join(',') !== 'pk,sk') return undefined;
  const { pk, sk } = keys;
  if (!isStringValue(pk) || !isStringValue(sk) || !pk.S.startsWith('CASE#')) return undefined;
  const caseId = pk.S.slice('CASE#'.length);
  if (!CASE_ID_PATTERN.test(caseId)) return undefined;
  return customerKey(caseId).sk === sk.S ? caseId : undefined;
}

interface Change {
  eventName: EventName;
  caseId: string;
  /** As the stream sent it: Lambda expects this exact string in `batchItemFailures`. */
  sequenceNumber: string;
  sortKey: string;
  /** The new image of an INSERT or MODIFY; absent for REMOVE. */
  image?: AttributeMap;
}

type Parsed =
  | { ok: true; change: Change }
  | { ok: false; code: 'REPLICA_RECORD_INVALID' | 'REPLICA_KEY_REJECTED'; eventName?: EventName; caseId?: string };

function parseRecord(record: unknown): Parsed {
  if (!isObject(record) || record.eventSource !== 'aws:dynamodb') return { ok: false, code: 'REPLICA_RECORD_INVALID' };
  const name = record.eventName;
  if (typeof name !== 'string' || !(EVENT_NAMES as readonly string[]).includes(name)) return { ok: false, code: 'REPLICA_RECORD_INVALID' };
  const eventName = name as EventName;
  const ddb = record.dynamodb;
  if (!isObject(ddb) || typeof ddb.SequenceNumber !== 'string' || !SEQUENCE_NUMBER.test(ddb.SequenceNumber)) {
    return { ok: false, code: 'REPLICA_RECORD_INVALID', eventName };
  }
  const caseId = caseIdOfKey(ddb.Keys);
  if (caseId === undefined) return { ok: false, code: 'REPLICA_KEY_REJECTED', eventName };
  const change: Change = { eventName, caseId, sequenceNumber: ddb.SequenceNumber, sortKey: sequenceSortKey(ddb.SequenceNumber) };
  if (eventName === 'REMOVE') return { ok: true, change };

  const image = ddb.NewImage;
  const invalid = { ok: false, code: 'REPLICA_RECORD_INVALID', eventName, caseId } as const;
  if (!isObject(image) || JSON.stringify(image).length > MAX_IMAGE_CHARS || !isAttributeMap(image, 0)) return invalid;
  if (Object.hasOwn(image, REPLICA_SEQUENCE_ATTRIBUTE) || Object.hasOwn(image, REPLICA_REMOVED_ATTRIBUTE)) return invalid;
  if (caseIdOfKey({ pk: image.pk, sk: image.sk }) !== caseId) return invalid;
  return { ok: true, change: { ...change, image } };
}

function logLine(code: ReplicaLogCode, eventName?: EventName, caseId?: string, error?: string): ReplicaLogLine {
  return {
    code,
    ...(eventName === undefined ? {} : { event: eventName }),
    ...(caseId === undefined ? {} : { case: caseLogId(caseId) }),
    ...(error === undefined ? {} : { error }),
  };
}

export function createReplica(port: ReplicaTablePort, config: ReplicaConfig, options: ReplicaOptions = {}): Replica {
  const TableName = parseTableName('ANALYTICS_TABLE', config.analyticsTable);
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_CASE_TTL_SECONDS;
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 86_400) throw new AdapterConfigError('INVALID_TTL');
  const now = options.now ?? (() => new Date());
  const log = options.log ?? jsonLog;

  function itemFor(change: Change): AttributeMap {
    const guard: AttributeMap = {
      [REPLICA_SEQUENCE_ATTRIBUTE]: { S: change.sortKey },
      expiresAt: { N: String(Math.floor(now().getTime() / 1000) + ttlSeconds) },
    };
    if (change.image !== undefined) return { ...change.image, ...guard };
    const key = customerKey(change.caseId);
    return { pk: { S: key.pk }, sk: { S: key.sk }, ...guard, [REPLICA_REMOVED_ATTRIBUTE]: { BOOL: true } };
  }

  const apply = async (event: unknown): Promise<StreamBatchResponse> => {
    const records = isObject(event) ? event.Records : undefined;
    if (!Array.isArray(records) || records.length > MAX_RECORDS) throw new AdapterInputError('REPLICA_EVENT_INVALID');

    for (const record of records) {
      const parsed = parseRecord(record);
      if (!parsed.ok) {
        log(logLine(parsed.code, parsed.eventName, parsed.caseId));
        continue;
      }
      const { change } = parsed;
      const input: ReplicaPutInput = {
        TableName,
        Item: itemFor(change),
        ConditionExpression: REPLICA_CONDITION,
        ExpressionAttributeNames: { '#seq': REPLICA_SEQUENCE_ATTRIBUTE },
        ExpressionAttributeValues: { ':seq': { S: change.sortKey } },
      };
      let outcome: unknown;
      let error: string | undefined;
      try {
        outcome = await port.putItem(input);
        if (outcome !== 'written' && outcome !== 'condition-failed') error = 'WRITE_INVALID';
      } catch (err) {
        error = safeErrorCode(err, 'WRITE_FAILED');
      }
      if (error !== undefined) {
        log(logLine('REPLICA_WRITE_FAILED', change.eventName, change.caseId, error));
        return { batchItemFailures: [{ itemIdentifier: change.sequenceNumber }] };
      }
      log(logLine(outcome === 'written' ? 'REPLICA_APPLIED' : 'REPLICA_STALE', change.eventName, change.caseId));
    }
    return { batchItemFailures: [] };
  };

  return Object.freeze({ apply });
}
