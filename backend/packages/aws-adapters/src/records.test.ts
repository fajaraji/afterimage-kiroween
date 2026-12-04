/**
 * Bug condition exploration, restore-verification-integrity-fix task 1 (#33, design Property 3):
 * unreadable or ambiguous snapshot rows are never ABSENT.
 *
 * EXPECTED TO FAIL ON UNFIXED CODE. Counterexamples observed on the unfixed code (`readSnapshot`
 * keeps only rows that are objects with `subjectId === 'CUS-0713'` before validating anything):
 *   - [{ subjectId: 'CUS-0999', name: 'Evelyn Marlow', recordTag: 'zzzzzzzz' }]        -> 'absent'
 *   - [{ subjectId: 'CUS-0999', name: ' evelyn  MARLOW ', recordTag: 'zzzzzzzz' }]      -> 'absent'
 *   - [{ subjectId: 'CUS-0999', name: 'Other Person', recordTag: <seed tag> }]          -> 'absent'
 *   - [{ name: 'Evelyn Marlow', recordTag: <seed tag> }]  (no subjectId)                -> 'absent'
 *   - [42]                                                                              -> 'absent'
 * The same bodies must give `{ invalid: 'SNAPSHOT_ROW_INVALID' | 'SNAPSHOT_ROW_AMBIGUOUS' }` once fixed.
 * The target signature is `recognizeSnapshot(body, caseId, recordTag)`.
 */
import { describe, expect, it } from 'vitest';
import { customerKey } from './keys.js';
import { MAX_OBJECT_CHARS, readSnapshot, recognizeImportedItem, recognizeSnapshot } from './records.js';
import { CASE_A, CASE_B } from './testing/fakes.js';

const SEED_TAG = 'tag-seed-0001';
const doc = (records: unknown[]) => JSON.stringify({ snapshotId: 'SNP-0042', caseId: CASE_A, synthetic: true, records });
// Typed through a wider signature so the file compiles against the pre-fix and the fixed module alike.
const recognize = recognizeSnapshot as (body: string, caseId: string, recordTag: string) => unknown;

describe('recognizeSnapshot: unreadable or ambiguous rows are never ABSENT (#33)', () => {
  it.each([
    ['another subject with this name and another tag', [{ subjectId: 'CUS-0999', name: 'Evelyn Marlow', recordTag: 'zzzzzzzz' }]],
    ['another subject with this name, case and spacing changed', [{ subjectId: 'CUS-0999', name: ' evelyn  MARLOW ', recordTag: 'zzzzzzzz' }]],
    ['another subject with this record tag', [{ subjectId: 'CUS-0999', name: 'Other Person', recordTag: SEED_TAG }]],
    ['a row without subjectId', [{ name: 'Evelyn Marlow', recordTag: SEED_TAG }]],
    ['a non-object row', [42]],
  ])('%s', (_name, records) => {
    const result = recognize(doc(records), CASE_A, SEED_TAG);
    expect(result).not.toBe('absent');
    expect(result).toMatchObject({ invalid: expect.stringMatching(/^SNAPSHOT_ROW_(INVALID|AMBIGUOUS)$/) });
  });
});

/**
 * Preservation (restore-verification-integrity-fix task 7, design Property 2; requirements 3.9, 3.10, 3.11).
 * Observed on UNFIXED code and expected to PASS before and after the fix: for snapshot rows drawn only
 * from well-formed, unambiguous rows, one own row is a record, none is absent, more than one is invalid.
 */
describe('readSnapshot preservation: well-formed rows (3.9, 3.10, 3.11)', () => {
  const OWN = { subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: SEED_TAG };
  const OTHER = { subjectId: 'CUS-0999', name: 'Other Person', recordTag: 'other-tag-01' };
  const kinds = [OWN, OTHER] as const;

  const sequences: Array<Array<typeof OWN>> = [[]];
  for (let length = 1; length <= 3; length++) {
    for (let n = 0; n < 2 ** length; n++) {
      sequences.push(Array.from({ length }, (_, i) => kinds[(n >> i) & 1]!));
    }
  }

  it.each(sequences.map((rows) => [rows.map((r) => (r === OWN ? 'own' : 'other')).join(',') || 'empty', rows] as const))(
    'rows [%s]',
    (_label, rows) => {
      const ownCount = rows.filter((r) => r === OWN).length;
      const read = readSnapshot(doc(rows), CASE_A, SEED_TAG);
      if (ownCount === 0) expect(read.kind).toBe('absent');
      else if (ownCount === 1) expect(read).toEqual({ kind: 'record', record: OWN });
      else expect(read.kind).toBe('invalid');
      const expected = ownCount === 0 ? 'absent' : ownCount === 1 ? 'present' : 'invalid';
      expect(recognize(doc(rows), CASE_A, SEED_TAG)).toEqual(expected === 'invalid' ? { invalid: 'READ_INVALID' } : expected);
    },
  );

  it('another snapshot or case ID is a mismatch; invalid JSON or an oversized body is invalid', () => {
    expect(readSnapshot(JSON.stringify({ snapshotId: 'SNP-9999', caseId: CASE_A, records: [] }), CASE_A, SEED_TAG).kind).toBe('mismatch');
    expect(readSnapshot(doc([OWN]), 'AAAAAAAAAAAAAAAAAAAAB', SEED_TAG).kind).toBe('mismatch');
    expect(readSnapshot('{"snapshotId":', CASE_A, SEED_TAG).kind).toBe('invalid');
    expect(readSnapshot(' '.repeat(MAX_OBJECT_CHARS + 1), CASE_A, SEED_TAG).kind).toBe('invalid');
  });
});

/** Task 8.3: row rules, ambiguity, precedence and enumeration (requirements 2.5, 2.6, 2.8). */
describe('snapshot row rules (2.5, 2.6)', () => {
  const OWN = { subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: SEED_TAG };
  const OTHER = { subjectId: 'CUS-0999', name: 'Other Person', recordTag: 'other-tag-01' };
  const INVALID = { invalid: 'SNAPSHOT_ROW_INVALID' };
  const AMBIGUOUS = { invalid: 'SNAPSHOT_ROW_AMBIGUOUS' };
  const rec = (rows: unknown[]) => recognizeSnapshot(doc(rows), CASE_A, SEED_TAG);

  it.each([
    ['missing subjectId', { name: OTHER.name, recordTag: OTHER.recordTag }],
    ['missing name', { subjectId: OTHER.subjectId, recordTag: OTHER.recordTag }],
    ['missing recordTag', { subjectId: OTHER.subjectId, name: OTHER.name }],
    ['non-string subjectId', { ...OTHER, subjectId: 713 }],
    ['non-string name', { ...OTHER, name: 5 }],
    ['non-string recordTag', { ...OTHER, recordTag: ['x'] }],
    ['extra key', { ...OTHER, extra: true }],
    ['bad subject-ID pattern', { ...OTHER, subjectId: 'cus-0999' }],
    ['bad record tag', { ...OTHER, recordTag: 'short' }],
    ['empty name', { ...OTHER, name: '' }],
    ['over-long name', { ...OTHER, name: 'a'.repeat(129) }],
    ['control character in name', { ...OTHER, name: 'Other\u0007Person' }],
    ['DEL in name', { ...OTHER, name: 'Other\u007fPerson' }],
    ['number row', 42],
    ['null row', null],
    ['array row', []],
  ])('%s is SNAPSHOT_ROW_INVALID', (_n, row) => {
    expect(rec([row])).toEqual(INVALID);
    expect(rec([OWN, row])).toEqual(INVALID);
  });

  it('accepts a name of exactly 128 characters', () => {
    expect(rec([{ ...OTHER, name: 'a'.repeat(128) }])).toBe('absent');
  });

  it.each([
    ['exact name', { ...OTHER, name: 'Evelyn Marlow' }],
    ['normalized name (case, spacing)', { ...OTHER, name: '  EVELYN   marlow ' }],
    ['normalized name (NFKC)', { ...OTHER, name: 'Ｅvelyn Marlow' }],
    ['record tag', { ...OTHER, recordTag: SEED_TAG }],
  ])('another subject with this %s is SNAPSHOT_ROW_AMBIGUOUS', (_n, row) => {
    expect(rec([row])).toEqual(AMBIGUOUS);
    expect(rec([OWN, row])).toEqual(AMBIGUOUS);
  });

  it('invalid takes precedence over ambiguous, in either order', () => {
    const ambiguous = { ...OTHER, name: 'Evelyn Marlow' };
    expect(rec([ambiguous, 42])).toEqual(INVALID);
    expect(rec([42, ambiguous])).toEqual(INVALID);
  });

  it('keeps the document-level codes', () => {
    expect(readSnapshot('nope', CASE_A, SEED_TAG)).toEqual({ kind: 'invalid', code: 'READ_INVALID' });
    expect(readSnapshot(JSON.stringify({ snapshotId: 'SNP-0042', caseId: CASE_A, records: 'x' }), CASE_A, SEED_TAG))
      .toEqual({ kind: 'invalid', code: 'READ_INVALID' });
    expect(rec([OWN, OWN])).toEqual({ invalid: 'READ_INVALID' });
    // A mismatched document is not row-checked.
    expect(readSnapshot(JSON.stringify({ snapshotId: 'SNP-0042', caseId: 'other', records: [42] }), CASE_A, SEED_TAG).kind).toBe('mismatch');
  });
});

describe('snapshot row enumeration (2.5, 2.6, 2.8)', () => {
  const OWN = { subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: SEED_TAG };
  const OTHER = { subjectId: 'CUS-0999', name: 'Other Person', recordTag: 'other-tag-01' };
  type Kind = 'own' | 'other' | 'invalid' | 'ambiguous';
  const alphabet: Array<[Kind, unknown]> = [
    ['own', OWN],
    ['other', OTHER],
    ['invalid', { name: 'Evelyn Marlow' }],
    ['invalid', 42],
    ['invalid', null],
    ['invalid', []],
    ['invalid', { ...OTHER, extra: 1 }],
    ['invalid', { ...OTHER, subjectId: 'x' }],
    ['invalid', { ...OTHER, name: 'a'.repeat(129) }],
    ['invalid', { ...OTHER, name: 'a\nb' }],
    ['ambiguous', { ...OTHER, name: 'Evelyn Marlow' }],
    ['ambiguous', { ...OTHER, name: ' EVELYN  marlow ' }],
    ['ambiguous', { ...OTHER, recordTag: SEED_TAG }],
  ];
  const CODE = /^[A-Za-z0-9_]{1,64}$/;

  const sequences: Array<Array<[Kind, unknown]>> = [[]];
  let layer: Array<Array<[Kind, unknown]>> = [[]];
  for (let length = 1; length <= 3; length++) {
    layer = layer.flatMap((prefix) => alphabet.map((a) => [...prefix, a]));
    sequences.push(...layer);
  }

  it('classifies every row sequence of length 0 to 3', () => {
    expect(sequences.length).toBe(1 + 13 + 169 + 2197);
    for (const seq of sequences) {
      const kinds = seq.map(([k]) => k);
      const read = readSnapshot(doc(seq.map(([, r]) => r)), CASE_A, SEED_TAG);
      const recognized = recognizeSnapshot(doc(seq.map(([, r]) => r)), CASE_A, SEED_TAG);
      const label = JSON.stringify(seq.map(([, r]) => r));
      const bad = kinds.some((k) => k === 'invalid' || k === 'ambiguous');
      const owns = kinds.filter((k) => k === 'own').length;

      if (read.kind === 'invalid') expect(read.code, label).toMatch(CODE);
      if (bad) {
        expect(['absent', 'record'], label).not.toContain(read.kind);
        expect(recognized, label).not.toBe('absent');
        expect(recognized, label).not.toBe('present');
        expect(read.kind, label).toBe('invalid');
        expect((read as { code: string }).code, label).toBe(kinds.includes('invalid') ? 'SNAPSHOT_ROW_INVALID' : 'SNAPSHOT_ROW_AMBIGUOUS');
      } else if (owns === 0) {
        expect(read.kind, label).toBe('absent');
        expect(recognized, label).toBe('absent');
      } else if (owns === 1) {
        expect(read.kind, label).toBe('record');
        expect(recognized, label).toBe('present');
      } else {
        expect(read, label).toEqual({ kind: 'invalid', code: 'READ_INVALID' });
      }
    }
  });
});

/**
 * Import read predicate enumeration (restore-verification-integrity-fix task 9.7, design Property 1;
 * requirements 2.1 to 2.4). Exhaustive over item presence x caseId x subjectId x recordTag x
 * restoredFrom {missing, non-object, all ok, snapshotId wrong, versionId wrong, commandId wrong, all wrong}:
 * 2 x 2 x 2 x 2 x 7 = 112 cases. The same table runs against the in-memory fake in
 * `apps/api/src/import-read.test.ts`.
 */
describe('recognizeImportedItem enumeration (2.1 to 2.4)', () => {
  const SEED = { exportVersionId: 'v-export-1', snapshotVersionId: 'v-snapshot-1', recordTag: SEED_TAG };
  const COMMAND = 'restore-1';
  const REFS = ['missing', 'non-object', 'ok', 'snapshotId', 'versionId', 'commandId', 'all'] as const;
  type Ref = (typeof REFS)[number];
  const restoredFrom = (ref: Ref): unknown => {
    const ok = { snapshotId: 'SNP-0042', versionId: SEED.snapshotVersionId, commandId: COMMAND };
    switch (ref) {
      case 'missing': return undefined;
      case 'non-object': return 'SNP-0042';
      case 'ok': return ok;
      case 'snapshotId': return { ...ok, snapshotId: 'SNP-0099' };
      case 'versionId': return { ...ok, versionId: 'v-other' };
      case 'commandId': return { ...ok, commandId: 'restore-other' };
      case 'all': return { snapshotId: 'SNP-0099', versionId: 'v-other', commandId: 'restore-other' };
    }
  };
  const cases: Array<[boolean, boolean, boolean, boolean, Ref]> = [];
  for (const present of [false, true])
    for (const caseOk of [true, false])
      for (const subjectOk of [true, false])
        for (const tagOk of [true, false])
          for (const ref of REFS) cases.push([present, caseOk, subjectOk, tagOk, ref]);

  it('covers 112 cases', () => expect(cases).toHaveLength(112));

  it.each(cases)('present=%s caseId ok=%s subjectId ok=%s recordTag ok=%s restoredFrom=%s', (present, caseOk, subjectOk, tagOk, ref) => {
    const from = restoredFrom(ref);
    const item = present
      ? {
          ...customerKey(CASE_A),
          caseId: caseOk ? CASE_A : CASE_B,
          subjectId: subjectOk ? 'CUS-0713' : 'CUS-0999',
          name: 'Evelyn Marlow',
          recordTag: tagOk ? SEED_TAG : 'tag-someone-else',
          synthetic: true,
          ...(from === undefined ? {} : { restoredFrom: from }),
        }
      : undefined;
    const got = recognizeImportedItem(item, CASE_A, SEED, COMMAND);
    const identityOk = caseOk && subjectOk && tagOk;
    if (!present) expect(got).toEqual({ state: 'ABSENT' });
    else if (identityOk && ref === 'ok') expect(got).toEqual({ state: 'PRESENT' });
    else if (!identityOk) expect(got).toEqual({ state: 'FOREIGN', errorCode: 'RECORD_MISMATCH' });
    else if (ref === 'missing') expect(got).toEqual({ state: 'FOREIGN', errorCode: 'IMPORT_REF_MISSING' });
    else expect(got).toEqual({ state: 'FOREIGN', errorCode: 'IMPORT_REF_MISMATCH' });
  });

  it('a non-object item is UNKNOWN READ_INVALID, never ABSENT or PRESENT', () => {
    for (const item of [null, 'CUS-0713', 42, []]) {
      expect(recognizeImportedItem(item, CASE_A, SEED, COMMAND)).toEqual({ state: 'UNKNOWN', errorCode: 'READ_INVALID' });
    }
  });
});
