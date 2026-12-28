# Capturing and blocking pull requests opened from `eval`

The guard hooks `bash` and forge tools. OMP's `eval` tool runs Python and JavaScript that can start any process. Checked against OMP `main` `0347becee9`.

## What the host offers

- `tool_call` fires for `eval` with the cell's `language` and `code` (`extensibility/shared-events.ts:454`), and can block it.
- `tool.<name>()` calls made from a cell go through approval and `tool_call` hooks (`eval/js/tool-bridge.ts:91`), so `tool.bash` is already guarded.
- Processes a cell starts itself (`child_process`, `Bun.spawn`, `subprocess`, `os.system`) raise no event. The JavaScript worker has the real `process` and `require` (`eval/js/shared/runtime.ts`).
- Settings: `tools.approval.eval` (`deny` wins in every approval mode, `tools/approval.ts:424`, `:477`), and `eval.py` / `eval.js` (`eval/settings.ts`).

## Options

| Option                                                                   | Stops all `eval` routes                                           | Cost                                                     |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------- |
| A. Settings: `tools.approval.eval: deny`, or `eval.py` and `eval.js` off | Yes                                                               | No `eval` in that project. No code                       |
| B. Settings: `tools.approval.eval: prompt`                               | Only if the person reads the cell                                 | A prompt per cell. No code                               |
| C. Guard option: block every `eval` call when `protectPR` is on          | Yes, for the guarded project                                      | No `eval`; about 0.5 day                                 |
| D. Guard screens the code for forge CLI names                            | **No**                                                            | About 0.5 day; false blocks                              |
| E. `gh` wrapper first on `PATH`                                          | No: an absolute path or an API call passes                        | Host setup                                               |
| F. A forge token without pull request write access                       | Yes, for any route using that token, including scripts and `curl` | Token setup; the agent must not hold a second credential |

Option D was measured with [`harness/eval-capture.mjs`](harness/eval-capture.mjs): each cell ran for real against a shim, then was screened. It caught 5 of 11 cells that opened a request (all six misses build the name at run time) and blocked 3 of 5 harmless cells. Code cannot be "fully read" the way a command line sometimes can, so under the rule chosen for the shell guard, the consistent form is C, not D.

## Recommendation

Document the gap (done in [guard.md](../../guard.md)). C is implemented as an opt-in (`eval: "block"`), off by default. Recommend F to anyone who needs a guarantee: it is the only one that does not depend on reading what the agent runs. Do not build D.

Not tested: options A and C inside a running OMP session. Subagents and Fabric's `fabric_exec` were not tested for `eval`. Fabric re-emits `tool_call` for its nested `omp.bash` calls when it has the extension runner (`omp-fabric` `src/providers/omp-tools-provider.ts`, `#invokeWithEvents`), so the guard sees those.
