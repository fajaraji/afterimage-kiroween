/**
 * The stream replica entry point (spec 06 task 6; AWS-5). It runs the real AWS SDK v3 client from
 * `packages/aws-adapters` against an in-process fake HTTP handler, so no request leaves the process
 * and no credential chain is used. This is not evidence about Lambda or DynamoDB on AWS.
 */
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createReplicaHandler, handler } from './replica.js';

const CASE_ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const ENV = { ANALYTICS_TABLE: 'AfterimageDev-CustomerAnalytics5E6F-XYZ' };
const CREDENTIALS = { accessKeyId: 'AKIAREPLICAFAKE00000', secretAccessKey: 'replica-secret' };
const KEYS = { pk: { S: `CASE#${CASE_ID}` }, sk: { S: 'SUBJECT#CUS-0713' } };
const IMAGE = { ...KEYS, caseId: { S: CASE_ID }, subjectId: { S: 'CUS-0713' }, name: { S: 'Evelyn Marlow' }, recordTag: { S: 'tag-0000000001' }, synthetic: { BOOL: true }, expiresAt: { N: '1793448000' } };
const record = (eventName: 'INSERT' | 'REMOVE', SequenceNumber: string) => ({
  eventName,
  eventSource: 'aws:dynamodb',
  dynamodb: { Keys: KEYS, ...(eventName === 'INSERT' ? { NewImage: IMAGE } : {}), SequenceNumber, StreamViewType: 'NEW_AND_OLD_IMAGES' },
});

interface Answer {
  status: number;
  body: unknown;
}

/** Answers DynamoDB JSON calls in order and records each request body. */
function fakeDynamo(answers: Answer[]) {
  const bodies: Record<string, unknown>[] = [];
  const requestHandler = {
    async handle(request: { body?: unknown }) {
      const raw = request.body instanceof Uint8Array ? new TextDecoder().decode(request.body) : String(request.body);
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
      const a = answers.shift() ?? { status: 500, body: { __type: 'InternalServerError' } };
      return {
        response: {
          statusCode: a.status,
          headers: { 'content-type': 'application/x-amz-json-1.0' },
          body: Readable.from([Buffer.from(JSON.stringify(a.body))]),
        },
      };
    },
    updateHttpClientConfig() {},
    httpHandlerConfigs() {
      return {};
    },
  };
  return { requestHandler: requestHandler as never, bodies };
}

describe('stream replica entry point (spec 06 task 6)', () => {
  it('fails the invocation when ANALYTICS_TABLE is missing, instead of reporting records as applied', async () => {
    const saved = process.env.ANALYTICS_TABLE;
    delete process.env.ANALYTICS_TABLE;
    try {
      await expect(handler({ Records: [record('INSERT', '300000000000000000001')] })).rejects.toThrow('INVALID_ANALYTICS_TABLE');
    } finally {
      if (saved !== undefined) process.env.ANALYTICS_TABLE = saved;
    }
    await expect(createReplicaHandler({})({ Records: [] })).rejects.toThrow('INVALID_ANALYTICS_TABLE');
  });

  it('applies records to the table named by ANALYTICS_TABLE and reports the first failed write by its sequence number', async () => {
    const http = fakeDynamo([
      { status: 200, body: {} },
      { status: 400, body: { __type: 'com.amazon.coral.service#AccessDeniedException', message: 'not authorized' } },
    ]);
    const run = createReplicaHandler(ENV, { region: 'us-east-1', requestHandler: http.requestHandler, credentials: CREDENTIALS, log: () => {} });
    const result = await run({ Records: [record('INSERT', '300000000000000000001'), record('REMOVE', '300000000000000000002'), record('INSERT', '300000000000000000003')] });

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: '300000000000000000002' }] });
    // The third record is never attempted, so Lambda's retry starts at the failed one and keeps the order.
    expect(http.bodies.map((b) => (b.Item as { replicaSeq: { S: string } }).replicaSeq.S)).toEqual([
      '300000000000000000001'.padStart(40, '0'),
      '300000000000000000002'.padStart(40, '0'),
    ]);
    for (const b of http.bodies) expect(b.TableName).toBe(ENV.ANALYTICS_TABLE);
  });
});
