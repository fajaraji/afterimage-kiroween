import { describe, it } from 'vitest';
import { caseStateConformance } from '@afterimage/contracts';
import { InMemoryCaseState } from './case-state.js';
import { InMemoryRestoreJournal } from './restore-journal.js';

describe('in-memory case state passes the case-state conformance cases (spec 06 task 5)', () => {
  for (const c of caseStateConformance((now) => ({ cases: new InMemoryCaseState({ now }), journal: new InMemoryRestoreJournal({ now }) }))) {
    it(c.name, c.run);
  }
});
