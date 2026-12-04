/**
 * Real AWS SDK v3 clients with an in-process fake HTTP handler. No request leaves the process and no
 * credential chain is consulted: the writer and the STS call get static fake keys. These tests check
 * what the SDK actually sends and how its errors are parsed, for the SDK version pinned here. They are
 * not evidence about AWS itself.
 */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { CaseFile } from '@afterimage/contracts';
import { createAwsActiveCases, createAwsCaseState, createAwsCaseStores, createAwsReplica, createAwsStoreReader, createAwsStoreWriter } from './sdk.js';
import { CASE_A } from './testing/fakes.js';

const ENV = {
  CUSTOMERS_TABLE: 'AfterimageDev-Customers1A2B3C4D-XYZ',
  ANALYTICS_TABLE: 'AfterimageDev-CustomerAnalytics5E6F-XYZ',
  BUCKET_NAME: 'afterimagedev-caseobjects1a2b3c4d-xyz',
  VERIFIER_ROLE_ARN: 'arn:aws:iam::123456789012:role/AfterimageDev-VerifierRole1A2B-XYZ',
};
const WRITER_CREDENTIALS = { accessKeyId: 'AKIAWRITERFAKE000000', secretAccessKey: 'writer-secret' };
const SEED = { exportVersionId: 'v-export-1', snapshotVersionId: 'v-snapshot-1', recordTag: 'tag-0000000001' };

interface SeenRequest {
  service: 'sts' | 'dynamodb' | 's3';
  method: string;
  hostname: string;
  path: string;
  query: Record<string, unknown>;
  headers: Record<string, string>;
  body: string;
}
interface FakeResponse {
  statusCode: number;
  headers?: Record<string, string>;
  body?: string;
}

async function text(body: unknown): Promise<string> {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(Uint8Array.from(body));
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Buffer | string>) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function fakeHttp(respond: (req: SeenRequest) => FakeResponse) {
  const requests: SeenRequest[] = [];
  const requestHandler = {
    async handle(request: { method: string; hostname: string; path: string; query?: Record<string, unknown>; headers: Record<string, string>; body?: unknown }) {
      const service = request.hostname.startsWith('sts.') ? 'sts' : request.hostname.startsWith('dynamodb.') ? 'dynamodb' : 's3';
      const headers = Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v]));
      const seen: SeenRequest = { service, method: request.method, hostname: request.hostname, path: request.path, query: request.query ?? {}, headers, body: await text(request.body) };
      requests.push(seen);
      const r = respond(seen);
      return { response: { statusCode: r.statusCode, headers: r.headers ?? {}, body: Readable.from([Buffer.from(r.body ?? '')]) } };
    },
    updateHttpClientConfig() {},
    httpHandlerConfigs() {
      return {};
    },
  };
  return { requestHandler: requestHandler as never, requests };
}

const stsOk = (n = 1): FakeResponse => ({
  statusCode: 200,
  headers: { 'content-type': 'text/xml' },
  body:
    '<AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleResult><Credentials>' +
    `<AccessKeyId>ASIAVERIFIERFAKE${n}</AccessKeyId><SecretAccessKey>verifier-secret</SecretAccessKey>` +
    `<SessionToken>verifier-session-token-${n}</SessionToken><Expiration>2099-01-01T00:00:00Z</Expiration></Credentials>` +
    '<AssumedRoleUser><Arn>arn:aws:sts::123456789012:assumed-role/AfterimageDev-VerifierRole1A2B-XYZ/afterimage-verifier</Arn>' +
    '<AssumedRoleId>AROAFAKE:afterimage-verifier</AssumedRoleId></AssumedRoleUser></AssumeRoleResult>' +
    '<ResponseMetadata><RequestId>req-1</RequestId></ResponseMetadata></AssumeRoleResponse>',
});
const s3Error = (status: number, code: string, headers: Record<string, string> = {}): FakeResponse => ({
  statusCode: status,
  headers: { 'content-type': 'application/xml', ...headers },
  body: `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>arn:aws:s3:::afterimagedev-caseobjects 123456789012</Message><RequestId>req</RequestId></Error>`,
});
const dynamoJson = (status: number, body: unknown): FakeResponse => ({
  statusCode: status,
  headers: { 'content-type': 'application/x-amz-json-1.0' },
  body: JSON.stringify(body),
});
const exportBody = `case_id,customer_id,name,record_tag\n${CASE_A},CUS-0713,Evelyn Marlow,${SEED.recordTag}\n`;

const reader = (respond: (req: SeenRequest) => FakeResponse) => {
  const http = fakeHttp(respond);
  return { ...http, reader: createAwsStoreReader(ENV, { region: 'us-east-1', requestHandler: http.requestHandler, credentials: WRITER_CREDENTIALS }) };
};

describe('reader over real SDK clients', () => {
  it('signs every read with the assumed verifier role, and sends GetItem with ConsistentRead', async () => {
    const { reader: r, requests } = reader((req) => (req.service === 'sts' ? stsOk() : dynamoJson(200, {})));
    expect(await r.read(CASE_A, 'primary', SEED)).toEqual({ state: 'ABSENT' });
    expect(await r.read(CASE_A, 'analytics', SEED)).toEqual({ state: 'ABSENT' });
    expect(requests.map((q) => q.service)).toEqual(['sts', 'dynamodb', 'dynamodb']);

    const [sts, get] = requests;
    // The STS call is signed with the Lambda role (here: the static writer key), never with the verifier session.
    expect(sts!.headers.authorization).toContain(`Credential=${WRITER_CREDENTIALS.accessKeyId}/`);
    const form = new URLSearchParams(sts!.body);
    expect(Object.fromEntries(form)).toMatchObject({ Action: 'AssumeRole', RoleArn: ENV.VERIFIER_ROLE_ARN, RoleSessionName: 'afterimage-verifier', DurationSeconds: '900' });

    expect(get!.headers.authorization).toContain('Credential=ASIAVERIFIERFAKE1/');
    expect(get!.headers['x-amz-security-token']).toBe('verifier-session-token-1');
    expect(get!.headers['x-amz-target']).toBe('DynamoDB_20120810.GetItem');
    expect(JSON.parse(get!.body)).toEqual({
      TableName: ENV.CUSTOMERS_TABLE,
      Key: { pk: { S: `CASE#${CASE_A}` }, sk: { S: 'SUBJECT#CUS-0713' } },
      ConsistentRead: true,
    });
    expect(JSON.parse(requests[2]!.body).TableName).toBe(ENV.ANALYTICS_TABLE);
  });

  it('reads a matching DynamoDB item as PRESENT', async () => {
    const item = {
      pk: { S: `CASE#${CASE_A}` }, sk: { S: 'SUBJECT#CUS-0713' }, caseId: { S: CASE_A }, subjectId: { S: 'CUS-0713' },
      name: { S: 'Evelyn Marlow' }, recordTag: { S: SEED.recordTag }, synthetic: { BOOL: true }, expiresAt: { N: '1793448000' },
    };
    const { reader: r } = reader((req) => (req.service === 'sts' ? stsOk() : dynamoJson(200, { Item: item })));
    expect(await r.read(CASE_A, 'primary', SEED)).toEqual({ state: 'PRESENT' });
  });

  it('a denied STS call leaves the read UNKNOWN with the short code only', async () => {
    const { reader: r, requests } = reader(() => ({
      statusCode: 403,
      headers: { 'content-type': 'text/xml' },
      body: '<ErrorResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><Error><Type>Sender</Type><Code>AccessDenied</Code>' +
        '<Message>User: arn:aws:sts::123456789012:assumed-role/x is not authorized</Message></Error><RequestId>r</RequestId></ErrorResponse>',
    }));
    const read = await r.read(CASE_A, 'primary', SEED);
    expect(read).toEqual({ state: 'UNKNOWN', errorCode: 'AccessDenied' });
    expect(requests.every((q) => q.service === 'sts')).toBe(true);
  });

  it('reads the export by its current version and names a delete marker; reads the backup by the recorded VersionId', async () => {
    let exportResponse: FakeResponse = { statusCode: 200, headers: { 'content-type': 'text/csv', 'x-amz-version-id': 'v-export-1' }, body: exportBody };
    let backupResponse: FakeResponse = s3Error(404, 'NoSuchVersion');
    const { reader: r, requests } = reader((req) => {
      if (req.service === 'sts') return stsOk();
      return req.path.endsWith('/exports/customers.csv') ? exportResponse : backupResponse;
    });
    expect(await r.read(CASE_A, 'export', SEED)).toEqual({ state: 'PRESENT' });

    exportResponse = s3Error(404, 'NoSuchKey', { 'x-amz-delete-marker': 'true', 'x-amz-version-id': 'dm-1' });
    expect(await r.read(CASE_A, 'export', SEED)).toEqual({ state: 'UNKNOWN', errorCode: 'DELETE_MARKER' });
    exportResponse = s3Error(404, 'NoSuchKey');
    expect(await r.read(CASE_A, 'export', SEED)).toEqual({ state: 'ABSENT' });
    exportResponse = s3Error(403, 'AccessDenied');
    expect(await r.read(CASE_A, 'export', SEED)).toEqual({ state: 'UNKNOWN', errorCode: 'AccessDenied' });
    exportResponse = s3Error(404, 'NoSuchBucket');
    expect(await r.read(CASE_A, 'export', SEED)).toEqual({ state: 'UNKNOWN', errorCode: 'NoSuchBucket' });

    expect(await r.read(CASE_A, 'backup', SEED)).toEqual({ state: 'ABSENT' });
    backupResponse = { statusCode: 200, headers: { 'content-type': 'application/json', 'x-amz-version-id': 'v-snapshot-1' }, body: JSON.stringify({ snapshotId: 'SNP-0042', caseId: CASE_A, synthetic: true, records: [{ subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: SEED.recordTag }] }) };
    expect(await r.read(CASE_A, 'backup', SEED)).toEqual({ state: 'PRESENT' });

    const s3 = requests.filter((q) => q.service === 's3');
    for (const q of s3) {
      expect(q.method).toBe('GET');
      expect(q.hostname.startsWith(`${ENV.BUCKET_NAME}.`)).toBe(true);
      expect(q.path.startsWith(`/cases/${CASE_A}/`)).toBe(true);
      expect(q.headers['x-amz-security-token']).toBe('verifier-session-token-1');
    }
    const backupReads = s3.filter((q) => q.path === `/cases/${CASE_A}/snapshots/SNP-0042.json`);
    expect(backupReads).toHaveLength(2);
    for (const q of backupReads) expect(q.query.versionId).toBe('v-snapshot-1');
    for (const q of s3.filter((x) => x.path.endsWith('/exports/customers.csv'))) expect(q.query.versionId).toBeUndefined();
    expect(requests.filter((q) => q.service === 'sts')).toHaveLength(1);
  });
});

describe('reader over real SDK clients: restore verification read (2.1 to 2.4)', () => {
  const ownItem = {
    pk: { S: `CASE#${CASE_A}` }, sk: { S: 'SUBJECT#CUS-0713' }, caseId: { S: CASE_A }, subjectId: { S: 'CUS-0713' },
    name: { S: 'Evelyn Marlow' }, recordTag: { S: SEED.recordTag }, synthetic: { BOOL: true }, expiresAt: { N: '1793448000' },
  };
  const restoredFrom = { M: { snapshotId: { S: 'SNP-0042' }, versionId: { S: SEED.snapshotVersionId }, commandId: { S: 'cmd-restore-1' } } };

  it('sends one consistent GetItem for the case key, signed by the verifier role, and reads this import as PRESENT', async () => {
    const { reader: r, requests } = reader((req) => (req.service === 'sts' ? stsOk() : dynamoJson(200, { Item: { ...ownItem, restoredFrom } })));
    expect(await r.readImport(CASE_A, SEED, 'cmd-restore-1')).toEqual({ state: 'PRESENT' });
    expect(requests.map((q) => q.service)).toEqual(['sts', 'dynamodb']);
    const get = requests[1]!;
    expect(get.headers.authorization).toContain('Credential=ASIAVERIFIERFAKE1/');
    expect(get.headers['x-amz-security-token']).toBe('verifier-session-token-1');
    expect(get.headers['x-amz-target']).toBe('DynamoDB_20120810.GetItem');
    expect(JSON.parse(get.body)).toEqual({
      TableName: ENV.CUSTOMERS_TABLE,
      Key: { pk: { S: `CASE#${CASE_A}` }, sk: { S: 'SUBJECT#CUS-0713' } },
      ConsistentRead: true,
    });
  });

  it('reads a matching record that this import did not write as FOREIGN', async () => {
    const { reader: r } = reader((req) => (req.service === 'sts' ? stsOk() : dynamoJson(200, { Item: ownItem })));
    expect(await r.readImport(CASE_A, SEED, 'cmd-restore-1')).toEqual({ state: 'FOREIGN', errorCode: 'IMPORT_REF_MISSING' });
    const other = reader((req) => (req.service === 'sts' ? stsOk() : dynamoJson(200, { Item: { ...ownItem, restoredFrom } })));
    expect(await other.reader.readImport(CASE_A, SEED, 'cmd-restore-2')).toEqual({ state: 'FOREIGN', errorCode: 'IMPORT_REF_MISMATCH' });
  });
});

describe('reader over real SDK clients: snapshot rows (2.5, 2.6)', () => {
  it.each([
    ['an unreadable row', [{ name: 'Evelyn Marlow', recordTag: SEED.recordTag }], 'SNAPSHOT_ROW_INVALID'],
    ['an ambiguous row', [{ subjectId: 'CUS-0999', name: 'Evelyn Marlow', recordTag: 'zzzzzzzz' }], 'SNAPSHOT_ROW_AMBIGUOUS'],
  ])('the backup read is UNKNOWN with the short code for %s', async (_name, records, code) => {
    const body = JSON.stringify({ snapshotId: 'SNP-0042', caseId: CASE_A, synthetic: true, records });
    const { reader: r } = reader((req) =>
      req.service === 'sts' ? stsOk() : { statusCode: 200, headers: { 'content-type': 'application/json', 'x-amz-version-id': 'v-snapshot-1' }, body });
    expect(await r.read(CASE_A, 'backup', SEED)).toEqual({ state: 'UNKNOWN', errorCode: code });
  });
});

describe('writer over real SDK clients', () => {
  const writer = (respond: (req: SeenRequest) => FakeResponse) => {
    const http = fakeHttp(respond);
    return {
      ...http,
      writer: createAwsStoreWriter({ CUSTOMERS_TABLE: ENV.CUSTOMERS_TABLE, BUCKET_NAME: ENV.BUCKET_NAME }, {
        region: 'us-east-1', requestHandler: http.requestHandler, credentials: WRITER_CREDENTIALS, now: () => new Date(Date.UTC(2026, 9, 31, 12)),
      }),
    };
  };

  it('seeds with a conditional PutItem and two PutObjects and returns the VersionIds S3 reported', async () => {
    let n = 0;
    const { writer: w, requests } = writer((req) =>
      req.service === 'dynamodb' ? dynamoJson(200, {}) : { statusCode: 200, headers: { 'x-amz-version-id': `ver-${++n}` } });
    const seed = await w.seed(CASE_A);
    expect(seed).toMatchObject({ exportVersionId: 'ver-1', snapshotVersionId: 'ver-2' });
    expect(requests.map((q) => [q.service, q.method, q.path])).toEqual([
      ['dynamodb', 'POST', '/'],
      ['s3', 'PUT', `/cases/${CASE_A}/exports/customers.csv`],
      ['s3', 'PUT', `/cases/${CASE_A}/snapshots/SNP-0042.json`],
    ]);
    for (const q of requests) {
      expect(q.headers.authorization).toContain(`Credential=${WRITER_CREDENTIALS.accessKeyId}/`);
      expect(q.headers['x-amz-security-token']).toBeUndefined();
    }
    const put = JSON.parse(requests[0]!.body);
    expect(requests[0]!.headers['x-amz-target']).toBe('DynamoDB_20120810.PutItem');
    expect(put).toMatchObject({
      TableName: ENV.CUSTOMERS_TABLE,
      ConditionExpression: 'attribute_not_exists(#pk)',
      ExpressionAttributeNames: { '#pk': 'pk' },
      Item: { pk: { S: `CASE#${CASE_A}` }, sk: { S: 'SUBJECT#CUS-0713' }, recordTag: { S: seed.recordTag }, expiresAt: { N: String(Date.UTC(2026, 9, 31, 13) / 1000) } },
    });
  });

  it('fails the seed when S3 reports no version, and maps a failed condition to CASE_ALREADY_SEEDED', async () => {
    const unversioned = writer((req) => (req.service === 'dynamodb' ? dynamoJson(200, {}) : { statusCode: 200 }));
    await expect(unversioned.writer.seed(CASE_A)).rejects.toThrow('BUCKET_NOT_VERSIONED');

    const exists = writer(() => dynamoJson(400, { __type: 'com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException', message: 'The conditional request failed' }));
    await expect(exists.writer.seed(CASE_A)).rejects.toThrow('CASE_ALREADY_SEEDED');
    expect(exists.requests).toHaveLength(1);
  });

  it('deletes export and backup by exact VersionId, and imports the recorded snapshot version conditionally', async () => {
    const snapshot = JSON.stringify({ snapshotId: 'SNP-0042', caseId: CASE_A, synthetic: true, records: [{ subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: SEED.recordTag }] });
    let putAnswer = dynamoJson(200, {});
    const { writer: w, requests } = writer((req) => {
      if (req.service === 'dynamodb') return putAnswer;
      if (req.method === 'DELETE') return { statusCode: 204, headers: { 'x-amz-version-id': String(req.query.versionId) } };
      return { statusCode: 200, headers: { 'content-type': 'application/json', 'x-amz-version-id': SEED.snapshotVersionId }, body: snapshot };
    });
    await w.remove(CASE_A, 'export', SEED);
    await w.remove(CASE_A, 'backup', SEED);
    expect(await w.importBackupToPrimary(CASE_A, SEED, 'cmd-restore-1')).toBe(true);
    putAnswer = dynamoJson(400, { __type: 'com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException', message: 'x' });
    expect(await w.importBackupToPrimary(CASE_A, SEED, 'cmd-restore-2')).toBe(false);

    expect(requests.slice(0, 4).map((q) => [q.method, q.path, q.query.versionId])).toEqual([
      ['DELETE', `/cases/${CASE_A}/exports/customers.csv`, SEED.exportVersionId],
      ['DELETE', `/cases/${CASE_A}/snapshots/SNP-0042.json`, SEED.snapshotVersionId],
      ['GET', `/cases/${CASE_A}/snapshots/SNP-0042.json`, SEED.snapshotVersionId],
      ['POST', '/', undefined],
    ]);
    expect(JSON.parse(requests[3]!.body)).toMatchObject({
      ConditionExpression: 'attribute_not_exists(#pk)',
      Item: { restoredFrom: { M: { snapshotId: { S: 'SNP-0042' }, versionId: { S: SEED.snapshotVersionId }, commandId: { S: 'cmd-restore-1' } } } },
    });
  });
});

describe('case state over real SDK clients (spec 06 task 5)', () => {
  const CASES_ENV = { CASES_TABLE: 'AfterimageDev-Cases9A8B7C6D-XYZ' };
  const NOW = new Date(Date.UTC(2026, 9, 31, 12));
  const NOW_S = NOW.getTime() / 1000;
  const FILE: CaseFile = {
    version: 1, id: CASE_A, revision: 0, reference: 'ER-017', subject: { name: 'Evelyn Marlow', id: 'CUS-0713' },
    startedAt: '2026-10-31T12:00:00.000Z', erasureRequested: false,
    stores: (['primary', 'analytics', 'export', 'backup'] as const).map((id) => ({ id, finding: 'unchecked' as const, pendingCheck: false, checkedAt: null, sourceId: id === 'primary' ? null : ('primary' as const) })),
    events: [{ seq: 1, at: '2026-10-31T12:00:00.000Z', kind: 'opened', title: 'Case opened', detail: 'A fictional customer record was seeded across four storage locations.', store: null }],
  };
  const stateItem = (expiresAt: number) => ({
    pk: { S: `CASE#${CASE_A}` }, sk: { S: 'STATE' }, caseId: { S: CASE_A }, revision: { N: '0' }, file: { S: JSON.stringify(FILE) },
    seed: { M: { exportVersionId: { S: SEED.exportVersionId }, snapshotVersionId: { S: SEED.snapshotVersionId }, recordTag: { S: SEED.recordTag } } },
    synthetic: { BOOL: true }, expiresAt: { N: String(expiresAt) },
  });
  const conditionFailed = dynamoJson(400, { __type: 'com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException', message: 'The conditional request failed' });
  const caseState = (respond: (req: SeenRequest) => FakeResponse) => {
    const http = fakeHttp(respond);
    return { ...http, ...createAwsCaseState(CASES_ENV, { region: 'us-east-1', requestHandler: http.requestHandler, credentials: WRITER_CREDENTIALS, now: () => NOW }) };
  };

  it('reads with GetItem and ConsistentRead signed by the Lambda role, and reads an item past expiresAt as absent', async () => {
    const answers = [dynamoJson(200, { Item: stateItem(NOW_S + 10) }), dynamoJson(200, { Item: stateItem(NOW_S) }), dynamoJson(200, {})];
    const { cases, requests } = caseState(() => answers.shift()!);
    expect(await cases.get(CASE_A)).toEqual({ file: FILE, seed: SEED });
    expect(await cases.get(CASE_A)).toBeUndefined();
    expect(await cases.get(CASE_A)).toBeUndefined();
    expect(requests).toHaveLength(3);
    for (const q of requests) {
      expect(q.headers['x-amz-target']).toBe('DynamoDB_20120810.GetItem');
      expect(q.headers.authorization).toContain(`Credential=${WRITER_CREDENTIALS.accessKeyId}/`);
      expect(JSON.parse(q.body)).toEqual({ TableName: CASES_ENV.CASES_TABLE, Key: { pk: { S: `CASE#${CASE_A}` }, sk: { S: 'STATE' } }, ConsistentRead: true });
    }
  });

  it('saves with the revision condition on the wire and maps ConditionalCheckFailedException to stale', async () => {
    const answers = [dynamoJson(200, {}), conditionFailed];
    const { cases, requests } = caseState(() => answers.shift()!);
    const state = { file: { ...FILE, revision: 1 }, seed: SEED, lastCommand: { commandId: 'babfb798-0015-4bcb-9ea7-18728e6b9411', fingerprint: '[0,{"type":"erase-primary"}]' } };
    expect(await cases.save(state, 0)).toBe('saved');
    expect(await cases.save(state, 0)).toBe('stale');
    expect(requests).toHaveLength(2);
    expect(requests[0]!.headers['x-amz-target']).toBe('DynamoDB_20120810.PutItem');
    expect(JSON.parse(requests[0]!.body)).toEqual({
      TableName: CASES_ENV.CASES_TABLE,
      ConditionExpression: '#revision = :expected AND #expiresAt > :now',
      ExpressionAttributeNames: { '#revision': 'revision', '#expiresAt': 'expiresAt' },
      ExpressionAttributeValues: { ':expected': { N: '0' }, ':now': { N: String(NOW_S) } },
      Item: {
        pk: { S: `CASE#${CASE_A}` }, sk: { S: 'STATE' }, caseId: { S: CASE_A }, revision: { N: '1' }, file: { S: JSON.stringify(state.file) },
        seed: stateItem(0).seed, lastCommandId: { S: state.lastCommand.commandId }, lastFingerprint: { S: state.lastCommand.fingerprint },
        synthetic: { BOOL: true }, expiresAt: { N: String(NOW_S + 3600) },
      },
    });
  });

  it('creates only if the case ID is free, and maps a failed condition to CASE_EXISTS', async () => {
    const answers = [dynamoJson(200, {}), conditionFailed];
    const { cases, requests } = caseState(() => answers.shift()!);
    await cases.create({ file: FILE, seed: SEED });
    await expect(cases.create({ file: FILE, seed: SEED })).rejects.toMatchObject({ name: 'CASE_EXISTS' });
    expect(JSON.parse(requests[0]!.body)).toMatchObject({ ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } });
    expect(JSON.parse(requests[0]!.body).ExpressionAttributeValues).toBeUndefined();
  });

  it('reports a denied call as its short code only', async () => {
    const { cases } = caseState(() => dynamoJson(400, {
      __type: 'com.amazon.coral.service#AccessDeniedException',
      message: 'User: arn:aws:sts::123456789012:assumed-role/AfterimageDev-GetCaseRole/x is not authorized to perform: dynamodb:GetItem',
    }));
    const err = (await cases.get(CASE_A).catch((e: unknown) => e)) as Error;
    expect(err).toMatchObject({ name: 'AccessDeniedException', message: 'AccessDeniedException' });
    expect(JSON.stringify({ name: err.name, message: err.message })).not.toMatch(/arn:|123456789012/);
  });

  it('refuses to build without CASES_TABLE', () => {
    expect(() => createAwsCaseState({})).toThrow('INVALID_CASES_TABLE');
  });
});

describe('active-case cap over real SDK clients (spec 06 task 7)', () => {
  const CAP_ENV = { CASES_TABLE: 'AfterimageDev-Cases9A8B7C6D-XYZ', MAX_ACTIVE_CASES: '1' };
  const NOW_S = Date.UTC(2026, 9, 31, 12) / 1000;
  const HASH_A = createHash('sha256').update(CASE_A).digest('hex').slice(0, 12);
  const conditionFailed = dynamoJson(400, { __type: 'com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException', message: 'The conditional request failed' });
  const leaseItem = (version: number, leases: Record<string, number>) => ({
    pk: { S: 'ACTIVE_CASES' }, sk: { S: 'LEASES' }, version: { N: String(version) }, synthetic: { BOOL: true },
    leases: { M: Object.fromEntries(Object.entries(leases).map(([k, v]) => [k, { N: String(v) }])) }, expiresAt: { N: String(Math.max(0, ...Object.values(leases))) },
  });
  const cap = (respond: (req: SeenRequest) => FakeResponse) => {
    const http = fakeHttp(respond);
    return { ...http, cap: createAwsActiveCases(CAP_ENV, { region: 'us-east-1', requestHandler: http.requestHandler, credentials: WRITER_CREDENTIALS, now: () => new Date(NOW_S * 1000) }) };
  };

  it('reads the lease item with ConsistentRead, writes it under the version condition, and retries after ConditionalCheckFailedException', async () => {
    const answers = [dynamoJson(200, { Item: leaseItem(3, {}) }), conditionFailed, dynamoJson(200, { Item: leaseItem(4, {}) }), dynamoJson(200, {})];
    const { cap: c, requests } = cap(() => answers.shift()!);
    expect(await c.claim(CASE_A)).toBe('claimed');
    expect(requests.map((q) => q.headers['x-amz-target'])).toEqual([
      'DynamoDB_20120810.GetItem', 'DynamoDB_20120810.PutItem', 'DynamoDB_20120810.GetItem', 'DynamoDB_20120810.PutItem',
    ]);
    for (const q of requests) expect(q.headers.authorization).toContain(`Credential=${WRITER_CREDENTIALS.accessKeyId}/`);
    expect(JSON.parse(requests[0]!.body)).toEqual({ TableName: CAP_ENV.CASES_TABLE, Key: { pk: { S: 'ACTIVE_CASES' }, sk: { S: 'LEASES' } }, ConsistentRead: true });
    expect(JSON.parse(requests[3]!.body)).toEqual({
      TableName: CAP_ENV.CASES_TABLE,
      ConditionExpression: '#version = :version',
      ExpressionAttributeNames: { '#version': 'version' },
      ExpressionAttributeValues: { ':version': { N: '4' } },
      Item: leaseItem(5, { [HASH_A]: NOW_S + 3660 }),
    });
  });

  it('refuses a claim at MAX_ACTIVE_CASES from the environment without a write', async () => {
    const { cap: c, requests } = cap(() => dynamoJson(200, { Item: leaseItem(1, { '0123456789ab': NOW_S + 10 }) }));
    expect(await c.claim(CASE_A)).toBe('full');
    expect(requests.map((q) => q.headers['x-amz-target'])).toEqual(['DynamoDB_20120810.GetItem']);
  });

  it('refuses to build with an invalid MAX_ACTIVE_CASES or without CASES_TABLE', () => {
    for (const MAX_ACTIVE_CASES of ['0', '2001', '-1', '1e3', 'ten']) {
      expect(() => createAwsActiveCases({ CASES_TABLE: CAP_ENV.CASES_TABLE, MAX_ACTIVE_CASES })).toThrow('INVALID_MAX_ACTIVE_CASES');
    }
    expect(() => createAwsActiveCases({})).toThrow('INVALID_CASES_TABLE');
  });
});

describe('replica over real SDK clients (spec 06 task 6)', () => {
  const REPLICA_ENV = { ANALYTICS_TABLE: ENV.ANALYTICS_TABLE };
  const NOW = new Date(Date.UTC(2026, 9, 31, 12));
  const NOW_S = NOW.getTime() / 1000;
  // Past Number.MAX_SAFE_INTEGER: it must reach the wire as the exact decimal string.
  const SEQ = '400000000000000000000001';
  const SEQ_KEY = SEQ.padStart(40, '0');
  const KEYS = { pk: { S: `CASE#${CASE_A}` }, sk: { S: 'SUBJECT#CUS-0713' } };
  const NEW_IMAGE = {
    ...KEYS, caseId: { S: CASE_A }, subjectId: { S: 'CUS-0713' }, name: { S: 'Evelyn Marlow' }, recordTag: { S: SEED.recordTag },
    synthetic: { BOOL: true }, expiresAt: { N: '1793448000' },
    restoredFrom: { M: { snapshotId: { S: 'SNP-0042' }, versionId: { S: SEED.snapshotVersionId }, commandId: { S: 'cmd-restore-1' } } },
  };
  const record = (eventName: 'INSERT' | 'REMOVE') => ({
    eventID: 'e-1', eventName, eventVersion: '1.1', eventSource: 'aws:dynamodb', awsRegion: 'us-east-1',
    dynamodb: { Keys: KEYS, ...(eventName === 'INSERT' ? { NewImage: NEW_IMAGE } : { OldImage: NEW_IMAGE }), SequenceNumber: SEQ, StreamViewType: 'NEW_AND_OLD_IMAGES' },
  });
  const conditionFailed = dynamoJson(400, { __type: 'com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException', message: 'The conditional request failed' });
  const replica = (respond: (req: SeenRequest) => FakeResponse) => {
    const http = fakeHttp(respond);
    const logs: unknown[] = [];
    const r = createAwsReplica(REPLICA_ENV, { region: 'us-east-1', requestHandler: http.requestHandler, credentials: WRITER_CREDENTIALS, now: () => NOW, log: (l) => logs.push(l) });
    return { ...http, replica: r, logs };
  };
  const expectedRequest = (Item: Record<string, unknown>) => ({
    TableName: ENV.ANALYTICS_TABLE,
    Item,
    ConditionExpression: 'attribute_not_exists(#seq) OR #seq < :seq',
    ExpressionAttributeNames: { '#seq': 'replicaSeq' },
    ExpressionAttributeValues: { ':seq': { S: SEQ_KEY } },
  });

  it('copies an INSERT with one conditional PutItem signed by the Lambda role', async () => {
    const { replica: r, requests } = replica(() => dynamoJson(200, {}));
    expect(await r.apply({ Records: [record('INSERT')] })).toEqual({ batchItemFailures: [] });
    expect(requests).toHaveLength(1);
    const [put] = requests;
    expect(put!.headers['x-amz-target']).toBe('DynamoDB_20120810.PutItem');
    expect(put!.headers.authorization).toContain(`Credential=${WRITER_CREDENTIALS.accessKeyId}/`);
    expect(put!.headers['x-amz-security-token']).toBeUndefined();
    expect(JSON.parse(put!.body)).toEqual(expectedRequest({ ...NEW_IMAGE, replicaSeq: { S: SEQ_KEY }, expiresAt: { N: String(NOW_S + 3600) } }));
  });

  it('writes a tombstone for a REMOVE, and treats ConditionalCheckFailedException as a successful no-op', async () => {
    const answers = [dynamoJson(200, {}), conditionFailed];
    const { replica: r, requests, logs } = replica(() => answers.shift()!);
    expect(await r.apply({ Records: [record('REMOVE'), record('REMOVE')] })).toEqual({ batchItemFailures: [] });
    expect(requests).toHaveLength(2);
    expect(JSON.parse(requests[0]!.body)).toEqual(
      expectedRequest({ ...KEYS, replicaSeq: { S: SEQ_KEY }, replicaRemoved: { BOOL: true }, expiresAt: { N: String(NOW_S + 3600) } }),
    );
    expect(logs.map((l) => (l as { code: string }).code)).toEqual(['REPLICA_APPLIED', 'REPLICA_STALE']);
  });

  it('reports a denied write as a batch item failure with the raw sequence number and a short code', async () => {
    const { replica: r, logs } = replica(() => dynamoJson(400, {
      __type: 'com.amazon.coral.service#AccessDeniedException',
      message: 'User: arn:aws:sts::123456789012:assumed-role/AfterimageDev-ReplicaRole/x is not authorized to perform: dynamodb:PutItem',
    }));
    expect(await r.apply({ Records: [record('INSERT')] })).toEqual({ batchItemFailures: [{ itemIdentifier: SEQ }] });
    expect(logs).toEqual([{ code: 'REPLICA_WRITE_FAILED', event: 'INSERT', case: expect.stringMatching(/^[0-9a-f]{12}$/), error: 'AccessDeniedException' }]);
  });

  it('the reader reads the tombstone the replica wrote as ABSENT, and a replicated copy as PRESENT', async () => {
    const tombstone = { ...KEYS, replicaSeq: { S: SEQ_KEY }, replicaRemoved: { BOOL: true }, expiresAt: { N: String(NOW_S + 3600) } };
    const copy = { ...NEW_IMAGE, replicaSeq: { S: SEQ_KEY }, expiresAt: { N: String(NOW_S + 3600) } };
    const answers = [dynamoJson(200, { Item: tombstone }), dynamoJson(200, { Item: copy })];
    const { reader: rd } = reader((req) => (req.service === 'sts' ? stsOk() : answers.shift()!));
    expect(await rd.read(CASE_A, 'analytics', SEED)).toEqual({ state: 'ABSENT' });
    expect(await rd.read(CASE_A, 'analytics', SEED)).toEqual({ state: 'PRESENT' });
  });

  it('refuses to build without ANALYTICS_TABLE', () => {
    expect(() => createAwsReplica({})).toThrow('INVALID_ANALYTICS_TABLE');
  });
});

describe('createAwsCaseStores', () => {
  it('builds a reader with only read and readImport and a writer with no read, from separate clients', () => {
    const { requestHandler } = fakeHttp(() => ({ statusCode: 500 }));
    const stores = createAwsCaseStores(ENV, { region: 'us-east-1', requestHandler, credentials: WRITER_CREDENTIALS });
    expect(Object.keys(stores.reader)).toEqual(['read', 'readImport']);
    expect(Object.keys(stores.writer).sort()).toEqual(['importBackupToPrimary', 'remove', 'seed']);
  });

  it('refuses to build without the verifier role or with a missing table', () => {
    expect(() => createAwsStoreReader({ ...ENV, VERIFIER_ROLE_ARN: undefined })).toThrow('INVALID_VERIFIER_ROLE_ARN');
    expect(() => createAwsStoreWriter({ BUCKET_NAME: ENV.BUCKET_NAME })).toThrow('INVALID_CUSTOMERS_TABLE');
  });
});
