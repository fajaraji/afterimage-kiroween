/**
 * Import read predicate enumeration over the in-memory fake (restore-verification-integrity-fix task 9.7,
 * design Property 1; requirements 2.1 to 2.4). The same 2 x 2 x 2 x 2 x 7 table as the
 * `recognizeImportedItem` enumeration in `packages/aws-adapters/src/records.test.ts`, so the fake and the
 * AWS reader stay in step: PRESENT if and only if every field matches, ABSENT if and only if there is no
 * item, FOREIGN otherwise.
 *
 * The fake does not hold item fields. It models an item this import did not write as a primary record
 * with no import reference (`putOutOfBand(id, 'primary')`), and an item that names an import as a record
 * with `{ commandId, versionId }`. Each case is projected onto that model: another identity, a missing
 * or non-object `restoredFrom` and another snapshot ID become "no reference"; a wrong version or command
 * keeps the wrong value. The fake's error codes are its own, so only the state is compared.
 */
import { describe, expect, it } from 'vitest';
import { IN_MEMORY_SEED, InMemoryCaseStores } from './case-stores.js';

const CASE = 'AAAAAAAAAAAAAAAAAAAAAA';
const COMMAND = 'restore-1';
const REFS = ['missing', 'non-object', 'ok', 'snapshotId', 'versionId', 'commandId', 'all'] as const;
type Ref = (typeof REFS)[number];

const cases: Array<[boolean, boolean, boolean, boolean, Ref]> = [];
for (const present of [false, true])
  for (const caseOk of [true, false])
    for (const subjectOk of [true, false])
      for (const tagOk of [true, false])
        for (const ref of REFS) cases.push([present, caseOk, subjectOk, tagOk, ref]);

function projected(identityOk: boolean, ref: Ref): { commandId: string; versionId: string } | undefined {
  if (!identityOk || ref === 'missing' || ref === 'non-object' || ref === 'snapshotId') return undefined;
  const version = IN_MEMORY_SEED.snapshotVersionId;
  if (ref === 'ok') return { commandId: COMMAND, versionId: version };
  if (ref === 'versionId') return { commandId: COMMAND, versionId: 'v-other' };
  if (ref === 'commandId') return { commandId: 'restore-other', versionId: version };
  return { commandId: 'restore-other', versionId: 'v-other' };
}

describe('in-memory readImport enumeration (2.1 to 2.4)', () => {
  it('covers 112 cases', () => expect(cases).toHaveLength(112));

  it.each(cases)('present=%s caseId ok=%s subjectId ok=%s recordTag ok=%s restoredFrom=%s', async (present, caseOk, subjectOk, tagOk, ref) => {
    const mem = new InMemoryCaseStores();
    const seed = await mem.writer.seed(CASE);
    await mem.writer.remove(CASE, 'primary', seed);
    const identityOk = caseOk && subjectOk && tagOk;
    if (present) mem.putOutOfBand(CASE, 'primary', projected(identityOk, ref));
    const got = await mem.reader.readImport(CASE, seed, COMMAND);
    const expected = !present ? 'ABSENT' : identityOk && ref === 'ok' ? 'PRESENT' : 'FOREIGN';
    expect(got.state).toBe(expected);
  });

  it('a real import reads PRESENT for its own command and FOREIGN for another; the seeded item is FOREIGN', async () => {
    const mem = new InMemoryCaseStores();
    const seed = await mem.writer.seed(CASE);
    expect(await mem.reader.readImport(CASE, seed, COMMAND)).toEqual({ state: 'FOREIGN', errorCode: 'IMPORT_REF_MISSING' });
    await mem.writer.remove(CASE, 'primary', seed);
    expect(await mem.reader.readImport(CASE, seed, COMMAND)).toEqual({ state: 'ABSENT' });
    expect(await mem.writer.importBackupToPrimary(CASE, seed, COMMAND)).toBe(true);
    expect(await mem.reader.readImport(CASE, seed, COMMAND)).toEqual({ state: 'PRESENT' });
    expect(await mem.reader.readImport(CASE, seed, 'restore-other')).toEqual({ state: 'FOREIGN', errorCode: 'IMPORT_REF_MISMATCH' });
    expect(await mem.reader.readImport(CASE, { ...seed, snapshotVersionId: 'v-other' }, COMMAND)).toEqual({ state: 'FOREIGN', errorCode: 'IMPORT_REF_MISMATCH' });
  });

  it('a down primary or an unseeded case is UNKNOWN, never ABSENT', async () => {
    const mem = new InMemoryCaseStores();
    expect(await mem.reader.readImport(CASE, IN_MEMORY_SEED, COMMAND)).toEqual({ state: 'UNKNOWN', errorCode: 'CASE_NOT_SEEDED' });
    const seed = await mem.writer.seed(CASE);
    mem.setUnreachable('primary', true);
    expect(await mem.reader.readImport(CASE, seed, COMMAND)).toEqual({ state: 'UNKNOWN', errorCode: 'STORE_UNREACHABLE' });
  });
});
