# ADR 0002: Test external behavior against the real thing

Status: Proposed

## Context

The guard re-implements part of bash and `remote()` part of git. Forge adapters assume response shapes. Hand-written fixtures repeated a wrong assumption (a 40-character Bitbucket hash), and random strings alone found nothing.

## Decision

Where a reference exists, generate inputs and compare with it: bash with recording shims for the guard, git with a fake SSH for origins, Git against JJ for versions. Where none exists, use a reference model or the vendor's published schema, and copy fixtures from real response shapes. A new forge or host tool needs a response captured or cited from its reference before support is claimed.

When the guard cannot fully read a command that names a forge CLI, it refuses it (owner's decision). Code run by `eval` cannot be read this way; see [eval-capture.md](../research/verification/eval-capture.md).

## Alternatives

Vendored shell parser: a production dependency, and it still needs the same comparison. Live forge tests in CI: credentials and flakiness; keep `scripts/live.js` manual.

## Consequences

Tests execute generated commands, so the generator must stay non-destructive and `PATH` limited. POSIX only. Fixtures need a source note.

## Implementation

WP1 to WP5, WP7, WP11.

## Reconsider when

The guard stops parsing shell text, for example if the host offers a structured pre-exec event.
