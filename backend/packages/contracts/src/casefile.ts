/**
 * Browser-facing CaseFile contract, mirrored from the frontend's `lib/case.ts`
 * (`CaseFile`, `isCaseFile`). The backend validates its own output with this parser.
 * Unlike the frontend guard, unknown fields are rejected.
 */
import { STORE_IDS, type ParseResult, type StoreAllow } from './validate.js';

export type CaseStoreId = StoreAllow;
export const FINDINGS = ['unchecked', 'found', 'clear', 'returned', 'unreachable'] as const;
export type Finding = (typeof FINDINGS)[number];
export const CASE_EVENT_KINDS = ['opened', 'erasure', 'inspection', 'restore', 'return'] as const;
export type CaseEventKind = (typeof CASE_EVENT_KINDS)[number];

export interface StoreEvidence {
  id: CaseStoreId;
  finding: Finding;
  pendingCheck: boolean;
  checkedAt: string | null;
  sourceId: CaseStoreId | null;
  resource?: string;
}

export interface CaseEvent {
  seq: number;
  at: string;
  kind: CaseEventKind;
  title: string;
  detail: string;
  store: CaseStoreId | null;
}

export interface CaseFile {
  version: 1;
  id: string;
  revision: number;
  reference: string;
  subject: { name: string; id: string };
  startedAt: string;
  erasureRequested: boolean;
  stores: StoreEvidence[];
  events: CaseEvent[];
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const isNat = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isStoreId = (v: unknown): v is CaseStoreId => typeof v === 'string' && (STORE_IDS as readonly string[]).includes(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

function keys(o: Rec, required: readonly string[], optional: readonly string[], at: string, errs: string[]): void {
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k)) errs.push(`${at}.${k}: unknown field`);
  for (const k of required) if (!(k in o)) errs.push(`${at}.${k}: required`);
}

function storeErrors(s: unknown, at: string): string[] {
  if (!isRec(s)) return [`${at}: must be an object`];
  const errs: string[] = [];
  keys(s, ['id', 'finding', 'pendingCheck', 'checkedAt', 'sourceId'], ['resource'], at, errs);
  if ('id' in s && !isStoreId(s.id)) errs.push(`${at}.id: not on allowlist`);
  if ('finding' in s && !(typeof s.finding === 'string' && (FINDINGS as readonly string[]).includes(s.finding))) errs.push(`${at}.finding: invalid state`);
  if ('pendingCheck' in s && typeof s.pendingCheck !== 'boolean') errs.push(`${at}.pendingCheck: must be boolean`);
  if ('sourceId' in s && s.sourceId !== null && !isStoreId(s.sourceId)) errs.push(`${at}.sourceId: not on allowlist`);
  if ('resource' in s && !isStr(s.resource)) errs.push(`${at}.resource: must be string`);
  if ('checkedAt' in s) {
    const nullOk = s.finding === 'unchecked' || s.finding === 'unreachable';
    if (!(isTime(s.checkedAt) || (s.checkedAt === null && nullOk))) errs.push(`${at}.checkedAt: must be a timestamp (null only for unchecked or unreachable)`);
  }
  return errs;
}

function eventErrors(e: unknown, at: string): string[] {
  if (!isRec(e)) return [`${at}: must be an object`];
  const errs: string[] = [];
  keys(e, ['seq', 'at', 'kind', 'title', 'detail', 'store'], [], at, errs);
  if ('seq' in e && !isNat(e.seq)) errs.push(`${at}.seq: must be non-negative integer`);
  if ('at' in e && !isTime(e.at)) errs.push(`${at}.at: must be a timestamp`);
  if ('kind' in e && !(typeof e.kind === 'string' && (CASE_EVENT_KINDS as readonly string[]).includes(e.kind))) errs.push(`${at}.kind: unsupported event kind`);
  if ('title' in e && !isStr(e.title)) errs.push(`${at}.title: must be string`);
  if ('detail' in e && !isStr(e.detail)) errs.push(`${at}.detail: must be string`);
  if ('store' in e && e.store !== null && !isStoreId(e.store)) errs.push(`${at}.store: not on allowlist`);
  return errs;
}

/** Validates untrusted JSON as a CaseFile. */
export function parseCaseFile(v: unknown): ParseResult<CaseFile> {
  if (!isRec(v)) return { ok: false, errors: ['caseFile: must be an object'] };
  const errs: string[] = [];
  const at = 'caseFile';
  keys(v, ['version', 'id', 'revision', 'reference', 'subject', 'startedAt', 'erasureRequested', 'stores', 'events'], [], at, errs);
  if ('version' in v && v.version !== 1) errs.push(`${at}.version: unsupported`);
  if ('id' in v && !(isStr(v.id) && v.id.length > 0)) errs.push(`${at}.id: must be non-empty string`);
  if ('revision' in v && !isNat(v.revision)) errs.push(`${at}.revision: must be non-negative integer`);
  if ('reference' in v && !isStr(v.reference)) errs.push(`${at}.reference: must be string`);
  if ('startedAt' in v && !isTime(v.startedAt)) errs.push(`${at}.startedAt: must be a timestamp`);
  if ('erasureRequested' in v && typeof v.erasureRequested !== 'boolean') errs.push(`${at}.erasureRequested: must be boolean`);
  if ('subject' in v) {
    if (!isRec(v.subject)) errs.push(`${at}.subject: must be an object`);
    else {
      keys(v.subject, ['name', 'id'], [], `${at}.subject`, errs);
      if ('name' in v.subject && !isStr(v.subject.name)) errs.push(`${at}.subject.name: must be string`);
      if ('id' in v.subject && !isStr(v.subject.id)) errs.push(`${at}.subject.id: must be string`);
    }
  }
  if ('stores' in v) {
    if (!Array.isArray(v.stores) || v.stores.length !== STORE_IDS.length) errs.push(`${at}.stores: must contain exactly ${STORE_IDS.length} items`);
    else {
      v.stores.forEach((s, i) => errs.push(...storeErrors(s, `${at}.stores[${i}]`)));
      const ids = v.stores.map((s) => (isRec(s) ? s.id : undefined));
      if (!STORE_IDS.every((id) => ids.includes(id)) || new Set(ids).size !== ids.length) errs.push(`${at}.stores: must contain each store exactly once`);
    }
  }
  if ('events' in v) {
    if (!Array.isArray(v.events) || v.events.length === 0) errs.push(`${at}.events: must be a non-empty array`);
    else v.events.forEach((e, i) => errs.push(...eventErrors(e, `${at}.events[${i}]`)));
  }
  return errs.length ? { ok: false, errors: errs } : { ok: true, value: v as unknown as CaseFile };
}

export function isCaseFile(v: unknown): v is CaseFile {
  return parseCaseFile(v).ok;
}
