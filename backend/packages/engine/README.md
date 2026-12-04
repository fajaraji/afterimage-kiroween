# Engine
Pure logic with no database or network access. It maps a store read to a finding (`finding.ts`, `toFinding`: `found`, `clear`, `unreachable`, `pendingCheck`), holds the in-memory stores and the seeded fixture used by tests and the local dev shell, and keeps one small observation reducer (`reduceObservedDeletion`).

The engine does not read a real store and does not prove deletion. A finding is only as good as the read that fed it; the AWS reads are in `../aws-adapters`.