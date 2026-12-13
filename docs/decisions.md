# Choosing between OMP, Fabric and an extension

Reviewed against [Fabric 712ed99](https://github.com/blyzer/omp-fabric/tree/712ed99), its installed OMP 19.2.1 host and [OMP source ec6b512](https://github.com/can1357/oh-my-pi/tree/ec6b512). Recheck package exports and behavior for each supported release. These decisions guide Delivery. See the README for the implemented subset and validation boundaries.

| Operation | Decision and reason | Test before adoption |
| --- | --- | --- |
| File tools, search, Bash and jobs | Keep Fabric's native OMP tool adapters and captured overrides. Fabric adds argument conversion, orchestration, audit and result handling. | Check permissions, working directory, cancellation and output fidelity. |
| Shell worktree creation | Offer normal OMP dispatch. OMP 19.2.1 already rewrites supported commands. Preserve the existing shortcut by default for compatibility. | Create one worktree, check ignored files, and confirm a rejecting override cannot trigger a fallback. |
| Agent workspace | Retain Fabric leases. Temporary host isolation may use a copy without a named branch. | Confirm subdirectories, parallel branches, failed launch cleanup, retained inspection and branch deletion options. |
| Agent scheduling and state | Use Fabric when present. OMP task isolation alone does not supply Fabric's actor lifecycle or evidence certificates. | Verify restart, cancellation and certificate revocation. |
| Delivery core | Use Fabric's component registry, exact action requirements, committed bindings and policy enforcement when present. Standalone mode should expose only actions it can actually implement via OMP. | Missing Fabric must not silently weaken a required verification policy. |
| Git and Jujutsu | Use OMP for Git HEAD and tree resolution, plus root, status and diff for both backends. The strict status provider or Git porcelain independently confirms HEAD and includes submodules and untracked files. Both adapters check every origin fetch and push URL because native remoteUrl returns one URL. OMP lacks an atomic JJ identity read and workspace mutations. Prefer an injected SDK or MCP provider for those capabilities. CLI fallback is optional. | Test Git, pure JJ, colocated JJ and nested repositories. A logical change ID cannot establish identical content. |
| GitHub | Leave publishing and Actions monitoring to OMP. In 19.2.1 invokeTool delegates same-name overrides only, and Actions runs omit separate commit statuses. For a snapshot including commit statuses, use direct GraphQL or a read-only provider when the host lacks equivalent coverage. | Verify explicit fork target, exact revision, skipped checks, absent credentials and no implicit upstream destination. |
| GitLab and Bitbucket | Discover existing OMP tools, extensions or MCP providers first. Implement missing merge request, approval and pipeline semantics per vendor. | Verify project identity, pagination, approval states, canceled pipelines and auth failures using vendor fixtures. |
| Review and evidence | Keep generic execution and session provenance in Fabric where available. Put authorship, freshness and reuse rules in Delivery. | Separate session identity from code authorship. Unsupported mandatory checks block readiness. |
| Fork protection | Use one optional OMP hook shared by callers, with each forge resolving canonical identity. A policy that is required but unavailable must block the covered write. | Verify fork vs parent, missing or conflicting destinations and independent CLI behavior. |

## Decision record for every new capability

- Operation, input, output, side effects and resource lifetime
- Host and extension versions checked, public API references and observed gaps
- Decision to reuse, adapt, retain, implement or omit, with reason and revisit condition
- Default route, opt-out, owner of cleanup, and behavior if a required dependency disappears
- Tests for single execution, provider replacement, failure, cancellation and compatibility
- Comparable measurements for any efficiency claim

Use one owner per mutation. Never replay an uncertain write through another provider. Replacement applies to new calls. Existing resources retain their creator until released or explicitly transferred.

## Native JJ inspection

OMP 19.5.1 exposes JJ root, status and diff through its workspace bindings. It lacks bookmark targets, workspace lists, operation history and commit ancestry. The opt-in provider uses jj-lib 0.48 for these four actions. It reads a single recorded operation and refuses divergent heads because loading at head can implicitly reconcile them. Keep OMP status and diff, preserve the standalone CLI adapter and revisit the native reads if OMP exposes equivalent data. No new pipeline actions or automatic retries are needed.
