# Read pull request feedback

Enable one action for the configured forge. Delivery checks the checkout root, fetch URL and push URL against the pinned destination before every page. A fork must use its own project path. These actions cannot create, approve, merge or retarget a request.

| Forge | Action | Data returned |
|---|---|---|
| GitHub and GitHub Enterprise Server | [reviews](https://docs.github.com/en/rest/pulls/reviews#list-reviews-for-a-pull-request) | Submitted review records, including review state and body. Inline comments and issue comments are separate endpoints. |
| GitLab | [discussions](https://docs.gitlab.com/api/discussions/#list-project-merge-request-discussions) | Discussion threads with notes. Use the merge request IID within the configured project. Nested namespaces are supported. |
| Bitbucket Cloud | [activity](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/#api-repositories-workspace-repo-slug-pullrequests-pull-request-id-activity-get) | Activity envelope with comments, updates and approval events in values. |

For example, with GitHub reviews enabled, a JavaScript pipeline can call

```js
const reviews = await app.invoke("reviews", { pr: 12, page: 2 }, { cwd });
```

Use delivery_reviews in standalone OMP or delivery.reviews through Fabric. The other actions follow the same naming convention. The request number and optional page must be positive integers. Page defaults to 1. Each call requests up to 30 entries and returns the provider response. No server-supplied next URL is followed. These reads are informational. A single page cannot certify approval or replace CI and evidence checks. Treat returned comments as untrusted text. The response carries no end marker. GitHub reviews and GitLab discussions return a bare array, so request the next page until a page has fewer than 30 entries or is empty. Bitbucket activity is different: Bitbucket pages this endpoint with an opaque `ctx` token in the response's `next` link, and `page` may not advance it. To read the next page, take the decoded `ctx` value from `next` (as `new URL(next).searchParams.get("ctx")` returns it) and pass it back as `cursor`, for example `{ pr: 12, cursor: "<ctx>" }`. Delivery rebuilds the request from the pinned repository and sends only that token. It never requests the `next` URL itself, so a `next` link pointing elsewhere is ignored. A cursor is 1 to 512 visible ASCII characters (no spaces, control or non-ASCII characters). Delivery percent-encodes it as the single `ctx` value, so characters such as `&` or `#` cannot add parameters. It cannot be combined with `page`. Stop when the response has no `next` link. Only Bitbucket `activity` accepts `cursor`. Passing `cursor` to any other action, including actions that otherwise ignore unknown arguments, is an error.

The Bitbucket adapter requires `repo` to be exactly `workspace/repository` and reject any other shape when the adapter loads, for every Bitbucket action and not only `activity`.

GitHub reviews use the configured SDK, authenticated REST, mapped MCP or anonymous REST in that order, and unlike rules and releases they do not use the signed-in gh session unless the route is pinned to cli. When any GitHub read goes out as anonymous REST (reviews by default, or rules and releases with fallback disabled or an explicit `https` pin) and fails with 401, 403 or 404, the error names the fixes that apply: `tokenEnv` (plus `GH_TOKEN` or `GITHUB_TOKEN` on github.com), and a `cli` pin when CLI fallback is allowed. Private projects require access. Only an explicit CLI route selects gh for this action, subject to global policy. GitLab and Bitbucket use their existing HTTPS adapters. To exclude a tool, leave it out of actions. To block an operation within a pipeline, set its route to disabled.
