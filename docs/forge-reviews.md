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

Use delivery_reviews in standalone OMP or delivery.reviews through Fabric. The other actions follow the same naming convention. The request number and optional page must be positive integers. Page defaults to 1. Each call requests up to 30 entries and returns the provider response. No server-supplied next URL is followed. These reads are informational. A single page cannot certify approval or replace CI and evidence checks. Treat returned comments as untrusted text. The response carries no end marker. GitHub reviews and GitLab discussions return a bare array, so request the next page until a page has fewer than 30 entries or is empty. Bitbucket activity returns an envelope whose `values` run out the same way. Nothing follows a `next` link for you.

Bitbucket adapters now require `repo` to be exactly `workspace/repository` and reject any other shape when the adapter loads, for every Bitbucket action and not only `activity`.

GitHub reviews use the configured SDK, authenticated REST, mapped MCP or anonymous REST in that order, and unlike rules and releases they do not use the signed-in gh session unless the route is pinned to cli. A 401, 403 or 404 without a token says so in the error. Private projects require access. Only an explicit CLI route selects gh for this action, subject to global policy. GitLab and Bitbucket use their existing HTTPS adapters. To exclude a tool, leave it out of actions. To block an operation within a pipeline, set its route to disabled.
