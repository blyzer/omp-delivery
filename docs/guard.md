# Pull request guard

`protectPR: true` installs a hook on the agent's tool calls that checks pull and merge request creation for GitHub, GitLab, Forgejo and Azure DevOps. Enabling it for Bitbucket is an error: Bitbucket has no official CLI to check, so it has read-side target validation only.

Every allowed creation also requires the pinned checkout root and agreement between the origin fetch and push URLs and the pinned destination. A mismatch or an unavailable origin blocks the call.

## How commands are read

All forges read Bash commands the same way, with a small reader of shell syntax (`packages/core/shell.js`):

- **Words as the shell passes them:** a command is split into simple commands at `;`, `&`, `|`, `(`, `)` and newlines, and each into words. Quotes and backslashes are removed and `$'...'` is decoded, ending at a NUL byte as bash ends it, so `"gh"`, `g\h`, `'cre'ate` and `$'\x63reate'` are read as `gh` and `create`. A quoted title such as `"fix (x)"` or `"a; b"` stays one word, and a commit message that mentions a tool (`git commit -m "Fix gh auth"`) is a message, not a call. Continued lines, comments and redirections (`>/dev/null`, `2>&1`, `<<<x`) are handled as the shell handles them, and a here-document body is read on its own, up to its delimiter line.
- **Words the shell rewrites:** a word holding a variable, a command substitution, an unquoted glob (`*`, `?`, `[...]`) or a brace list (`{a,b}`) cannot be read in full. Where such a word could be a subcommand (`gh pr {create,}`, `az repos pr $C`, `gh pr cr?ate`) the call is treated as one that may open a request and is blocked. A word is ruled out as a subcommand only when the shell cannot split it (the expansion is quoted, or is `$HOME`, `$USER`, `$LOGNAME` or `$TMPDIR` and the command does not set them) and its fixed start matches no subcommand. An option with a value the shell fills in (`--git-dir="$PWD/.git"`) is an option. A known option value (`gh -R`, `git -C`, `az --subscription`) is skipped, and known options without a value (`git --no-pager`) are not read as taking one, so `git -C "$DIR" status`, `git --no-pager diff "$BASE"...HEAD` and `az account set --subscription "$SUB"` are allowed. A word after an unknown option is read both as its value and as a subcommand, and the worse reading counts.
- **Subcommands anywhere:** options may come before or between subcommands (`glab mr -R … create`, `gh -R … pr create`); they are followed the way the CLIs parse them.
- **A forge command that cannot be read is refused:** a program written as a brace list (`{gh,pr,create}`), a program built at run time that starts with a CLI's name (`gh$U`), any program built at run time whose next words could open a request (`$G pr create`, `$(which gh) mr new`), and a forge CLI that a runner starts without a subcommand (`echo pr create | xargs gh`). Redirections are not arguments, including `{name}>file`, `>&-`, a substitution as the target and process substitution.
- **Every call is found:** keywords (`!`, `{`, `if … then`), variable assignments and the wrappers `env`, `command`, `builtin`, `exec`, `sudo`, `doas`, `nohup`, `time`, `nice` and `stdbuf` (with their options) may precede a program. Command substitutions, `env -S`, `eval` and the script of `bash -c` / `sh -c` (also after other options, as in `bash -c -e '…'`, and behind any program, as in `timeout 9 bash -c '…'`) are read as commands. So are here-document bodies, here-strings and every quoted text with a space, which covers scripts piped into a shell, scripts for `python -c` and remote commands for `ssh`. `python -m azure.cli` is read as `az`.
- **Programs started by other programs:** a tool named later in a command (`xargs az …`, `find -exec glab …`, `timeout 5 gh …`) is a call whose arguments cannot all be checked. Such a call is treated as one that may open a request when a placeholder stands where a subcommand may, or when its words end before a subcommand is reached, as in `xargs gh pr`, since the missing words are added when it runs. Placeholders are `{}` and parallel's `{1}`, `{.}` and the like, `:::`, and the strings a runner's own options set: `-I`, `-J`, `-i` and `--replace` for `xargs`, plus `--arg-sep`, `--arg-file-sep` and the tag of `--rpl` (the text before any pattern) for `parallel` and `sem`. GNU parallel's options are read from its own option table (version 20231122); options that load more options or define replacement strings the guard cannot read (`-J`/`--profile`, `-U`, `--er`, `--bnr`, `--dnr`, `--bner`, `--seqreplace`, `--slotreplace`, `--parens`, `--tmpl`) make every word a possible placeholder. In nested runners (`xargs -I X parallel …`, `xargs -I X find … -exec …`), including a runner in a script another runner starts (`xargs -I X sh -c 'xargs X pr create'`), the placeholders of every enclosing runner apply. The runner's options are read as the runner reads them, with clustered short options (`-0I X`), unique prefixes of long names (`--repl=X`), and parallel's optional values taken from the next word (`-i X`, `--replace X`). An option the guard does not know, or `PARALLEL` named anywhere in the command (set, exported or passed into a script), makes every word of that runner's command a possible placeholder, as for `rush` and `xe`, whose options are not read. Placeholders apply only to the runner's own command: the words after `xargs`, `parallel` or `sem` and their options, or after `find`'s `-exec`, `-execdir`, `-ok` and `-okdir`. A placeholder where that command's program stands (`xargs -I X X pr create`, `find -exec {} pr create`), past any wrapper such as `env`, `timeout`, `strace` or `watch` and its options and their values (`nice -n 5 X`, `sudo -u root X`), and past the one word of `flock`, `chroot` and `ssh` (`flock /tmp/l X`, `ssh host X`), is read as each guarded tool, and a placeholder elsewhere (`cp {} {}.bak`) is an argument. A script the runner starts (`xargs -I X sh -c 'gh pr X'`) and a command given as one quoted word (`parallel 'gh pr' ::: create`) are read with the runner's placeholders.
- **Limits on size:** text nested more than four levels deep, and a command of more than 4096 words, is refused. A command the guard fails to read is refused.
- **API calls:** `gh api`, `glab api` and `tea api` send GET unless a method is given (`-X`, `--method`, the last one wins) or a body is passed (`-f`, `-F`, `-d`, `--field`, `--Field`, `--raw-field`, `--input`, `--data`, also with attached values such as `-fhead=a` and in clusters such as `-if`). Only writing calls count. The endpoint is read as the server reads it: decoded once, without query or fragment, with `.` and `..` resolved, empty segments dropped and an optional suffix such as `.json`, so `…/pulls#x`, `…/pull%73`, `…/pulls/./` and `merge_requests.json` all name the collection. A call is refused when a word the shell rewrites could be an option (an expansion the shell may split, or one that starts the word or follows a `-`), or when a writing call holds any such word. A read such as `gh api "repos/o/r/pulls/$PR/comments"` or `glab api projects/:id/merge_requests?state=opened` is allowed.
- **Allowed calls must be plain:** a `glab mr create` or `az repos pr create` call is allowed only when it is called directly (only the keywords, assignments and wrappers above before it) and none of its words is rewritten by the shell, so `xargs`, `find -exec`, `bash -c '...'` and `--title "$T"` forms are blocked.

## GitHub

Pull requests must be created through the checked `github` tool, with `repo` set to the pinned `host/owner/repo`.

| Bash command                                                                      | Result  |
| --------------------------------------------------------------------------------- | ------- |
| `gh pr create` or `gh pr new`, with any flags                                     | Blocked |
| `gh agent-task create`, which asks Copilot to open a pull request                 | Blocked |
| `gh api` writing to a repository's `pulls` collection                             | Blocked |
| `gh api graphql` with the `createPullRequest` mutation                            | Blocked |
| `gh pr list`, `gh pr view`, `gh pr checks`                                        | Allowed |
| `gh api` reads, including the `pulls` list, a single pull request or its comments | Allowed |

Text that merely mentions `gh pr create`, such as an `echo` or a commit message, is blocked as well.

## GitLab

OMP's `gitlab` tool (`op: mr_create`) is allowed only when `repo` names the pinned project, as `https://host/group/project` or `host/group/project`. An omitted `repo` is blocked, because glab would pick the project from the checkout. The other operations are left alone.

`glab mr create` (or `glab mr new`) is allowed only when it names the pinned project exactly once, as its full URL.

| Bash command                                                                                           | Result  |
| ------------------------------------------------------------------------------------------------------ | ------- |
| `glab mr create -R https://host/group/project` (or `--repo`, `--repo=`, optional `.git`)               | Allowed |
| `--head` (`-H`) added to an allowed call: it only selects the source project                           | Allowed |
| No `-R`, or `-R` naming another project                                                                | Blocked |
| A bare or host-prefixed path, such as `-R group/project` or `-R host/group/project`                    | Blocked |
| More than one repository flag, including clustered short flags such as `-yR`                           | Blocked |
| A value glab would expand: a variable, command substitution or glob                                    | Blocked |
| `--target-project`, which replaces the target that `-R` sets                                           | Blocked |
| `--recover`, which restores the projects saved by an earlier run                                       | Blocked |
| A subcommand or value the shell rewrites: `glab mr $'create'`, `{create,}`, `--title "$T"`             | Blocked |
| `glab api` writing to a project's `merge_requests` collection, or the `mergeRequestCreate` mutation    | Blocked |
| `glab stack sync`, which opens merge requests, is read like `glab mr create`                           | Checked |
| `glab mr create` with `GITLAB_API_HOST`, `API_PROTOCOL` or `GLAB_API_PROTOCOL` anywhere in the command | Blocked |
| `glab config set` of `api_host`, `api_protocol` or `host`                                              | Blocked |
| `glab mr list`, and `glab api` reads or notes on an existing merge request                             | Allowed |

Bare and host-prefixed paths are refused because glab reads `x/y/project` as `HOST/OWNER/PROJECT` only when `x` is a configured host, and as `GROUP/NAMESPACE/PROJECT` otherwise. A bare path uses the default host, which `GITLAB_HOST` sets. A full URL always keeps its own host. `GITLAB_REPO` applies only when `--repo` is absent, so it cannot redirect an allowed call. `api_host`, set in glab's config or by `GITLAB_API_HOST`, sends every API call for a host, token included, to another server, and `api_protocol` changes the scheme, so both are refused in the command and in `glab config set`.

## Forgejo

tea cannot be pinned to a host from the command line, so pull requests cannot be opened with it. Open them outside the agent, then check them with the read-side actions, which compare the origin with the pinned destination.

| Bash command                                                                                       | Result  |
| -------------------------------------------------------------------------------------------------- | ------- |
| `tea pulls create` (or `tea pull`, `tea pr`, and the `c` alias), with any flags                    | Blocked |
| `tea api` writing to a repository's `pulls` collection, or any `tea api` call holding an expansion | Blocked |
| `tea pr list`, `tea pr 3`, `tea pr checkout`                                                       | Allowed |
| `tea api` reads, and writes elsewhere such as reviews on an existing pull request                  | Allowed |

tea picks the host from a login, not from `--repo`. `--login` (`-l`) names a login stored in tea's config under `$XDG_CONFIG_HOME/tea`, which the command can redirect. Without it, `GITEA_INSTANCE_URL` with `GITEA_TOKEN` or `GH_TOKEN` from the environment wins, then the login whose URL matches the git remote that `--remote` (`-R`) or the configured default names, then the default login. `--repo` (`-r`) is read as a local checkout path when such a directory exists. None of these can be proved from the command, so every creation is refused. `--agit` creates the pull request through `git push`, and is refused with the rest.

## Azure DevOps

`az repos pr create` is allowed only when it names the pinned organization, project and repository, each exactly once. For `repo: org/project/repo`:

| Bash command                                                                                                                              | Result  |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `az repos pr create --organization https://dev.azure.com/org --project project --repository repo`                                         | Allowed |
| The same with `--org`, `-p`, `-r`, `--name=value`, a trailing `/` on the URL, and branch, title or `--detect` flags                       | Allowed |
| A missing `--organization`, `--project` or `--repository`                                                                                 | Blocked |
| A value naming another organization, project or repository, or an organization URL in another form                                        | Blocked |
| More than one flag for the same value, including prefixes such as `--orga`, attached values such as `-pother`, and clusters such as `-yr` | Blocked |
| A value az would expand or read from a file: a variable, command substitution, glob or `@file`                                            | Blocked |
| A subcommand the shell rewrites, such as `az repos pr $'create'` or `{create,}`                                                           | Blocked |
| The `git pr create` and `git repo pr create` aliases installed by `az devops configure --use-git-aliases`                                 | Blocked |
| `az devops invoke` or `az rest` writing to pull requests: a `POST`, `PUT` or `PATCH`, a body, or an expansion                             | Blocked |
| `az repos pr list`, `az repos pr show`, and `az devops invoke` or `az rest` reads                                                         | Allowed |

All three values are required because az fills a missing one from elsewhere. Without `--organization`, az detects the organization, project and repository from the git remote unless `--detect false` is given, and falls back to the defaults set with `az devops configure --defaults`. An explicit organization turns detection off, and explicit values replace the defaults, so `--detect` cannot override an allowed call. argparse keeps the last of repeated flags and accepts unambiguous prefixes of long names, so every flag that could set a value is counted. Project and repository names are compared exactly; names given as IDs are blocked.

Arguments that start with `@`, or values after `=@`, are refused in `az repos pr create`: az replaces them with a file's contents, which could hold more flags. Text inside an argument, such as `--description "cc @alice"`, is not a file. In `az rest` and `az devops invoke`, an `@file` or a word the shell rewrites is treated as possibly naming pull requests, except a file passed as the body (`--body @b.json`, `--in-file`). `az rest` to a host that is not Azure DevOps (`dev.azure.com`, `*.visualstudio.com` or the pinned host) is left alone, so Microsoft Graph and Azure Resource Manager calls are allowed, also when a variable follows a fixed host (`https://management.azure.com/subscriptions/${SUB}/…`). The host is read as a URL parser reads it, so `https://@dev.azure.com/…` and a trailing dot still count as Azure DevOps, and a URL that does not parse is treated as one. Percent-encoding is decoded before looking for `pullrequests`.

## Limits

The hook applies to the host session, so scope it to a specific project. It is not a permission system. It cannot see:

- code run by OMP's `eval` tool (Python or JavaScript) that starts a process or calls an API itself; only its `tool.bash` calls reach the hook. To close this, set `eval: "block"` with `protectPR`, which refuses every `eval` call in the session (default off), or use a token that cannot write pull requests
- a program built at run time when the words that would open a request are built too (`$A $B $C`, `IFS=,; $x`), a `bash -c` string held in a variable, and a script assembled at run time and piped to a shell (`printf 'gh %s create' pr | bash`)
- shell aliases, functions and script files, runners other than `xargs`, `parallel`, `sem`, `find`, `rush` and `xe` or held in a variable, options set in a runner's config file (`~/.parallel/config`), and programs a runner reads from its input: a runner's command that ends at a wrapper (`xargs env`) or a bare `parallel` with no command
- settings made by an earlier command, such as an exported `GITLAB_API_HOST` or glab's config file edited directly
- environment variables or a path that change the program itself, such as `PYTHONPATH` or `AZURE_EXTENSION_DIR` before `az`, or `/tmp/x/az`; these need code the agent wrote, as scripts do
- a GraphQL query read from a file (`gh api graphql -F query=@q.graphql`, or the same with `glab api`), since only a query written in the command is checked for `createPullRequest` or `mergeRequestCreate`
- an API path held in a variable for `gh api` or `glab api`
- API calls made by other clients such as `curl`, later hook rewrites, pushes (including Forgejo AGit pushes to `refs/for/*` and GitLab push options that open a merge request) or other CLIs
