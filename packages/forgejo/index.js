import { api } from "omp-delivery-core";
import { branchName, project, positive } from "omp-delivery-contracts";
export function route() {
  return { route: "https" };
}
export function create(c) {
  const get = (ctx, p) =>
    api(
      "https://" + (c.host ?? "codeberg.org"),
      c.tokenEnv,
      ctx,
      "token",
    )("/api/v1/repos/" + project(c.repo) + p);
  return {
    async pull({ pr }, ctx) {
      const p = await get(ctx, "/pulls/" + positive(pr));
      const revision = p.head.sha;
      const status = await get(
        ctx,
        "/commits/" + encodeURIComponent(revision) + "/status",
      );
      return {
        open: p.state === "open",
        revision,
        url: p.html_url,
        base: branchName(p.base?.ref),
        head: branchName(p.head?.ref),
        trunk: branchName(p.base?.repo?.default_branch),
        draft: typeof p.draft === "boolean" ? p.draft : undefined,
        ci:
          status.sha !== revision || !status.total_count
            ? "missing"
            : status.state === "success"
              ? "passed"
              : status.state === "failure"
                ? "failed"
                : "pending",
      };
    },
    reviews: ({ pr }, ctx) => get(ctx, "/pulls/" + positive(pr) + "/reviews"),
    releases: (_, ctx) => get(ctx, "/releases?limit=10"),
  };
}
