import { api } from "omp-delivery-core";
import {
  branch,
  check,
  ci,
  needsTrunk,
  openPulls,
  optional,
  project,
  positive,
} from "omp-delivery-contracts";
export function route() {
  return { route: "https" };
}
export function create(c) {
  const [org, team, repo, ...extra] = project(c.repo).split("/");
  check(
    repo && !extra.length && (!c.host || c.host === "dev.azure.com"),
    "Expected dev.azure.com org/project/repo",
  );
  const get = (ctx, p) =>
    api(
      "https://dev.azure.com",
      c.tokenEnv,
      ctx,
      "Basic",
    )(
      "/" +
        org +
        "/" +
        team +
        "/_apis/git/repositories/" +
        repo +
        p +
        (p.includes("?") ? "&" : "?") +
        "api-version=7.1",
    );
  return {
    async pull({ pr }, ctx) {
      const p = await get(ctx, "/pullrequests/" + positive(pr));
      const revision = p.lastMergeSourceCommit.commitId;
      const checks = await get(
        ctx,
        // Without latestOnly, a failure stays listed after a passing re-run.
        "/commits/" +
          encodeURIComponent(revision) +
          "/statuses?latestOnly=true",
      );
      const repo = needsTrunk(c)
        ? await optional(ctx, () => get(ctx, ""))
        : undefined;
      return {
        base: branch(p.targetRefName),
        head: branch(p.sourceRefName),
        trunk: branch(repo?.defaultBranch),
        open: p.status === "active",
        revision,
        url: p.url,
        draft: p.isDraft,
        ci: ci(checks.value.map((x) => x.state)),
      };
    },
    async pulls(_, ctx) {
      const page = await get(
        ctx,
        "/pullrequests?searchCriteria.status=active&$top=100",
      );
      const repo = c.trunk
        ? undefined
        : await optional(ctx, () => get(ctx, ""));
      return {
        ...openPulls(page.value, 100, (p) => ({
          number: p.pullRequestId,
          base: branch(p.targetRefName),
          head: branch(p.sourceRefName),
          draft: p.isDraft,
          revision: p.lastMergeSourceCommit?.commitId,
          sameRepo: !p.forkSource,
        })),
        trunk: branch(repo?.defaultBranch),
      };
    },
    reviewers: ({ pr }, ctx) =>
      get(ctx, "/pullrequests/" + positive(pr) + "/reviewers"),
    // Azure returns every thread of the pull request in one response.
    threads: ({ pr }, ctx) =>
      get(ctx, "/pullrequests/" + positive(pr) + "/threads"),
  };
}
