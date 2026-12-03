/**
 * Request log lines (spec 06 task 7; AWS-3, AWS-7, ADR-0008). A line holds only allowlisted values:
 * the HTTP method from a fixed list, a route template, the status, a short error code, the command type
 * and a truncated hash of the case ID. Never the case ID, the raw path, a header (IP address, user
 * agent, origin, cookie), the body, a subject name or an error message.
 */
import { createHash } from 'node:crypto';

/**
 * First 12 hex characters (48 bits) of the SHA-256 of the case ID. Same rule as `caseLogId` in
 * `packages/aws-adapters/src/log.ts`, so lines of one case can be grouped across both.
 */
export function caseLogId(caseId: string): string {
  return createHash('sha256').update(caseId, 'utf8').digest('hex').slice(0, 12);
}

export type LoggedMethod = 'GET' | 'POST' | 'OPTIONS' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OTHER';
export type LoggedRoute = '/cases' | '/cases/{id}' | '/cases/{id}/commands' | 'other';

export interface RequestLogLine {
  method: LoggedMethod;
  route: LoggedRoute;
  status: number;
  /** Short error code of a refused or failed request. */
  code?: string;
  /** Command type of a parsed command envelope. */
  command?: string;
  /** `caseLogId` of the case ID in the path, or of the new case. */
  case?: string;
}

const METHODS: readonly LoggedMethod[] = ['GET', 'POST', 'OPTIONS', 'PUT', 'PATCH', 'DELETE', 'HEAD'];
const SAFE_CODE = /^[A-Za-z0-9_]{1,64}$/;

export function loggedMethod(method: string): LoggedMethod {
  return (METHODS as readonly string[]).includes(method) ? (method as LoggedMethod) : 'OTHER';
}

/** The error's name if it is a short code, never its message. */
export function errorCode(err: unknown): string {
  const name = (err as { name?: unknown } | null)?.name;
  return typeof name === 'string' && SAFE_CODE.test(name) ? name : 'INTERNAL_ERROR';
}

/** One JSON line on stdout. */
export function jsonLine(line: RequestLogLine): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}
