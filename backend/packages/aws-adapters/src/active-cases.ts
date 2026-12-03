/**
 * Global active-case cap on the DynamoDB `Cases` table (spec 06 task 7; AWS-7, ADR-0008). It runs with
 * the calling Lambda's own role and uses only GetItem and PutItem on that table.
 *
 * Design: one lease item, `pk` = `ACTIVE_CASES`, `sk` = `LEASES`, a fixed server-side key that no
 * request can name. Its `leases` map holds one entry per active case: the first 12 hex characters of the
 * SHA-256 of the case ID (`caseLogId`, so the item never holds a case ID, which is the access
 * credential) mapped to the lease expiry in epoch seconds. A lease lasts `ttlSeconds` plus
 * `ACTIVE_CASE_LEASE_MARGIN_SECONDS` after its last claim or refresh.
 *
 * - Every change is read, modify, write: a `GetItem` with `ConsistentRead: true`, then a `PutItem` of
 *   the whole item with `version` one higher, under `attribute_not_exists(#pk)` (first write) or
 *   `#version = :version` (every later write). Two writers that read the same version cannot both
 *   succeed, so two concurrent claims for the last slot give one `claimed` and one `full`. A writer that
 *   loses starts over from the read, up to `MAX_LEASE_WRITE_ATTEMPTS` times, then throws
 *   `ACTIVE_CASES_CONTENDED` without counting the case.
 * - Expired leases are dropped from the read before counting, and from the item on its next write.
 *   An expired case therefore stops counting as soon as its lease ends, also if TTL deletion lags, and
 *   no failure can hold a slot for longer than one lease.
 * - The item's own `expiresAt` is its latest lease, so an idle item is removed by the table TTL. A
 *   TTL deletion between the read and the write fails the version condition and the writer starts over.
 * - A stored item that does not parse is `ACTIVE_CASES_INVALID`; it never reads as free capacity.
 *
 * Hash collisions: two case IDs with the same 48-bit prefix would share one lease and count once. At the
 * highest cap (2000 leases) the chance is about 7 in a billion.
 *
 * Errors carry a short code only.
 */
import {
  ACTIVE_CASE_LEASE_MARGIN_SECONDS,
  DEFAULT_CASE_TTL_SECONDS,
  DEFAULT_MAX_ACTIVE_CASES,
  parseMaxActiveCases,
  type ActiveCaseCap,
} from '@afterimage/contracts';
import { parseTableName, type CaseStateConfig } from './config.js';
import { AdapterConfigError, CaseStateError, safeErrorCode } from './errors.js';
import { parseCaseId, type TableKey } from './keys.js';
import { caseLogId } from './log.js';
import type { CaseTablePort, CaseTablePutInput } from './ports.js';

export const ACTIVE_CASES_KEY: Readonly<TableKey> = Object.freeze({ pk: 'ACTIVE_CASES', sk: 'LEASES' });
export const LEASE_VERSION_CONDITION = '#version = :version';
export const MAX_LEASE_WRITE_ATTEMPTS = 5;

const LEASE_KEY = /^[0-9a-f]{12}$/;
const ONLY_IF_ABSENT = { ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } } as const;

export interface ActiveCaseCapOptions {
  /** 1 to `MAX_ACTIVE_CASES_LIMIT`. Default `DEFAULT_MAX_ACTIVE_CASES`. */
  maxActive?: number;
  /** Case item lifetime in seconds after each write, 60 to 86400. The lease adds the margin. */
  ttlSeconds?: number;
  now?: () => Date;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const invalid = () => new CaseStateError('ACTIVE_CASES_INVALID');

async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof CaseStateError) throw err;
    throw new CaseStateError(safeErrorCode(err, 'ACTIVE_CASES_FAILED'));
  }
}

/** What a change does to the live leases it is given: write them back, refuse (`full`), or nothing. */
type Change = (leases: Record<string, number>) => 'write' | 'full' | 'none';

export function createActiveCaseCap(port: CaseTablePort, config: CaseStateConfig, options: ActiveCaseCapOptions = {}): ActiveCaseCap {
  const TableName = parseTableName('CASES_TABLE', config.casesTable);
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_CASE_TTL_SECONDS;
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 86_400) throw new AdapterConfigError('INVALID_TTL');
  let maxActive: number;
  try {
    maxActive = parseMaxActiveCases(options.maxActive ?? DEFAULT_MAX_ACTIVE_CASES);
  } catch {
    throw new AdapterConfigError('INVALID_MAX_ACTIVE_CASES');
  }
  const leaseSeconds = ttlSeconds + ACTIVE_CASE_LEASE_MARGIN_SECONDS;
  const now = options.now ?? (() => new Date());
  const nowSeconds = () => Math.floor(now().getTime() / 1000);

  /** The stored version (undefined if there is no item) and the leases that are still live. */
  async function load(): Promise<{ version: number | undefined; leases: Record<string, number> }> {
    const out = await guarded(() => port.getItem({ TableName, Key: { ...ACTIVE_CASES_KEY }, ConsistentRead: true }));
    const item = out?.Item;
    if (item === undefined) return { version: undefined, leases: {} };
    if (!isObject(item) || item.pk !== ACTIVE_CASES_KEY.pk || item.sk !== ACTIVE_CASES_KEY.sk) throw invalid();
    if (!Number.isSafeInteger(item.version) || (item.version as number) < 1 || !isObject(item.leases)) throw invalid();
    const at = nowSeconds();
    const leases: Record<string, number> = {};
    for (const [key, expiresAt] of Object.entries(item.leases)) {
      if (!LEASE_KEY.test(key) || !Number.isSafeInteger(expiresAt)) throw invalid();
      if ((expiresAt as number) > at) leases[key] = expiresAt as number;
    }
    return { version: item.version as number, leases };
  }

  async function store(version: number | undefined, leases: Record<string, number>): Promise<boolean> {
    const expiries = Object.values(leases);
    const input: CaseTablePutInput = {
      TableName,
      Item: {
        ...ACTIVE_CASES_KEY,
        leases,
        version: (version ?? 0) + 1,
        synthetic: true,
        expiresAt: expiries.length > 0 ? Math.max(...expiries) : nowSeconds() + leaseSeconds,
      },
      ...(version === undefined
        ? ONLY_IF_ABSENT
        : { ConditionExpression: LEASE_VERSION_CONDITION, ExpressionAttributeNames: { '#version': 'version' }, ExpressionAttributeValues: { ':version': version } }),
    };
    return (await guarded(() => port.putItem(input))) === 'written';
  }

  async function update(change: Change): Promise<'done' | 'full'> {
    for (let attempt = 0; attempt < MAX_LEASE_WRITE_ATTEMPTS; attempt++) {
      const { version, leases } = await load();
      const outcome = change(leases);
      if (outcome === 'full') return 'full';
      if (outcome === 'none' || (await store(version, leases))) return 'done';
    }
    throw new CaseStateError('ACTIVE_CASES_CONTENDED');
  }

  const leaseKey = (caseId: string) => caseLogId(parseCaseId(caseId));

  return Object.freeze({
    async claim(caseId: string) {
      const key = leaseKey(caseId);
      const result = await update((leases) => {
        if (leases[key] === undefined && Object.keys(leases).length >= maxActive) return 'full';
        leases[key] = nowSeconds() + leaseSeconds;
        return 'write';
      });
      return result === 'full' ? 'full' : 'claimed';
    },

    async refresh(caseId: string) {
      const key = leaseKey(caseId);
      await update((leases) => {
        leases[key] = nowSeconds() + leaseSeconds;
        return 'write';
      });
    },

    async release(caseId: string) {
      const key = leaseKey(caseId);
      await update((leases) => {
        if (leases[key] === undefined) return 'none';
        delete leases[key];
        return 'write';
      });
    },
  } satisfies ActiveCaseCap);
}
