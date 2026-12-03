/**
 * Error codes for the adapters. Every error thrown from this package carries a short code as both its
 * `name` and its `message`, so neither the Verifier nor an HTTP error body can pick up raw SDK text,
 * ARNs, account IDs or resource names.
 */
const SAFE_CODE = /^[A-Za-z0-9_]{1,64}$/;

/** Reduces an SDK error to its name, or `fallback`. The message is never used. */
export function safeErrorCode(err: unknown, fallback = 'READ_FAILED'): string {
  const name = (err as { name?: unknown } | null)?.name;
  return typeof name === 'string' && SAFE_CODE.test(name) ? name : fallback;
}

abstract class CodedError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = code;
  }
}

/** Bad input from the caller, raised before any client call. */
export class AdapterInputError extends CodedError {}

/** Bad server configuration, raised at construction. Names the variable, never its value. */
export class AdapterConfigError extends CodedError {}

/** A failed or refused write. The cause is reduced to a short code. */
export class StoreWriteError extends CodedError {}

/** A failed, refused or malformed case-state call. The cause is reduced to a short code. */
export class CaseStateError extends CodedError {}

/** The read deadline passed. */
export class ReadTimeoutError extends CodedError {
  constructor() {
    super('READ_TIMEOUT');
  }
}

/**
 * Races `run` against a deadline. On expiry the signal is aborted (so the SDK cancels the HTTP request)
 * and the returned promise rejects with `READ_TIMEOUT`, even if `run` ignores the signal.
 */
export async function withDeadline<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new ReadTimeoutError();
      reject(error);
      controller.abort(error);
    }, ms);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => run(controller.signal)), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
