/**
 * Response shape and request size check shared by the three route Lambdas (spec 06 tasks 7 and 8.2).
 *
 * API Gateway HTTP APIs accept payloads up to 10 MB and have no setting for a lower limit, so the size
 * limit is enforced here, before any route logic: a body over `MAX_REQUEST_BODY_BYTES` gets 413
 * `BODY_TOO_LARGE`, the same answer as `apps/api/src/handler.ts`. The size counted is the bytes the body
 * carries: UTF-8 bytes for a text body and decoded bytes for a base64 body (`isBase64Encoded`).
 */
import { MAX_REQUEST_BODY_BYTES } from '@afterimage/contracts';

/**
 * A payload format 2.0 Lambda response. It never has a `cookies` field, so API Gateway sends no
 * `Set-Cookie` (ADR-0008).
 */
export interface HttpApiResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

/** The fields of an API Gateway payload format 2.0 event that this check reads. */
export interface HttpApiEventBody {
  body?: string;
  isBase64Encoded?: boolean;
}

/** A `{ code }` JSON answer, in the same shape as the handler's error bodies. */
export function codeResult(statusCode: number, code: string): HttpApiResult {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    body: JSON.stringify({ code }),
  };
}

export function bodyBytes(event: unknown): number {
  const { body, isBase64Encoded } = (typeof event === 'object' && event !== null ? event : {}) as HttpApiEventBody;
  if (typeof body !== 'string') return 0;
  return isBase64Encoded === true ? Buffer.byteLength(body, 'base64') : Buffer.byteLength(body, 'utf8');
}

/** The 413 answer for an oversized body, or undefined when the body is within the limit. */
export function rejectOversized(event: unknown): HttpApiResult | undefined {
  if (bodyBytes(event) <= MAX_REQUEST_BODY_BYTES) return undefined;
  return codeResult(413, 'BODY_TOO_LARGE');
}
