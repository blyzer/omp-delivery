# ADR 0004: Release gates

Status: Proposed

## Context

The publish workflow runs without `jj`, so 8 tests skip. It publishes 11 packages in order and cannot resume after a failure. No dependency audit runs. Provenance is already added.

## Decision

A real publish requires the full suite with `DELIVERY_REQUIRE_JJ=1` and successful checks on the tagged commit. Publishing skips versions already on the registry with identical content. The first release waits for the fixes (owner's decision), including the adapters for JJ, Bitbucket, Forgejo and Azure, which are all supported. Audit `native/Cargo.lock` on a schedule. Move to trusted publishing once the packages exist. Publish prebuilds only with checksums and attestations.

## Alternatives

Cosign and a separate signing key: duplicates provenance and adds key management. SBOM now: no consumer.

## Consequences

Releases can be blocked by a flaky job or a new advisory; audit warnings do not block.

## Implementation

WP6, WP10.

## Reconsider when

Native prebuilds are distributed, or a consumer requires an SBOM or a SLSA level.
