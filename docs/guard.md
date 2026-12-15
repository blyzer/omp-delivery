# Pull request guard

`protectPR: true` installs a hook on the agent's tool calls that checks pull and merge request creation for GitHub and GitLab. Enabling it for Bitbucket, Forgejo or Azure is an error. Those forges have read-side target validation only.

Every allowed creation also requires the pinned checkout root and agreement between the origin fetch and push URLs and the pinned destination. A mismatch or an unavailable origin blocks the call.

## How commands are read

Both forges read Bash commands the same way:

- **Segments:** a command is split at `;`, `&`, `|`, `(`, `)` and newlines, and each segment is checked.
- **Anywhere in a segment:** `gh` or `glab` is matched anywhere in a segment, so calls through `env`, `command`, `sudo`, backticks or `bash -c` are seen.
- **Continued lines:** a backslash at the end of a line is joined with the next line first.
- **Quoted names:** a command name written with quotes or backslashes, such as `"gh"` or `g\h`, runs the same program, so it is treated as the bare name.
- **API reads:** `gh api` and `glab api` send GET unless a method is given (`-X`, `--method`) or fields are passed (`-f`, `-F`, `--field`, `--raw-field`, `--input`). Only those writing calls count as creating a request. An `api` call is read to the end of its line, because a quoted value such as a GraphQL `mutation($x: ID!)` or a title with `;` or `(` in it would otherwise hide what follows. A write later on the same line can therefore block an `api` read of the collection; put such calls on separate lines.

## GitHub

Pull requests must be created through the checked `github` tool, with `repo` set to the pinned `host/owner/repo`.

| Bash command                                                                      | Result  |
| --------------------------------------------------------------------------------- | ------- |
| `gh pr create` or `gh pr new`, with any flags                                     | Blocked |
| `gh api` writing to a repository's `pulls` collection                             | Blocked |
| `gh api graphql` with the `createPullRequest` mutation                            | Blocked |
| `gh pr list`, `gh pr view`, `gh pr checks`                                        | Allowed |
| `gh api` reads, including the `pulls` list, a single pull request or its comments | Allowed |

Text that merely mentions `gh pr create`, such as an `echo` or a commit message, is blocked as well.

## GitLab

`glab mr create` (or `glab mr new`) is allowed only when it names the pinned project exactly once, as its full URL.

| Bash command                                                                                        | Result  |
| --------------------------------------------------------------------------------------------------- | ------- |
| `glab mr create -R https://host/group/project` (or `--repo`, `--repo=`, optional `.git`)            | Allowed |
| `--head` (`-H`) added to an allowed call: it only selects the source project                        | Allowed |
| No `-R`, or `-R` naming another project                                                             | Blocked |
| A bare or host-prefixed path, such as `-R group/project` or `-R host/group/project`                 | Blocked |
| More than one repository flag, including clustered short flags such as `-yR`                        | Blocked |
| A value glab would expand: a variable, command substitution or glob                                 | Blocked |
| `--target-project`, which replaces the target that `-R` sets                                        | Blocked |
| `--recover`, which restores the projects saved by an earlier run                                    | Blocked |
| A `glab` command name written with quotes or backslashes                                            | Blocked |
| `glab api` writing to a project's `merge_requests` collection, or the `mergeRequestCreate` mutation | Blocked |
| `glab mr list`, and `glab api` reads or notes on an existing merge request                          | Allowed |

Bare and host-prefixed paths are refused because glab reads `x/y/project` as `HOST/OWNER/PROJECT` only when `x` is a configured host, and as `GROUP/NAMESPACE/PROJECT` otherwise. A bare path uses the default host, which `GITLAB_HOST` sets. A full URL always keeps its own host. `GITLAB_REPO` applies only when `--repo` is absent, so it cannot redirect an allowed call.

## Limits

The hook applies to the host session, so scope it to a specific project. It is not a permission system. It cannot see:

- a command name held in a variable (`$G pr create`) or produced by substitution (`$(which gh)`)
- shell aliases, functions and scripts
- a GraphQL query read from a file (`gh api graphql -F query=@q.graphql`, or the same with `glab api`), since only a query written in the command is checked for `createPullRequest` or `mergeRequestCreate`
- API calls made by other clients, later hook rewrites, pushes or other CLIs
