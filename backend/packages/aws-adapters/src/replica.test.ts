/**
 * Analytics replica from the Customers stream (spec 06 task 6; AWS-5, AWS-7). Runs against the
 * in-memory `FakeReplicaTable`, which evaluates the replica's one condition expression the way
 * DynamoDB does. Nothing here is evidence about DynamoDB Streams or Lambda on AWS.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { customerKey } from './keys.js';
import type { AttributeMap } from './ports.js';
import { createReplica, sequenceSortKey, type ReplicaLogLine, type ReplicaOptions } from './replica.js';
import { CASE_A, CASE_B, sdkError } from './testing/fakes.js';
import { ANALYTICS_TABLE, FakeReplicaTable } from './testing/replica-table.js';

const NOW = new Date(Date.UTC(2026, 9, 31, 12));
const NOW_S = NOW.getTime() / 1000;
const TAG = 'tag-0000000001';
const CONDITION = 'attribute_not_exists(#seq) OR #seq < :seq';

const keyOf = (caseId: string): AttributeMap => {
  const k = customerKey(caseId);
  return { pk: { S: k.pk }, sk: { S: k.sk } };
};

/** The primary item as the Customers stream carries it (the seed shape from `records.ts`). */
const image = (caseId = CASE_A, extra: AttributeMap = {}): AttributeMap => ({
  ...keyOf(caseId),
  caseId: { S: caseId },
  subjectId: { S: 'CUS-0713' },
  name: { S: 'Evelyn Marlow' },
  recordTag: { S: TAG },
  synthetic: { BOOL: true },
  // The primary's own expiry, set at seed 10 minutes ago. The replica sets its own.
  expiresAt: { N: String(NOW_S - 600 + 3600) },
  ...extra,
});
const restored = (commandId = 'cmd-restore-1') =>
  image(CASE_A, { restoredFrom: { M: { snapshotId: { S: 'SNP-0042' }, versionId: { S: 'v-snapshot-1' }, commandId: { S: commandId } } } });

type EventName = 'INSERT' | 'MODIFY' | 'REMOVE';
function streamRecord(eventName: EventName, sequenceNumber: unknown, newImage?: AttributeMap, caseId = CASE_A): Record<string, any> {
  const dynamodb: Record<string, unknown> = {
    ApproximateCreationDateTime: NOW_S,
    Keys: keyOf(caseId),
    SequenceNumber: sequenceNumber,
    SizeBytes: 180,
    StreamViewType: 'NEW_AND_OLD_IMAGES',
  };
  if (newImage) dynamodb.NewImage = newImage;
  if (eventName !== 'INSERT') dynamodb.OldImage = image(caseId);
  return {
    eventID: `e-${String(sequenceNumber)}`,
    eventName,
    eventVersion: '1.1',
    eventSource: 'aws:dynamodb',
    awsRegion: 'us-east-1',
    dynamodb,
    eventSourceARN: 'arn:aws:dynamodb:us-east-1:123456789012:table/AfterimageDev-Customers-TEST/stream/2026-10-31T00:00:00.000',
  };
}
const insert = (seq: string, img = image()) => streamRecord('INSERT', seq, img);
const modify = (seq: string, img: AttributeMap) => streamRecord('MODIFY', seq, img);
const remove = (seq: string, caseId = CASE_A) => streamRecord('REMOVE', seq, undefined, caseId);
const batch = (...records: unknown[]) => ({ Records: records });

function setup(options: ReplicaOptions = {}) {
  const table = new FakeReplicaTable();
  const logs: ReplicaLogLine[] = [];
  const replica = createReplica(table.port(), { analyticsTable: ANALYTICS_TABLE }, { now: () => NOW, log: (l) => logs.push(l), ...options });
  const stored = (caseId = CASE_A) => {
    const k = customerKey(caseId);
    return table.item(k.pk, k.sk);
  };
  const codes = () => logs.map((l) => l.code);
  return { table, logs, replica, stored, codes };
}

const OK = { batchItemFailures: [] };
// DynamoDB stream sequence numbers are decimal strings of 21 to 40 digits.
const S1 = '300000000000000000001';
const S2 = '300000000000000000002';
const S3 = '300000000000000000003';
const padded = (s: string) => s.padStart(40, '0');
const replicaCopy = (img: AttributeMap, seq: string, ttl = 3600) => ({ ...img, replicaSeq: { S: padded(seq) }, expiresAt: { N: String(NOW_S + ttl) } });
const tombstone = (seq: string, caseId = CASE_A, ttl = 3600) => ({
  ...keyOf(caseId),
  replicaSeq: { S: padded(seq) },
  replicaRemoved: { BOOL: true },
  expiresAt: { N: String(NOW_S + ttl) },
});
const renamed = image(CASE_A, { name: { S: 'Evelyn M. Marlow' } });

describe('applying primary changes in order (AWS-5)', () => {
  it('copies an INSERT, replaces the copy on MODIFY and leaves a tombstone on REMOVE', async () => {
    const { replica, stored, table } = setup();
    expect(await replica.apply(batch(insert(S1)))).toEqual(OK);
    expect(stored()).toEqual(replicaCopy(image(), S1));
    expect(await replica.apply(batch(modify(S2, renamed)))).toEqual(OK);
    expect(stored()).toEqual(replicaCopy(renamed, S2));
    expect(await replica.apply(batch(remove(S3)))).toEqual(OK);
    expect(stored()).toEqual(tombstone(S3));

    expect(table.calls).toHaveLength(3);
    for (const [i, seq] of [S1, S2, S3].entries()) {
      expect(table.calls[i]).toMatchObject({
        TableName: ANALYTICS_TABLE,
        ConditionExpression: CONDITION,
        ExpressionAttributeNames: { '#seq': 'replicaSeq' },
        ExpressionAttributeValues: { ':seq': { S: padded(seq) } },
      });
    }
  });

  it('applies INSERT, MODIFY and REMOVE delivered in one batch, in order', async () => {
    const { replica, stored, codes } = setup();
    expect(await replica.apply(batch(insert(S1), modify(S2, renamed), remove(S3)))).toEqual(OK);
    expect(stored()).toEqual(tombstone(S3));
    expect(codes()).toEqual(['REPLICA_APPLIED', 'REPLICA_APPLIED', 'REPLICA_APPLIED']);
  });

  it('sets its own expiresAt after each write, on copies and tombstones, whatever the primary image holds (AWS-7)', async () => {
    const { replica, stored } = setup({ ttlSeconds: 120 });
    await replica.apply(batch(insert(S1)));
    expect(stored()!.expiresAt).toEqual({ N: String(NOW_S + 120) });
    await replica.apply(batch(remove(S2)));
    expect(stored()).toEqual(tombstone(S2, CASE_A, 120));
  });

  it('keeps two cases apart', async () => {
    const { replica, stored, table } = setup();
    await replica.apply(batch(insert(S1), streamRecord('INSERT', S2, image(CASE_B), CASE_B), remove(S3)));
    expect(stored(CASE_A)).toEqual(tombstone(S3));
    expect(stored(CASE_B)).toEqual(replicaCopy(image(CASE_B), S2));
    expect(table.items.size).toBe(2);
  });

  it('takes the table name from its config only, never from the event', async () => {
    const { replica, table } = setup();
    const foreign = insert(S1);
    foreign.eventSourceARN = 'arn:aws:dynamodb:us-east-1:123456789012:table/SomeOtherTable/stream/x';
    await replica.apply(batch(foreign, remove(S2)));
    expect(table.calls.map((c) => c.TableName)).toEqual([ANALYTICS_TABLE, ANALYTICS_TABLE]);
  });
});

describe('redelivery and out-of-order delivery (AWS-5)', () => {
  it('a redelivered batch changes nothing and still succeeds', async () => {
    const { replica, table, codes } = setup();
    const delivery = batch(insert(S1), modify(S2, renamed));
    expect(await replica.apply(delivery)).toEqual(OK);
    const before = table.snapshot();
    expect(await replica.apply(delivery)).toEqual(OK);
    expect(table.snapshot()).toEqual(before);
    expect(codes()).toEqual(['REPLICA_APPLIED', 'REPLICA_APPLIED', 'REPLICA_STALE', 'REPLICA_STALE']);
  });

  it('a redelivered REMOVE keeps the tombstone', async () => {
    const { replica, stored } = setup();
    const delivery = batch(insert(S1), remove(S2));
    await replica.apply(delivery);
    await replica.apply(delivery);
    expect(stored()).toEqual(tombstone(S2));
  });

  it('an older record after a newer one does not overwrite the copy', async () => {
    const { replica, stored } = setup();
    await replica.apply(batch(modify(S2, renamed)));
    expect(await replica.apply(batch(insert(S1)))).toEqual(OK);
    expect(stored()).toEqual(replicaCopy(renamed, S2));
  });

  it('an older INSERT or MODIFY after a REMOVE does not bring the copy back', async () => {
    const { replica, stored } = setup();
    await replica.apply(batch(insert(S1), modify(S2, renamed), remove(S3)));
    expect(await replica.apply(batch(insert(S1), modify(S2, renamed)))).toEqual(OK);
    expect(stored()).toEqual(tombstone(S3));
  });

  it('treats a failed condition as a successful no-op, not a batch failure', async () => {
    const { replica, table, codes } = setup();
    table.fault = async () => 'condition-failed';
    expect(await replica.apply(batch(insert(S1), remove(S2)))).toEqual(OK);
    expect(codes()).toEqual(['REPLICA_STALE', 'REPLICA_STALE']);
  });
});

describe('restore after erase (AWS-5)', () => {
  it('a newer INSERT after a REMOVE (restore import) makes the record reappear in the replica', async () => {
    const { replica, stored } = setup();
    await replica.apply(batch(insert(S1), remove(S2)));
    expect(stored()).toEqual(tombstone(S2));
    expect(await replica.apply(batch(insert(S3, restored())))).toEqual(OK);
    expect(stored()).toEqual(replicaCopy(restored(), S3));
    expect(stored()).not.toHaveProperty('replicaRemoved');
  });

  it('a redelivered erase does not remove the restored copy again', async () => {
    const { replica, stored } = setup();
    await replica.apply(batch(insert(S1), remove(S2), insert(S3, restored())));
    expect(await replica.apply(batch(remove(S2)))).toEqual(OK);
    expect(stored()).toEqual(replicaCopy(restored(), S3));
  });
});

describe('sequence numbers compared as big integers, not as JS numbers or plain strings', () => {
  it('orders sequence numbers past Number.MAX_SAFE_INTEGER that a JS number cannot tell apart', async () => {
    const A = '400000000000000000000001';
    const B = '400000000000000000000002';
    expect(BigInt(A) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(Number(A)).toBe(Number(B));
    const { replica, stored, codes } = setup();
    await replica.apply(batch(modify(B, renamed)));
    await replica.apply(batch(modify(A, image())));
    expect(stored()).toEqual(replicaCopy(renamed, B));
    expect(codes()).toEqual(['REPLICA_APPLIED', 'REPLICA_STALE']);
  });

  it('orders sequence numbers of different lengths numerically, where plain string order is wrong', async () => {
    const SHORT = '99999999999999999999';
    const LONG = '100000000000000000000';
    expect(SHORT > LONG).toBe(true);
    const older = setup();
    await older.replica.apply(batch(insert(LONG)));
    await older.replica.apply(batch(modify(SHORT, renamed)));
    expect(older.stored()).toEqual(replicaCopy(image(), LONG));
    const newer = setup();
    await newer.replica.apply(batch(insert(SHORT), modify(LONG, renamed)));
    expect(newer.stored()).toEqual(replicaCopy(renamed, LONG));
  });

  it('accepts the 40-digit maximum and keeps it above every shorter number', async () => {
    const MAX = '9'.repeat(40);
    expect(sequenceSortKey(MAX)).toBe(MAX);
    const { replica, stored } = setup();
    await replica.apply(batch(insert(MAX)));
    await replica.apply(batch(remove(`1${'0'.repeat(39)}`), remove('9'.repeat(39))));
    expect(stored()).toEqual(replicaCopy(image(), MAX));
  });

  it('gives sort keys whose string order equals BigInt order (3,000 random pairs of 1 to 40 digits)', () => {
    const digits = () => {
      const n = randomInt(1, 41);
      return randomBytes(n).reduce((s, b) => s + String(b % 10), '');
    };
    const order = <T extends string | bigint>(x: T, y: T) => (x < y ? -1 : x > y ? 1 : 0);
    for (let i = 0; i < 3000; i++) {
      const a = digits();
      const b = i % 10 === 0 ? a : digits();
      const ka = sequenceSortKey(a);
      const kb = sequenceSortKey(b);
      expect(ka).toMatch(/^[0-9]{40}$/);
      // DynamoDB compares two S values by their UTF-8 bytes, which for ASCII digits is JavaScript's `<`.
      expect(order(ka, kb), `${a} vs ${b}`).toBe(order(BigInt(a), BigInt(b)));
    }
  });

  it('normalizes leading zeros and rejects anything but 1 to 40 decimal digits', () => {
    expect(sequenceSortKey('007')).toBe(sequenceSortKey('7'));
    for (const bad of ['', '-1', '1.5', '1e21', '0x1F', ' 1', '1 ', '１２', '1'.repeat(41), 'abc']) {
      expect(() => sequenceSortKey(bad), JSON.stringify(bad)).toThrow('INVALID_SEQUENCE_NUMBER');
    }
  });
});

describe('malformed and foreign records', () => {
  const withDynamodb = (patch: Record<string, unknown>, base = insert(S1)) => ({ ...base, dynamodb: { ...base.dynamodb, ...patch } });
  const withImage = (img: AttributeMap) => withDynamodb({ NewImage: img });
  const cases: [string, unknown, 'REPLICA_RECORD_INVALID' | 'REPLICA_KEY_REJECTED'][] = [
    ['a null record', null, 'REPLICA_RECORD_INVALID'],
    ['a string record', 'INSERT', 'REPLICA_RECORD_INVALID'],
    ['another event source', { ...insert(S1), eventSource: 'aws:sqs' }, 'REPLICA_RECORD_INVALID'],
    ['an unknown event name', { ...insert(S1), eventName: 'UPSERT' }, 'REPLICA_RECORD_INVALID'],
    ['no dynamodb section', { ...insert(S1), dynamodb: undefined }, 'REPLICA_RECORD_INVALID'],
    ['a sequence number with a letter', withDynamodb({ SequenceNumber: '30000000000000000000a' }), 'REPLICA_RECORD_INVALID'],
    ['a 41-digit sequence number', withDynamodb({ SequenceNumber: '1'.repeat(41) }), 'REPLICA_RECORD_INVALID'],
    ['a numeric sequence number', withDynamodb({ SequenceNumber: 3e20 }), 'REPLICA_RECORD_INVALID'],
    ['a key outside the case layout', withDynamodb({ Keys: { pk: { S: `RUN#${CASE_A}` }, sk: { S: 'SUBJECT#CUS-0713' } } }), 'REPLICA_KEY_REJECTED'],
    ['a malformed case ID', withDynamodb({ Keys: { pk: { S: 'CASE#short' }, sk: { S: 'SUBJECT#CUS-0713' } } }), 'REPLICA_KEY_REJECTED'],
    ['a case ID that leaves its partition', withDynamodb({ Keys: { pk: { S: `CASE#${CASE_A}#x` }, sk: { S: 'SUBJECT#CUS-0713' } } }), 'REPLICA_KEY_REJECTED'],
    ['another subject', withDynamodb({ Keys: { pk: { S: `CASE#${CASE_A}` }, sk: { S: 'SUBJECT#CUS-9999' } } }), 'REPLICA_KEY_REJECTED'],
    ['a case-state key', withDynamodb({ Keys: { pk: { S: `CASE#${CASE_A}` }, sk: { S: 'STATE' } } }), 'REPLICA_KEY_REJECTED'],
    ['a key with an extra attribute', withDynamodb({ Keys: { ...keyOf(CASE_A), other: { S: 'x' } } }), 'REPLICA_KEY_REJECTED'],
    ['a numeric partition key', withDynamodb({ Keys: { pk: { N: '1' }, sk: { S: 'SUBJECT#CUS-0713' } } }), 'REPLICA_KEY_REJECTED'],
    ['an INSERT without NewImage', withDynamodb({ NewImage: undefined }), 'REPLICA_RECORD_INVALID'],
    ['a MODIFY without NewImage', streamRecord('MODIFY', S1), 'REPLICA_RECORD_INVALID'],
    ['an image of another case', withImage(image(CASE_B)), 'REPLICA_RECORD_INVALID'],
    ['an image that carries replicaSeq', withImage(image(CASE_A, { replicaSeq: { S: padded(S3) } })), 'REPLICA_RECORD_INVALID'],
    ['an image that carries replicaRemoved', withImage(image(CASE_A, { replicaRemoved: { BOOL: true } })), 'REPLICA_RECORD_INVALID'],
    ['a binary attribute', withImage(image(CASE_A, { blob: { B: 'AAAA' } } as unknown as AttributeMap)), 'REPLICA_RECORD_INVALID'],
    ['an attribute with two types', withImage(image(CASE_A, { name: { S: 'x', N: '1' } } as unknown as AttributeMap)), 'REPLICA_RECORD_INVALID'],
    ['a number that is not a number', withImage(image(CASE_A, { expiresAt: { N: 'soon' } })), 'REPLICA_RECORD_INVALID'],
    ['a NULL that is false', withImage(image(CASE_A, { gone: { NULL: false } } as unknown as AttributeMap)), 'REPLICA_RECORD_INVALID'],
    ['nesting deeper than 4 maps', withImage(image(CASE_A, { a: { M: { b: { M: { c: { M: { d: { M: { e: { M: {} } } } } } } } } } })), 'REPLICA_RECORD_INVALID'],
    ['an image over 16 KiB', withImage(image(CASE_A, { name: { S: 'x'.repeat(17 * 1024) } })), 'REPLICA_RECORD_INVALID'],
  ];

  it.each(cases)('skips %s with a short code, writes nothing and does not fail the batch', async (_name, record, code) => {
    const { replica, table, logs } = setup();
    expect(await replica.apply(batch(record))).toEqual(OK);
    expect(table.calls).toHaveLength(0);
    expect(logs.map((l) => l.code)).toEqual([code]);
  });

  it('applies the valid records around a malformed one', async () => {
    const { replica, stored, codes } = setup();
    expect(await replica.apply(batch(insert(S1), withImage(image(CASE_B)), remove(S2)))).toEqual(OK);
    expect(stored()).toEqual(tombstone(S2));
    expect(codes()).toEqual(['REPLICA_APPLIED', 'REPLICA_RECORD_INVALID', 'REPLICA_APPLIED']);
  });

  it.each([[undefined], [null], [{}], [{ Records: 'x' }], [{ Records: [{}].concat(new Array(10_000).fill({})) }]])(
    'fails the invocation for an event that is not a list of records (%#), instead of reporting success',
    async (event) => {
      const { replica, table } = setup();
      await expect(replica.apply(event)).rejects.toThrow('REPLICA_EVENT_INVALID');
      expect(table.calls).toHaveLength(0);
    },
  );
});

describe('write failures', () => {
  it('stops at the first failed write and reports that record, so Lambda retries from there in order', async () => {
    const { replica, table, stored, logs } = setup();
    // The table itself fails the second put only; the first is applied for real.
    const real = table.port();
    let attempts = 0;
    const failing = createReplica(
      {
        putItem: async (input) => {
          if (++attempts === 2) throw sdkError('ProvisionedThroughputExceededException', 400);
          return real.putItem(input);
        },
      },
      { analyticsTable: ANALYTICS_TABLE },
      { now: () => NOW, log: (l) => logs.push(l) },
    );
    expect(await failing.apply(batch(insert(S1), modify(S2, renamed), remove(S3)))).toEqual({ batchItemFailures: [{ itemIdentifier: S2 }] });
    expect(attempts).toBe(2);
    expect(stored()).toEqual(replicaCopy(image(), S1));
    expect(logs.map((l) => [l.code, l.error])).toEqual([
      ['REPLICA_APPLIED', undefined],
      ['REPLICA_WRITE_FAILED', 'ProvisionedThroughputExceededException'],
    ]);

    // Lambda retries from the reported record: the rest applies in order.
    expect(await replica.apply(batch(modify(S2, renamed), remove(S3)))).toEqual(OK);
    expect(stored()).toEqual(tombstone(S3));
  });

  it('reports the sequence number exactly as the stream sent it, not the padded sort key', async () => {
    const { replica, table } = setup();
    table.fault = async () => {
      throw sdkError('InternalServerError', 500);
    };
    const result = await replica.apply(batch(insert(S1)));
    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: S1 }] });
    expect(result.batchItemFailures[0]!.itemIdentifier).not.toBe(padded(S1));
  });

  it('reduces an error to a short code and never logs its message', async () => {
    const { replica, table, logs } = setup();
    table.fault = async () => {
      throw sdkError('AccessDeniedException', 400);
    };
    await replica.apply(batch(insert(S1)));
    expect(logs).toEqual([{ code: 'REPLICA_WRITE_FAILED', event: 'INSERT', case: expect.any(String), error: 'AccessDeniedException' }]);
    expect(JSON.stringify(logs)).not.toMatch(/arn:|123456789012|denied/);
  });
});

describe('configuration and logs (AWS-7)', () => {
  it('refuses to build without a valid analytics table name or with a bad TTL', () => {
    const port = new FakeReplicaTable().port();
    expect(() => createReplica(port, { analyticsTable: '' })).toThrow('INVALID_ANALYTICS_TABLE');
    expect(() => createReplica(port, { analyticsTable: 'arn:aws:dynamodb:us-east-1:123456789012:table/x' })).toThrow('INVALID_ANALYTICS_TABLE');
    expect(() => createReplica(port, { analyticsTable: ANALYTICS_TABLE }, { ttlSeconds: 59 })).toThrow('INVALID_TTL');
    expect(() => createReplica(port, { analyticsTable: ANALYTICS_TABLE }, { ttlSeconds: 86_401 })).toThrow('INVALID_TTL');
  });

  it('logs only short codes, the event name and a truncated case ID hash, never record contents', async () => {
    const { replica, table, logs } = setup();
    await replica.apply(batch(insert(S1), modify(S2, renamed), remove(S3), remove(S3), withBadKey()));
    table.fault = async () => {
      throw sdkError('ThrottlingException', 400);
    };
    await replica.apply(batch(insert(S1)));

    const hash = createHash('sha256').update(CASE_A).digest('hex').slice(0, 12);
    expect(logs.map((l) => l.code)).toEqual([
      'REPLICA_APPLIED', 'REPLICA_APPLIED', 'REPLICA_APPLIED', 'REPLICA_STALE', 'REPLICA_KEY_REJECTED', 'REPLICA_WRITE_FAILED',
    ]);
    for (const line of logs) {
      expect(Object.keys(line).every((k) => ['code', 'event', 'case', 'error'].includes(k))).toBe(true);
      if (line.case !== undefined) expect(line.case).toBe(hash);
    }
    expect(logs[4]!.case).toBeUndefined();
    const text = JSON.stringify(logs);
    for (const secret of [CASE_A, 'Evelyn', 'Marlow', TAG, 'CUS-0713', S1, padded(S1)]) expect(text).not.toContain(secret);
  });

  function withBadKey() {
    const r = insert(S1);
    return { ...r, dynamodb: { ...r.dynamodb, Keys: { pk: { S: 'CASE#not-a-case-id' }, sk: { S: 'SUBJECT#CUS-0713' } } } };
  }
});
