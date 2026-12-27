# ADR 0001: Verification layers and tiers

Status: Proposed

## Context

Delivery answers "is this pull request ready" and can block opening one. It has 110 example tests with 97.9% line coverage, yet the [research](../research/verification/README.md) found defects F1 to F10, all where the code meets something outside it.

## Decision

Keep `node:test`. Add property, differential, model and fault-injection tests in the existing suite. Run mutation testing and coverage-guided fuzzing by hand. Adopt no formal, model-checking, concurrency-scheduling or solver tool. Tiers are in [ci-and-release.md](../research/verification/ci-and-release.md).

## Alternatives

More example tests only: cheaper, but they encode the same assumptions that hid F1 and F2. Formal models of the rules: they assume away the boundaries where the defects are. A new test framework: nothing needs it.

## Consequences

One dev dependency (fast-check). Pull-request jobs take up to a minute longer. No production dependency.

## Implementation

WP7, WP8 and WP10 in the [plan](../research/verification/implementation-plan.md).

## Reconsider when

`native/` starts deciding readiness, delivery gains a mutating multi-step operation, or a defect appears that none of these layers could find.
