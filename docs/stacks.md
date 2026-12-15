# Stacked pull requests

`stackPlan` works out the merge order of a stack of pull requests: which one to merge next and which to retarget afterwards. It only reads; it never merges, retargets or pushes.

Enable it in `actions`. It reads one page of the forge's open pull requests through the forge adapter (the `pulls` operation), so it works on every forge and can be pinned or disabled like other forge operations (`routes.github.pulls`).

## How a stack is found

A pull request sits on top of another when its base branch is the other's head branch. Only pull requests from the pinned repository itself chain: a fork's branch names belong to the fork, so its pull requests are left out. Trunk is `trunk` from the configuration, or the forge's default branch.

- **With `pr`** (Git or JJ): starts at that pull request, follows base branches down to trunk and head branches up.
- **Without `pr`** (JJ only): reads the working copy's stack with the native JJ provider (rows with `trunk: false`, see [JJ inspection](../native/README.md#jj-inspection)), matches each change's local bookmarks to pull request head branches, and plans from the top matched pull request. The CLI adapter returns text, so this needs the native provider.

## Result

| Field      | Meaning                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `trunk`    | The trunk branch used                                                                                                                     |
| `stack`    | The chain, bottom first: `pr`, `base`, `head`, `draft`, `revision`                                                                        |
| `next`     | The pull request to merge next: the bottom one, when it targets trunk. `null` otherwise                                                   |
| `retarget` | After `next` merges, the pull requests on top of it and the change to make: `{ pr, from, to }`                                            |
| `changes`  | JJ only, without `pr`: each change in the stack, bottom first, with `changeId`, `revision`, `summary`, `bookmarks` and its `pr` or `null` |
| `notes`    | Anything that stopped the walk or limits the answer                                                                                       |

The walk stops, with a note, when a base branch has no open pull request, when two open pull requests share a head branch, or when more than one pull request sits on the same one (the stack branches; all of them appear in `retarget`). It notes when trunk is unknown and when the forge returned a full page, since more open pull requests may exist than were read (100 on GitHub, GitLab and Azure; 50 on Bitbucket and Forgejo).

Use `readinessChecks: ["stack"]` to block readiness for a pull request that does not target trunk yet.
