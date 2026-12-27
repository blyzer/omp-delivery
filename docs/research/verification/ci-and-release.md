# CI and release strategy

| Tier         | When                                                     | Contents                                                                                                           | Budget                         |
| ------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| Local        | before commit                                            | `npm run check`, `npm run format:check`                                                                            | 1 min                          |
| Pull request | every PR                                                 | current jobs; property and model tests at a fixed seed; guard differential (Linux, macOS); fault injection (Linux) | +1 min per job, 10 min timeout |
| Extended     | `main`, and PRs touching `native/`, `shell.js`, adapters | host matrix including the newest OMP; prebuild matrix                                                              | 60 min                         |
| Scheduled    | weekly                                                   | differential with a random seed and many runs; `cargo audit`; newest OMP host test                                 | 20 min                         |
| Release gate | publish workflow                                         | everything in Pull request with `DELIVERY_REQUIRE_JJ=1`; green checks on the tagged commit; `test:packages`        | 15 min                         |

Platforms: tests run on `ubuntu-latest`, `macos-latest` and `windows-latest`; Linux ARM64 and Intel macOS appear only in prebuild. The new tests need POSIX shells and signals, so skip them on Windows. macOS ships bash 3.2, so the differential test there must use a newer bash or skip forms 3.2 lacks.

Failure artifacts: print the fast-check seed, path and shrunk counterexample; upload it from the scheduled job. Each harness run uses its own temporary directory and a per-command timeout.

Mutation testing and Jazzer.js run by hand (see [experiments.md](experiments.md)).
