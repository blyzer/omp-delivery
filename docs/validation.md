# Validation record

The initial build was exercised on Linux with Node 24.22.3, Bun 1.4.5, Git and JJ 0.48.0. The portable test suite ran 21 cases, including real temporary Git repositories and pure JJ workspaces. GitHub's live API reported four passing workflow jobs for blyzer/omp-fabric#16 at 04ff3b2, and the local SHA and repository matched. GitLab, Bitbucket Cloud, Azure DevOps and Forgejo were exercised using response fixtures. No hosted project was modified by the adapters.

OMP 19.2.1 loaded the standalone tool and the Fabric bridge in a harness using fixture session managers. The unmodified Fabric 712ed99 ActionRegistry returned the same revision as the standalone tool. Host integration has not been tested with a model or a real pair of independent users. Native Git and JJ discovery were checked with optional pi-natives 19.2.1 available. Standard workspace installation has no external dependencies and uses CLI fallback when the native package cannot be resolved.

The optional Fabric Bash routing change is separate in blyzer/omp-fabric#16. No verification patches from #14 or #15 are needed. Leave those branches separate during evaluation. The shared architecture guide describes future extension review requirements. The current implementation does not claim exhaustive vendor feature parity, remote authentication testing for every provider, automatic authorship tracking or trusted server-side merge enforcement.

## CI coverage

The matrix and host jobs pin Node 24. Linux, Windows and macOS select the JJ 0.48.0 archive by OS and architecture (x64 or ARM64) and verify SHA-256 before extraction. Downloads allow three attempts within a five-minute install step. A checksum mismatch fails immediately. Set `DELIVERY_REQUIRE_JJ=1` locally to reproduce the mandatory JJ checks. The Linux host job pins the unmodified Fabric commit and installs its locked OMP dependency. It compares the entire snapshot returned by the standalone tool with the registry action. This tests the two bridges with fixture sessions, without model calls or credentials.
