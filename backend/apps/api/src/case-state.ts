/**
 * IN-MEMORY case state for the local shell and tests (spec 06 task 5). It is not evidence about any
 * real store. The DynamoDB implementation on the `Cases` table is `createCaseState` in
 * `packages/aws-adapters`; both pass the conformance cases in `@afterimage/contracts`.
 *
 * It keeps the same rules as the DynamoDB store: `save` writes only at the expected revision, the
 * case and its `lastCommand` change together, every write sets an expiry `ttlSeconds` later, an
 * expired item reads as absent, and every value going in or out is copied.
 */
import { DEFAULT_CASE_TTL_SECONDS, type CaseState, type CaseStateStore, type LoggedCommand } from '@afterimage/contracts';
import type { InMemoryExpiryOptions } from './restore-journal.js';

/** The API's case ID format, which the DynamoDB keys also require (`packages/aws-adapters/src/keys.ts`). */
const CASE_ID = /^[A-Za-z0-9_-]{22}$/;
/**
 * Bounds what one case can hold in the long-running local shell. Past it, older commands are no
 * longer replayable: a retry of one gets the revision check (409) instead of its stored result.
 */
const MAX_LOGGED_COMMANDS = 200;

class CaseStateError extends Error {
  constructor(code: string) {
    super(code);
    this.name = code;
  }
}

interface Held<T> {
  value: T;
  expiresAt: number;
}

export class InMemoryCaseState implements CaseStateStore {
  private readonly cases = new Map<string, Held<CaseState>>();
  private readonly log = new Map<string, Map<string, Held<LoggedCommand>>>();
  private readonly now: () => Date;
  private readonly ttlSeconds: number;

  constructor(options: InMemoryExpiryOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_CASE_TTL_SECONDS;
  }

  private nowSeconds(): number {
    return Math.floor(this.now().getTime() / 1000);
  }

  private hold<T>(value: T): Held<T> {
    return { value: structuredClone(value), expiresAt: this.nowSeconds() + this.ttlSeconds };
  }

  private live<T>(held: Held<T> | undefined): Held<T> | undefined {
    return held && held.expiresAt > this.nowSeconds() ? held : undefined;
  }

  async create(state: CaseState): Promise<void> {
    const id = state.file.id;
    if (!CASE_ID.test(id)) throw new CaseStateError('INVALID_CASE_ID');
    // Like `attribute_not_exists` in DynamoDB, an expired item that is still held also blocks the ID.
    if (this.cases.has(id)) throw new CaseStateError('CASE_EXISTS');
    this.cases.set(id, this.hold(state));
  }

  async get(caseId: string): Promise<CaseState | undefined> {
    const held = this.cases.get(caseId);
    if (held && !this.live(held)) {
      this.cases.delete(caseId);
      this.log.delete(caseId);
      return undefined;
    }
    return held ? structuredClone(held.value) : undefined;
  }

  async save(state: CaseState, expectedRevision: number): Promise<'saved' | 'stale'> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || state.file.revision !== expectedRevision + 1 || !state.lastCommand) {
      throw new CaseStateError('INVALID_TRANSITION');
    }
    const held = this.live(this.cases.get(state.file.id));
    if (!held || held.value.file.revision !== expectedRevision) return 'stale';
    this.cases.set(state.file.id, this.hold(state));
    return 'saved';
  }

  async getCommand(caseId: string, commandId: string): Promise<LoggedCommand | undefined> {
    const held = this.live(this.log.get(caseId)?.get(commandId));
    return held ? structuredClone(held.value) : undefined;
  }

  async putCommand(caseId: string, commandId: string, entry: LoggedCommand): Promise<void> {
    let entries = this.log.get(caseId);
    if (!entries) this.log.set(caseId, (entries = new Map()));
    if (entries.has(commandId) || entries.size >= MAX_LOGGED_COMMANDS) return;
    entries.set(commandId, this.hold(entry));
  }
}
