/**
 * Log helpers. Log lines carry short codes and a truncated hash of the case ID only (AWS-7, ADR-0008):
 * no case ID, record contents, resource names or error messages.
 */
import { createHash } from 'node:crypto';

/** First 12 hex characters (48 bits) of the SHA-256 of the case ID. Enough to group lines of one case. */
export function caseLogId(caseId: string): string {
  return createHash('sha256').update(caseId, 'utf8').digest('hex').slice(0, 12);
}

/** Writes one JSON line to stdout, which Lambda sends to the function's log group. */
export function jsonLog(line: object): void {
  console.log(JSON.stringify(line));
}
