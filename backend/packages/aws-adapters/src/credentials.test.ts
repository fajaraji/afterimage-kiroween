import { describe, expect, it } from 'vitest';
import { REFRESH_MARGIN_MS, VERIFIER_SESSION_NAME, assumedRoleCredentials, type AssumeRoleInput, type AssumeRoleOutput } from './credentials.js';

const ROLE = 'arn:aws:iam::123456789012:role/AfterimageDev-VerifierRole1A2B-XYZ';
const T0 = Date.UTC(2026, 9, 31, 12, 0, 0);

/** Fake STS AssumeRole. Each call issues a new 15-minute session. */
function fakeSts(now: () => number) {
  const calls: AssumeRoleInput[] = [];
  let fail: unknown;
  const assumeRole = async (input: AssumeRoleInput): Promise<AssumeRoleOutput> => {
    calls.push(input);
    await Promise.resolve();
    if (fail) throw fail;
    const n = calls.length;
    return {
      Credentials: {
        AccessKeyId: `ASIAVERIFIER${n}`,
        SecretAccessKey: `secret-${n}`,
        SessionToken: `token-${n}`,
        Expiration: new Date(now() + input.DurationSeconds * 1000),
      },
    };
  };
  return { assumeRole, calls, failWith: (e: unknown) => { fail = e; } };
}

describe('verifier credentials from STS AssumeRole (AWS-6)', () => {
  it('assumes the verifier role with a fixed session name and a 15-minute session', async () => {
    let t = T0;
    const sts = fakeSts(() => t);
    const creds = await assumedRoleCredentials(sts.assumeRole, ROLE, { now: () => new Date(t) })();
    expect(sts.calls).toEqual([{ RoleArn: ROLE, RoleSessionName: VERIFIER_SESSION_NAME, DurationSeconds: 900 }]);
    expect(VERIFIER_SESSION_NAME).not.toMatch(/[A-Za-z0-9_-]{22}/);
    expect(creds).toEqual({ accessKeyId: 'ASIAVERIFIER1', secretAccessKey: 'secret-1', sessionToken: 'token-1', expiration: new Date(T0 + 900_000) });
  });

  it('reuses the session until 5 minutes before it expires, then assumes the role again', async () => {
    let t = T0;
    const sts = fakeSts(() => t);
    const provider = assumedRoleCredentials(sts.assumeRole, ROLE, { now: () => new Date(t) });
    await provider();
    t = T0 + 900_000 - REFRESH_MARGIN_MS - 1;
    expect((await provider()).accessKeyId).toBe('ASIAVERIFIER1');
    expect(sts.calls).toHaveLength(1);
    t += 1;
    expect((await provider()).accessKeyId).toBe('ASIAVERIFIER2');
    expect(sts.calls).toHaveLength(2);
  });

  it('shares one STS request between concurrent reads', async () => {
    const sts = fakeSts(() => T0);
    const provider = assumedRoleCredentials(sts.assumeRole, ROLE, { now: () => new Date(T0) });
    const all = await Promise.all([provider(), provider(), provider()]);
    expect(sts.calls).toHaveLength(1);
    expect(new Set(all.map((c) => c.sessionToken))).toEqual(new Set(['token-1']));
  });

  it('does not cache a failure: the next read asks STS again', async () => {
    const sts = fakeSts(() => T0);
    const provider = assumedRoleCredentials(sts.assumeRole, ROLE, { now: () => new Date(T0) });
    sts.failWith(Object.assign(new Error('not authorized'), { name: 'AccessDenied' }));
    await expect(provider()).rejects.toMatchObject({ name: 'AccessDenied' });
    sts.failWith(undefined);
    expect((await provider()).accessKeyId).toBe('ASIAVERIFIER2');
  });

  it.each([
    ['no credentials', {}],
    ['no session token', { Credentials: { AccessKeyId: 'A', SecretAccessKey: 'S', Expiration: new Date(T0 + 900_000) } }],
    ['no expiration', { Credentials: { AccessKeyId: 'A', SecretAccessKey: 'S', SessionToken: 'T' } }],
    ['an invalid expiration', { Credentials: { AccessKeyId: 'A', SecretAccessKey: 'S', SessionToken: 'T', Expiration: new Date(Number.NaN) } }],
  ])('rejects an STS answer with %s', async (_name, out) => {
    const provider = assumedRoleCredentials(async () => out as AssumeRoleOutput, ROLE, { now: () => new Date(T0) });
    await expect(provider()).rejects.toMatchObject({ name: 'ASSUME_ROLE_INVALID' });
  });

  it('refuses a role ARN that is not one exact role', () => {
    for (const bad of ['', '*', 'arn:aws:iam::123456789012:role/*', 'arn:aws:iam::123456789012:user/x', 'arn:aws:iam::*:role/x']) {
      expect(() => assumedRoleCredentials(async () => ({}), bad)).toThrow('INVALID_VERIFIER_ROLE_ARN');
    }
  });
});
