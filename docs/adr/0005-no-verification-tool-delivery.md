# ADR 0005: Delivery does not distribute verification skills or tools

Status: Proposed

## Context

The package has no distribution code for skills or tools. Its `checks` setting already runs what a repository installs and binds the result to a revision.

## Decision

No change. Verification tools are dev dependencies of the repository being verified, installed by its own package manager.

## Alternatives

Skill resources, managed skills, tool artifacts or a hybrid: each adds versioning, integrity and update duties that no finding calls for. Comparison in [supply-chain-and-skills.md](../research/verification/supply-chain-and-skills.md).

## Consequences

Repositories choose and update their own tools.

## Reconsider when

Several repositories need one versioned verification profile and copying it becomes a burden.
