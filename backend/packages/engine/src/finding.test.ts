import { describe, expect, it } from 'vitest';
import { toFinding, type StoreFinding } from './finding.js';

const T0 = '2025-10-31T10:00:00.000Z';
const T1 = '2025-10-31T10:05:00.000Z';

describe('toFinding (FOUNDATION-6)', () => {
  it('PRESENT maps to found with checkedAt = read time', () => {
    expect(toFinding({ state: 'PRESENT', readAt: T1 })).toEqual({ finding: 'found', pendingCheck: false, checkedAt: T1 });
  });

  it('ABSENT maps to clear with checkedAt = read time', () => {
    expect(toFinding({ state: 'ABSENT', readAt: T1 })).toEqual({ finding: 'clear', pendingCheck: false, checkedAt: T1 });
  });

  it('a successful read clears pendingCheck', () => {
    const previous: StoreFinding = { finding: 'found', pendingCheck: true, checkedAt: T0 };
    expect(toFinding({ state: 'ABSENT', readAt: T1, previous })).toEqual({ finding: 'clear', pendingCheck: false, checkedAt: T1 });
    expect(toFinding({ state: 'PRESENT', readAt: T1, previous })).toEqual({ finding: 'found', pendingCheck: false, checkedAt: T1 });
  });

  it('UNKNOWN (failed or timed-out read) maps to unreachable, never clear', () => {
    expect(toFinding({ state: 'UNKNOWN', readAt: T1 })).toEqual({ finding: 'unreachable', pendingCheck: false, checkedAt: null });
  });

  it('UNKNOWN does not change checkedAt and keeps pendingCheck', () => {
    const previous: StoreFinding = { finding: 'found', pendingCheck: true, checkedAt: T0 };
    expect(toFinding({ state: 'UNKNOWN', readAt: T1, previous })).toEqual({ finding: 'unreachable', pendingCheck: true, checkedAt: T0 });
  });

  it('a failed read after a clear finding is not reported as clear', () => {
    const previous: StoreFinding = { finding: 'clear', pendingCheck: false, checkedAt: T0 };
    expect(toFinding({ state: 'UNKNOWN', readAt: T1, previous }).finding).toBe('unreachable');
  });

  it('a successful state without a read time is unreachable, not a finding', () => {
    expect(toFinding({ state: 'ABSENT' }).finding).toBe('unreachable');
    expect(toFinding({ state: 'PRESENT', readAt: '' }).finding).toBe('unreachable');
  });

  it('not read yet maps to unchecked', () => {
    expect(toFinding({ state: 'NOT_READ' })).toEqual({ finding: 'unchecked', pendingCheck: false, checkedAt: null });
  });

  it('not read again keeps the previous finding', () => {
    const previous: StoreFinding = { finding: 'found', pendingCheck: false, checkedAt: T0 };
    expect(toFinding({ state: 'NOT_READ', previous })).toEqual(previous);
  });

  it('erase accepted but not re-read keeps the previous finding with pendingCheck true', () => {
    const previous: StoreFinding = { finding: 'found', pendingCheck: false, checkedAt: T0 };
    expect(toFinding({ state: 'NOT_READ', eraseAccepted: true, previous })).toEqual({ finding: 'found', pendingCheck: true, checkedAt: T0 });
  });

  it('erase accepted with no previous read stays unchecked and pending', () => {
    expect(toFinding({ state: 'NOT_READ', eraseAccepted: true })).toEqual({ finding: 'unchecked', pendingCheck: true, checkedAt: null });
  });

  it('never produces returned', () => {
    const previous: StoreFinding = { finding: 'found', pendingCheck: false, checkedAt: T0 };
    for (const state of ['PRESENT', 'ABSENT', 'UNKNOWN', 'NOT_READ'] as const) {
      expect(toFinding({ state, readAt: T1, previous }).finding).not.toBe('returned');
    }
  });
});
