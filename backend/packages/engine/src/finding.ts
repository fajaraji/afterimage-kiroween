/**
 * Pure mapping from a store observation to the frontend `Finding` fields (FOUNDATION-6).
 * `returned` is never produced here; only a verified restore sets it (spec 02).
 */
export type Finding = 'unchecked' | 'found' | 'clear' | 'returned' | 'unreachable';

export interface StoreFinding {
  finding: Finding;
  pendingCheck: boolean;
  checkedAt: string | null;
}

export interface FindingObservation {
  /** NOT_READ means no read was attempted for this evaluation. */
  state: 'PRESENT' | 'ABSENT' | 'UNKNOWN' | 'NOT_READ';
  /** UTC ISO time of the read. Required for PRESENT and ABSENT. */
  readAt?: string;
  previous?: StoreFinding;
  /** An erase was accepted and has not been re-read yet. */
  eraseAccepted?: boolean;
}

const UNCHECKED: StoreFinding = { finding: 'unchecked', pendingCheck: false, checkedAt: null };

export function toFinding(obs: FindingObservation): StoreFinding {
  const previous = obs.previous ?? UNCHECKED;
  switch (obs.state) {
    case 'PRESENT':
    case 'ABSENT': {
      if (typeof obs.readAt !== 'string' || obs.readAt === '') return unreachable(previous);
      return { finding: obs.state === 'PRESENT' ? 'found' : 'clear', pendingCheck: false, checkedAt: obs.readAt };
    }
    case 'NOT_READ':
      return { ...previous, pendingCheck: previous.pendingCheck || obs.eraseAccepted === true };
    default:
      // UNKNOWN and any unexpected value: a failed read is never evidence of absence.
      return unreachable(previous);
  }
}

function unreachable(previous: StoreFinding): StoreFinding {
  return { finding: 'unreachable', pendingCheck: previous.pendingCheck, checkedAt: previous.checkedAt };
}
