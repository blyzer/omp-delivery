# ADR 0003: Fail closed, and test it by injecting faults

Status: Proposed

## Context

Evidence writes use a lock directory and rename, without `fsync`. A dead process leaves the lock. A torn record would throw. Injected kills and `ENOSPC` never produced a false "ready".

## Decision

Keep fail-closed behavior and manual lock recovery. Say what to do in the error. Add fault-injection tests that wrap `node:fs` in a child process. Do not add failpoints to production code. A failed adapter load is retried on the next call (owner's decision).

## Alternatives

Automatic stale-lock takeover: needs process-liveness guesses and can admit two writers. `fsync`: a lost record only forces re-verification. Toxiproxy: Delivery only makes HTTPS reads, which a fake `fetch` covers.

## Consequences

A crash still needs a person to remove a lock. The tests depend on which `node:fs` functions the code calls.

## Implementation

WP8, WP9.

## Reconsider when

Stale locks are reported in real use, or evidence moves to shared storage.
