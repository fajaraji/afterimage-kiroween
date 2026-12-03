import { describe, expect, it } from 'vitest';
import { activeCaseCapConformance, MAX_ACTIVE_CASES_LIMIT } from '@afterimage/contracts';
import { InMemoryActiveCases } from './active-cases.js';

describe('in-memory active-case cap passes the cap conformance cases (spec 06 task 7, AWS-7)', () => {
  for (const c of activeCaseCapConformance((now, maxActive) => new InMemoryActiveCases({ now, maxActive }))) it(c.name, c.run);
});

describe('in-memory active-case cap configuration', () => {
  it.each([0, -1, 1.5, MAX_ACTIVE_CASES_LIMIT + 1, Number.NaN])('refuses a cap of %s', (maxActive) => {
    expect(() => new InMemoryActiveCases({ maxActive })).toThrow('INVALID_MAX_ACTIVE_CASES');
  });

  it('accepts the highest configurable cap', () => {
    expect(() => new InMemoryActiveCases({ maxActive: MAX_ACTIVE_CASES_LIMIT })).not.toThrow();
  });
});
