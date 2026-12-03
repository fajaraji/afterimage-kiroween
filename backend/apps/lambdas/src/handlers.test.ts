/**
 * Request size limit at the Lambda entry (spec 06 task 7, AWS-7), on the wired route Lambdas (task 8.2).
 * The wired handlers run the real SDK clients against the in-process fake in `testing/fake-aws.ts`; the
 * checks below also confirm that a refused body reaches no store.
 */
import { describe, expect, it } from 'vitest';
import { MAX_REQUEST_BODY_BYTES } from '@afterimage/contracts';
import { createCreateCaseHandler, handler as createCaseDefault } from './create-case.js';
import { createGetCaseHandler, handler as getCaseDefault } from './get-case.js';
import { createPostCommandHandler, handler as postCommandDefault } from './post-command.js';
import { ENV, FakeAwsHttp, ORIGIN, REGION, type LambdaRole } from './testing/fake-aws.js';

type Lambda = (event: unknown) => Promise<{ statusCode: number; headers: Record<string, string>; body: string }>;

function wired() {
  const aws = new FakeAwsHttp();
  const options = (role: LambdaRole) => ({ region: REGION, requestHandler: aws.requestHandler, credentials: aws.credentials(role), log: () => {} });
  const routes: [string, Lambda][] = [
    ['POST /cases', createCreateCaseHandler(ENV.create, options('CreateCaseRole'))],
    ['GET /cases/{id}', createGetCaseHandler(ENV.get, options('GetCaseRole'))],
    ['POST /cases/{id}/commands', createPostCommandHandler(ENV.commands, options('CommandsRole'))],
  ];
  return { aws, routes, commands: routes[2]![1] };
}

const event = (routeKey: string, body: string, isBase64Encoded = false) => ({
  version: '2.0',
  routeKey,
  headers: { origin: ORIGIN, 'content-type': 'application/json' },
  pathParameters: { id: 'F'.repeat(22) },
  body,
  isBase64Encoded,
});

const noCookie = (headers: Record<string, string>) => expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('set-cookie');

describe('request size limit at the Lambda entry (spec 06 task 7, AWS-7)', () => {
  const over = 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1);

  it('every route refuses a body over the limit with 413 BODY_TOO_LARGE before any store call', async () => {
    const { aws, routes } = wired();
    const unconfigured: [string, Lambda][] = [['POST /cases', createCaseDefault], ['GET /cases/{id}', getCaseDefault], ['POST /cases/{id}/commands', postCommandDefault]];
    for (const [routeKey, handler] of [...routes, ...unconfigured]) {
      const result = await handler(event(routeKey, over));
      expect(result.statusCode, routeKey).toBe(413);
      expect(JSON.parse(result.body)).toEqual({ code: 'BODY_TOO_LARGE' });
      expect(result.headers['cache-control']).toBe('no-store');
      noCookie(result.headers);
    }
    expect(aws.requests).toEqual([]);
  });

  it('counts UTF-8 bytes, and the decoded size of a base64 body', async () => {
    const { aws, commands } = wired();
    const status = async (body: string, base64 = false) => (await commands(event('POST /cases/{id}/commands', body, base64))).statusCode;
    expect(await status('é'.repeat(MAX_REQUEST_BODY_BYTES / 2 + 1))).toBe(413);
    // Within the limit the body reaches the handler, which refuses it as JSON before any store call.
    expect(await status('é'.repeat(MAX_REQUEST_BODY_BYTES / 2))).toBe(400);
    const encoded = (bytes: number) => Buffer.alloc(bytes, 0x61).toString('base64');
    expect(await status(encoded(MAX_REQUEST_BODY_BYTES + 1), true)).toBe(413);
    // Base64 text is a third longer than the bytes it carries; the limit applies to the bytes.
    expect(await status(encoded(MAX_REQUEST_BODY_BYTES), true)).toBe(400);
    expect(aws.requests).toEqual([]);
  });

  it('decodes a base64 body before the handler parses it', async () => {
    const { commands } = wired();
    const result = await commands(event('POST /cases/{id}/commands', Buffer.from('{"not":"an envelope"}').toString('base64'), true));
    // Valid JSON after decoding, so the answer is about the case, not INVALID_JSON.
    expect(result.statusCode).toBe(404);
    expect(JSON.parse(result.body)).toEqual({ code: 'CASE_NOT_FOUND' });
  });
});
