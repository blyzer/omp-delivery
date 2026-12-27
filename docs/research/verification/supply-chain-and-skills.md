# Supply chain and verification-skill delivery

## Supply chain

| Mechanism                                                          | State                                                                                                                  | Decision                                                                                              |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Pinned actions, `npm ci --offline`, checksum-checked `jj` download | Present                                                                                                                | Retain                                                                                                |
| Version, tag and internal-pin checks (`release-check.js`)          | Present                                                                                                                | Retain                                                                                                |
| npm provenance                                                     | Added on real publish from Actions                                                                                     | Retain                                                                                                |
| Publish credential                                                 | Long-lived `NPM_TOKEN`                                                                                                 | Replace with npm trusted publishing after the first release creates the packages                      |
| Prebuild integrity                                                 | `prebuilt.mjs` checks a user-supplied SHA-256; CI writes it to the job summary; artifacts are not uploaded or attested | Defer. If prebuilds are distributed, publish them with `SHA256SUMS` and a GitHub artifact attestation |
| Dependency audit                                                   | None                                                                                                                   | Adopt `cargo audit` (weekly and on `Cargo.lock` changes)                                              |
| Dependabot                                                         | Actions only                                                                                                           | Add `cargo`                                                                                           |
| SBOM                                                               | None                                                                                                                   | Defer: four npm packages of dependencies are internal; generate at release only if a consumer asks    |
| Signing with Cosign                                                | None                                                                                                                   | Reject: duplicates provenance and attestations                                                        |
| SLSA level                                                         | Not claimed                                                                                                            | No action                                                                                             |
| Reproducibility                                                    | npm tarballs identical on repeat; native not checked                                                                   | Defer                                                                                                 |

There is no trust root to manage: the SHA-256 is the trust decision and the user supplies it. It protects against corruption and swaps only if the user got the value from a trusted place.

## Verification-skill delivery

The package has no skill, skill-resource or tool-distribution code, and its manifests declare only OMP extensions.

| Option                                   | Cost and risk                                                            | Assessment                                           |
| ---------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| A. No change                             | None                                                                     | **Recommended**                                      |
| B. Skill resources only                  | Content to keep current for languages this repo does not use             | Not justified by any finding                         |
| C. Managed skills                        | Versioning, integrity, compatibility, update and authorization machinery | Turns a readiness check into a package manager       |
| D. Tool artifacts                        | Per-platform binaries and a trust root                                   | Highest risk, no demand                              |
| E. Delegate to language package managers | None in Delivery                                                         | Already how dev tools arrive; this is what A implies |
| F. Hybrid                                | Sum of the above                                                         | No                                                   |

Delivery already has the right seam: `checks` in its config runs whatever a repository installs, and records the result against a revision. Verification tools stay dev dependencies of the repository being verified. Reconsider if several repositories need the same versioned verification profile and copying it proves painful; start with option B as a separate package.
