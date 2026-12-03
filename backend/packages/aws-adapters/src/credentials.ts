/**
 * Credentials for the verifier's clients: STS `AssumeRole` on `VERIFIER_ROLE_ARN` (spec 06 AWS-6).
 * The STS call itself is signed with the Lambda's own role (CommandsRole is the only principal the
 * verifier role trusts). Sessions are short and cached until shortly before they expire.
 *
 * The session name is fixed and holds no case ID or visitor detail, because CloudTrail records it.
 */
import { AdapterConfigError } from './errors.js';
import { parseRoleArn } from './config.js';

export interface TemporaryCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  expiration: Date;
}

export interface AssumeRoleInput {
  RoleArn: string;
  RoleSessionName: string;
  DurationSeconds: number;
}

/** Shape of STS `AssumeRole` output that this module reads. */
export interface AssumeRoleOutput {
  Credentials?: {
    AccessKeyId?: string;
    SecretAccessKey?: string;
    SessionToken?: string;
    Expiration?: Date;
  };
}

export type AssumeRolePort = (input: AssumeRoleInput) => Promise<AssumeRoleOutput>;

export const VERIFIER_SESSION_NAME = 'afterimage-verifier';
/** STS minimum. The verifier role allows at most one hour. */
export const VERIFIER_SESSION_SECONDS = 900;
/** Refresh this long before expiry. Matches the SDK's own 5-minute refresh window. */
export const REFRESH_MARGIN_MS = 5 * 60_000;

class CredentialsError extends Error {
  constructor(code: string) {
    super(code);
    this.name = code;
  }
}

/**
 * Returns a credential provider for SDK clients. Concurrent calls share one STS request; a failed
 * request is not cached, so the next read tries again.
 */
export function assumedRoleCredentials(
  assumeRole: AssumeRolePort,
  roleArn: string,
  options: { now?: () => Date } = {},
): () => Promise<TemporaryCredentials> {
  const RoleArn = parseRoleArn('VERIFIER_ROLE_ARN', roleArn);
  if (typeof assumeRole !== 'function') throw new AdapterConfigError('INVALID_STS_CLIENT');
  const now = options.now ?? (() => new Date());
  let cached: TemporaryCredentials | undefined;
  let pending: Promise<TemporaryCredentials> | undefined;

  async function fetchCredentials(): Promise<TemporaryCredentials> {
    const out = await assumeRole({ RoleArn, RoleSessionName: VERIFIER_SESSION_NAME, DurationSeconds: VERIFIER_SESSION_SECONDS });
    const c = out?.Credentials;
    if (
      typeof c?.AccessKeyId !== 'string' || c.AccessKeyId === '' ||
      typeof c.SecretAccessKey !== 'string' || c.SecretAccessKey === '' ||
      typeof c.SessionToken !== 'string' || c.SessionToken === '' ||
      !(c.Expiration instanceof Date) || Number.isNaN(c.Expiration.getTime())
    ) {
      throw new CredentialsError('ASSUME_ROLE_INVALID');
    }
    const fresh = { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken, expiration: c.Expiration };
    cached = fresh;
    return fresh;
  }

  return async () => {
    if (cached && cached.expiration.getTime() - REFRESH_MARGIN_MS > now().getTime()) return { ...cached };
    pending ??= fetchCredentials().finally(() => {
      pending = undefined;
    });
    return { ...(await pending) };
  };
}
