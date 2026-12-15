# Versioning

OMP's commit tool writes conventional commit messages and can fill a CHANGELOG's Unreleased section. It does not work out the next version. The Git `version` action does that, read-only: it never creates a tag, edits a file or publishes.

```json
{ "root": "/absolute/path/to/repo", "actions": ["version"] }
```

## What it reads

1. **The current version:** the highest `vX.Y.Z` tag reachable from `HEAD`. Tags on other branches, pre-release tags (`v1.0.0-rc.1`) and other names are ignored. Set `versioning.tagPrefix` for another prefix, or `""` for bare `X.Y.Z` tags.
2. **The commits since that tag,** merges excluded, read by subject as [conventional commits](https://www.conventionalcommits.org/):

   | Commit                                  | Level |
   | --------------------------------------- | ----- |
   | `type!:` or a `BREAKING CHANGE:` footer | major |
   | `feat:`                                 | minor |
   | `fix:`, `perf:`                         | patch |
   | anything else                           | none  |

   The highest level wins. While the major version is 0, a breaking change raises the minor version, as most 0.x projects do. At most 2000 commits are read; `truncated` says when there were more.

3. **`CHANGELOG.md` at the repository root:** whether it has an `## Unreleased` section (also `## [Unreleased]`, a linked `## [Unreleased](...)` or `## [Unreleased][]`), and how many top-level `-` or `*` entries it holds. Nested bullets, rules, HTML comments and fenced code are not counted. `changelog` is `null` when the file is missing.

A breaking-change footer is found anywhere in the message body. Bodies are not read in full, so long release notes cannot overflow the output limit. Git's column and signature settings are turned off for these reads.

With no version tag yet, or no commit at all, `next` is `versioning.initialVersion` (default `0.1.0`) and `bump` is `initial`.

## Result

```json
{
  "tag": "v1.2.3",
  "current": "1.2.3",
  "next": "1.3.0",
  "bump": "minor",
  "commits": { "total": 4, "breaking": 0, "features": 1, "fixes": 2 },
  "truncated": false,
  "changelog": { "path": "/repo/CHANGELOG.md", "section": true, "entries": 3 }
}
```

`bump` is `major`, `minor`, `patch`, `none` or `initial`. A pipeline can refuse to release when `bump` is `none` or when `changelog.entries` is 0, then tag `v` + `next` itself.

## Limits

- Git only. A JJ checkout colocated with Git can use a Git configuration for this action.
- A shallow clone may lack the tags; fetch them first (`git fetch --tags`).
- The route can be pinned like other Git operations (`routes.git.version`: `sdk`, `mcp`, `cli` or `disabled`). It runs the `git` CLI unless an SDK or MCP provider supplies `version`.
