/**
 * Case-state store and restore journal on the DynamoDB `Cases` table (spec 06 task 5; AWS-7, AWS-8,
 * CMD-5, CMD-10). It runs with the calling Lambda's own role and uses only GetItem and PutItem.
 *
 * Items of one case share `pk` = `CASE#{caseId}`:
 * - `sk` = `STATE`: `revision` (number), `file` (the CaseFile as JSON text), `seed` (map),
 *   `lastCommandId` and `lastFingerprint` (the command that produced `file`).
 * - `sk` = `COMMAND#{commandId}`: `fingerprint` and `response` (CaseFile JSON) of an older command.
 * - `sk` = `RESTORE#{commandId}`: `phase`, `snapshotRef` and, from `written` on, `writtenAt`.
 * Every item also has `caseId`, `synthetic: true` and `expiresAt` (epoch seconds, the table's TTL
 * attribute), set `ttlSeconds` after the write.
 *
 * - Every read is `GetItem` with `ConsistentRead: true`. An item whose `expiresAt` has passed reads as
 *   absent, because DynamoDB deletes expired items lazily. A stored item that does not parse back to
 *   a valid case is `CASE_STATE_INVALID`, never a case.
 * - `create`: `attribute_not_exists(#pk)`. `save`: `#revision = :expected AND #expiresAt > :now`,
 *   so a stale or expired case is never overwritten and `save` never creates one.
 * - `putCommand`: `attribute_not_exists(#pk)`; a failed condition means the command is already logged.
 * - Journal puts are unconditional: one restore command moves its own entry forward.
 * - An item whose estimated size passes `MAX_CASE_ITEM_BYTES` is refused before any call, below
 *   DynamoDB's 400 KB item limit.
 *
 * Keys come only from a case ID in the API's format and a command ID in the envelope's format; a
 * malformed ID throws on a write and reads as absent. Errors carry a short code only.
 */
import {
  DEFAULT_CASE_TTL_SECONDS,
  parseCaseFile,
  type CaseFile,
  type CaseState,
  type CaseStateStore,
  type LoggedCommand,
  type RestoreJournal,
  type RestoreJournalEntry,
  type RestorePhase,
} from '@afterimage/contracts';
import { parseTableName, type CaseStateConfig } from './config.js';
import { AdapterConfigError, AdapterInputError, CaseStateError, safeErrorCode } from './errors.js';
import { caseStateKey, commandLogKey, parseCaseId, parseCommandId, restoreJournalKey, type TableKey } from './keys.js';
import type { CaseTablePort, CaseTablePutInput } from './ports.js';
import { parseSeedRecord } from './records.js';

/**
 * Largest item this store writes. DynamoDB's limit is 400 KB; `itemBytes` is an upper-bound estimate,
 * and the margin covers the difference. A full demo run is below 16 KB (apps/api case-service tests).
 */
export const MAX_CASE_ITEM_BYTES = 350 * 1024;
const MAX_FINGERPRINT_CHARS = 1024;
const SNAPSHOT_REF = /^[A-Za-z0-9_-]{1,64}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const PHASES: readonly RestorePhase[] = ['read', 'written', 'verified', 'failed'];

const ONLY_IF_ABSENT = { ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } } as const;
export const REVISION_CONDITION = '#revision = :expected AND #expiresAt > :now';

export interface CaseStateOptions {
  /** Item lifetime in seconds after each write, 60 to 86400. */
  ttlSeconds?: number;
  now?: () => Date;
}

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

function valueBytes(value: unknown): number {
  if (typeof value === 'string') return utf8Bytes(value);
  if (typeof value === 'number') return 21;
  if (typeof value === 'boolean' || value === null) return 1;
  if (Array.isArray(value)) return 3 + value.reduce<number>((n, v) => n + 1 + valueBytes(v), 0);
  if (typeof value === 'object') {
    return 3 + Object.entries(value as Record<string, unknown>).reduce<number>((n, [k, v]) => n + 1 + utf8Bytes(k) + valueBytes(v), 0);
  }
  return 0;
}

/**
 * Upper-bound estimate of an item's size as DynamoDB counts it: attribute names and string values in
 * UTF-8 bytes, 21 bytes per number, 1 per boolean or null, 3 per map or list plus 1 per element.
 */
export function itemBytes(item: Record<string, unknown>): number {
  return Object.entries(item).reduce((n, [name, v]) => n + utf8Bytes(name) + valueBytes(v), 0);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const invalid = () => new CaseStateError('CASE_STATE_INVALID');
const isFingerprint = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_FINGERPRINT_CHARS;

/** Runs one table call and reduces any failure to a short code. */
async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof CaseStateError) throw err;
    throw new CaseStateError(safeErrorCode(err, 'CASE_STATE_FAILED'));
  }
}

/** Key for a read. A malformed ID cannot name an item, so it reads as absent. */
function readKey(derive: () => TableKey): TableKey | undefined {
  try {
    return derive();
  } catch (err) {
    if (err instanceof AdapterInputError) return undefined;
    throw err;
  }
}

function checkFile(file: CaseFile, caseId: string): void {
  if (!parseCaseFile(file).ok || file.id !== caseId) throw new CaseStateError('INVALID_CASE_FILE');
}

function parseStoredFile(raw: unknown, caseId: string): CaseFile {
  if (typeof raw !== 'string') throw invalid();
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  const parsed = parseCaseFile(doc);
  if (!parsed.ok || parsed.value.id !== caseId) throw invalid();
  return parsed.value;
}

function parseStoredSeed(raw: unknown) {
  try {
    return parseSeedRecord(raw);
  } catch {
    throw invalid();
  }
}

function checkJournalEntry(entry: RestoreJournalEntry): void {
  const writtenOk = entry.phase === 'read' || (typeof entry.writtenAt === 'string' && ISO_UTC.test(entry.writtenAt));
  if (!PHASES.includes(entry.phase) || !SNAPSHOT_REF.test(entry.snapshotRef) || !writtenOk) throw new CaseStateError('INVALID_JOURNAL_ENTRY');
}

export function createCaseState(port: CaseTablePort, config: CaseStateConfig, options: CaseStateOptions = {}): { cases: CaseStateStore; journal: RestoreJournal } {
  const TableName = parseTableName('CASES_TABLE', config.casesTable);
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_CASE_TTL_SECONDS;
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 86_400) throw new AdapterConfigError('INVALID_TTL');
  const now = options.now ?? (() => new Date());
  const nowSeconds = () => Math.floor(now().getTime() / 1000);

  /** Consistent read of one item; `undefined` if it is missing or past its expiry. */
  async function read(key: TableKey): Promise<Record<string, unknown> | undefined> {
    const out = await guarded(() => port.getItem({ TableName, Key: key, ConsistentRead: true }));
    const item = out?.Item;
    if (item === undefined) return undefined;
    if (!isObject(item) || item.pk !== key.pk || item.sk !== key.sk || !Number.isSafeInteger(item.expiresAt)) throw invalid();
    return (item.expiresAt as number) > nowSeconds() ? item : undefined;
  }

  async function write(input: Omit<CaseTablePutInput, 'TableName'>): Promise<'written' | 'condition-failed'> {
    if (itemBytes(input.Item) > MAX_CASE_ITEM_BYTES) throw new CaseStateError('CASE_STATE_TOO_LARGE');
    return guarded(() => port.putItem({ TableName, ...input }));
  }

  function stateItem(state: CaseState, at: number): Record<string, unknown> {
    const id = parseCaseId(state.file.id);
    checkFile(state.file, id);
    const seed = parseSeedRecord(state.seed);
    const last = state.lastCommand;
    if (last !== undefined) {
      parseCommandId(last.commandId);
      if (!isFingerprint(last.fingerprint)) throw new CaseStateError('INVALID_FINGERPRINT');
    }
    return {
      ...caseStateKey(id),
      caseId: id,
      revision: state.file.revision,
      file: JSON.stringify(state.file),
      seed: { ...seed },
      ...(last === undefined ? {} : { lastCommandId: last.commandId, lastFingerprint: last.fingerprint }),
      synthetic: true,
      expiresAt: at + ttlSeconds,
    };
  }

  const cases: CaseStateStore = {
    async create(state) {
      const put = await write({ Item: stateItem(state, nowSeconds()), ...ONLY_IF_ABSENT });
      if (put !== 'written') throw new CaseStateError('CASE_EXISTS');
    },

    async get(caseId) {
      const key = readKey(() => caseStateKey(caseId));
      const item = key && (await read(key));
      if (!item) return undefined;
      if (item.caseId !== caseId || !Number.isSafeInteger(item.revision)) throw invalid();
      const file = parseStoredFile(item.file, caseId);
      if (file.revision !== item.revision) throw invalid();
      const seed = parseStoredSeed(item.seed);
      const hasLast = item.lastCommandId !== undefined || item.lastFingerprint !== undefined;
      if (!hasLast) return { file, seed };
      if (readKey(() => commandLogKey(caseId, item.lastCommandId as string)) === undefined || !isFingerprint(item.lastFingerprint)) throw invalid();
      return { file, seed, lastCommand: { commandId: item.lastCommandId as string, fingerprint: item.lastFingerprint } };
    },

    async save(state, expectedRevision) {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || state.file.revision !== expectedRevision + 1 || state.lastCommand === undefined) {
        throw new CaseStateError('INVALID_TRANSITION');
      }
      const at = nowSeconds();
      const put = await write({
        Item: stateItem(state, at),
        ConditionExpression: REVISION_CONDITION,
        ExpressionAttributeNames: { '#revision': 'revision', '#expiresAt': 'expiresAt' },
        ExpressionAttributeValues: { ':expected': expectedRevision, ':now': at },
      });
      return put === 'written' ? 'saved' : 'stale';
    },

    async getCommand(caseId, commandId) {
      const key = readKey(() => commandLogKey(caseId, commandId));
      const item = key && (await read(key));
      if (!item) return undefined;
      if (item.caseId !== caseId || item.commandId !== commandId || !isFingerprint(item.fingerprint)) throw invalid();
      return { fingerprint: item.fingerprint, response: parseStoredFile(item.response, caseId) } satisfies LoggedCommand;
    },

    async putCommand(caseId, commandId, entry) {
      const key = commandLogKey(caseId, commandId);
      checkFile(entry.response, caseId);
      if (!isFingerprint(entry.fingerprint)) throw new CaseStateError('INVALID_FINGERPRINT');
      // A failed condition means this command is already logged; the first entry stays.
      await write({
        Item: { ...key, caseId, commandId, fingerprint: entry.fingerprint, response: JSON.stringify(entry.response), synthetic: true, expiresAt: nowSeconds() + ttlSeconds },
        ...ONLY_IF_ABSENT,
      });
    },
  };

  const journal: RestoreJournal = {
    async get(caseId, commandId) {
      const key = readKey(() => restoreJournalKey(caseId, commandId));
      const item = key && (await read(key));
      if (!item) return undefined;
      if (item.caseId !== caseId || item.commandId !== commandId || typeof item.snapshotRef !== 'string') throw invalid();
      const base = { caseId, commandId, snapshotRef: item.snapshotRef };
      const entry = (item.phase === 'read' ? { ...base, phase: 'read' } : { ...base, phase: item.phase, writtenAt: item.writtenAt }) as RestoreJournalEntry;
      try {
        checkJournalEntry(entry);
      } catch {
        throw invalid();
      }
      return entry;
    },

    async put(entry) {
      const key = restoreJournalKey(entry.caseId, entry.commandId);
      checkJournalEntry(entry);
      await write({
        Item: {
          ...key,
          caseId: entry.caseId,
          commandId: entry.commandId,
          phase: entry.phase,
          snapshotRef: entry.snapshotRef,
          ...(entry.phase === 'read' ? {} : { writtenAt: entry.writtenAt }),
          synthetic: true,
          expiresAt: nowSeconds() + ttlSeconds,
        },
      });
    },
  };

  return { cases: Object.freeze(cases), journal: Object.freeze(journal) };
}
