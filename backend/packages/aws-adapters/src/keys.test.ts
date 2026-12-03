import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifierConfigFromEnv, writerConfigFromEnv } from './config.js';
import { CASE_ID_PATTERN, casePrefix, customerKey, exportKey, parseCaseId, parseStoreId, snapshotKey } from './keys.js';

/** Case IDs exactly as `apps/api/src/case-service.ts` generates them. */
const newCaseId = () => randomBytes(16).toString('base64url');
const keysOf = (id: string) => [customerKey(id).pk, exportKey(id), snapshotKey(id)];

describe('key derivation (AWS-1, AWS-6)', () => {
  it('derives the infra layout from the case ID only', () => {
    const id = 'AAAAAAAAAAAAAAAAAAAAAA';
    expect(customerKey(id)).toEqual({ pk: `CASE#${id}`, sk: 'SUBJECT#CUS-0713' });
    expect(casePrefix(id)).toBe(`cases/${id}/`);
    expect(exportKey(id)).toBe(`cases/${id}/exports/customers.csv`);
    expect(snapshotKey(id)).toBe(`cases/${id}/snapshots/SNP-0042.json`);
  });

  it('accepts every ID the API generates and keeps each case inside its own partition and prefix (500 random pairs)', () => {
    for (let i = 0; i < 500; i++) {
      const a = newCaseId();
      const b = newCaseId();
      expect(a).toMatch(CASE_ID_PATTERN);
      expect(parseCaseId(a)).toBe(a);
      expect(customerKey(a).pk).toBe(`CASE#${a}`);
      for (const key of [exportKey(a), snapshotKey(a)]) {
        expect(key.startsWith(casePrefix(a))).toBe(true);
        expect(key.startsWith(casePrefix(b))).toBe(false);
      }
      // Disjoint: no key of A equals or extends a key or the prefix of B (and the other way round).
      for (const ka of [...keysOf(a), casePrefix(a)]) {
        for (const kb of [...keysOf(b), casePrefix(b)]) {
          expect(ka.startsWith(kb) || kb.startsWith(ka)).toBe(false);
        }
      }
    }
  });

  it.each([
    ['empty', ''],
    ['too short', 'AAAAAAAAAAAAAAAAAAAAA'],
    ['too long', 'AAAAAAAAAAAAAAAAAAAAAAA'],
    ['dot dot', '..'],
    ['path traversal', '../../../../etc/passwd'],
    ['traversal at 22 characters', 'AAAAAAAAAAAAAAAAAA/../'],
    ['slash', 'AAAAAAAAAAAAAAAAAAAAA/'],
    ['hash (key separator)', 'AAAAAAAAAAAAAAAAAAAAA#'],
    ['dot', 'AAAAAAAAAAAAAAAAAAAAA.'],
    ['space', 'AAAAAAAAAAAAAAAAAAAAA '],
    ['newline', 'AAAAAAAAAAAAAAAAAAAAA\n'],
    ['unicode letter', 'ÄAAAAAAAAAAAAAAAAAAAAA'],
    ['full-width letter', 'ＡAAAAAAAAAAAAAAAAAAAAA'],
    ['prefixed partition', 'CASE#AAAAAAAAAAAAAAAAA'],
    ['an ARN', 'arn:aws:s3:::bucket/key'],
    ['a number', 1234567890123456789012],
    ['null', null],
    ['an object', { id: 'AAAAAAAAAAAAAAAAAAAAAA' }],
  ])('rejects a case ID that is %s', (_name, value) => {
    expect(() => parseCaseId(value)).toThrow('INVALID_CASE_ID');
    expect(() => customerKey(value as string)).toThrow('INVALID_CASE_ID');
    expect(() => exportKey(value as string)).toThrow('INVALID_CASE_ID');
    expect(() => snapshotKey(value as string)).toThrow('INVALID_CASE_ID');
  });

  it('accepts only the four allowlisted store IDs', () => {
    for (const id of ['primary', 'analytics', 'export', 'backup']) expect(parseStoreId(id)).toBe(id);
    for (const id of ['', 'Primary', 'customers', 'snapshots', '../backup', 'arn:aws:s3:::x', 'primary ', null]) {
      expect(() => parseStoreId(id)).toThrow('STORE_NOT_ALLOWED');
    }
  });
});

describe('server configuration from the Lambda environment', () => {
  const env = {
    CUSTOMERS_TABLE: 'AfterimageDev-Customers1A2B3C4D-XYZ',
    ANALYTICS_TABLE: 'AfterimageDev-CustomerAnalytics5E6F-XYZ',
    BUCKET_NAME: 'afterimagedev-caseobjects1a2b3c4d-xyz',
    VERIFIER_ROLE_ARN: 'arn:aws:iam::123456789012:role/AfterimageDev-VerifierRole1A2B-XYZ',
  };

  it('reads the writer and verifier config', () => {
    expect(writerConfigFromEnv({ CUSTOMERS_TABLE: env.CUSTOMERS_TABLE, BUCKET_NAME: env.BUCKET_NAME })).toEqual({
      customersTable: env.CUSTOMERS_TABLE,
      bucketName: env.BUCKET_NAME,
    });
    expect(verifierConfigFromEnv(env)).toEqual({
      customersTable: env.CUSTOMERS_TABLE,
      analyticsTable: env.ANALYTICS_TABLE,
      bucketName: env.BUCKET_NAME,
      verifierRoleArn: env.VERIFIER_ROLE_ARN,
    });
  });

  it.each([
    ['a missing customers table', { CUSTOMERS_TABLE: undefined }, 'INVALID_CUSTOMERS_TABLE'],
    ['a table name with a slash', { CUSTOMERS_TABLE: 'a/b-table' }, 'INVALID_CUSTOMERS_TABLE'],
    ['a table ARN', { CUSTOMERS_TABLE: 'arn:aws:dynamodb:us-east-1:123456789012:table/x' }, 'INVALID_CUSTOMERS_TABLE'],
    ['a missing bucket', { BUCKET_NAME: undefined }, 'INVALID_BUCKET_NAME'],
    ['an upper-case bucket', { BUCKET_NAME: 'Afterimage-Bucket' }, 'INVALID_BUCKET_NAME'],
    ['a bucket with a key', { BUCKET_NAME: 'bucket/cases' }, 'INVALID_BUCKET_NAME'],
    ['a bucket with dot dot', { BUCKET_NAME: 'bucket..name' }, 'INVALID_BUCKET_NAME'],
    ['one table for both stores', { ANALYTICS_TABLE: 'AfterimageDev-Customers1A2B3C4D-XYZ' }, 'TABLES_NOT_INDEPENDENT'],
    ['a missing verifier role', { VERIFIER_ROLE_ARN: undefined }, 'INVALID_VERIFIER_ROLE_ARN'],
    ['a wildcard role', { VERIFIER_ROLE_ARN: 'arn:aws:iam::123456789012:role/*' }, 'INVALID_VERIFIER_ROLE_ARN'],
    ['a user ARN', { VERIFIER_ROLE_ARN: 'arn:aws:iam::123456789012:user/admin' }, 'INVALID_VERIFIER_ROLE_ARN'],
  ])('refuses %s and does not echo the value', (_name, change, code) => {
    let message = '';
    try {
      verifierConfigFromEnv({ ...env, ...change });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe(code);
  });
});
