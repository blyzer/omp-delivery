import { api } from "omp-delivery-core";
import {
  branchName,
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
  const get = (ctx, p) =>
    api(
      "https://" + (c.host ?? "gitlab.com"),
      c.tokenEnv,
      ctx,
    )("/api/v4/projects/" + encodeURIComponent(project(c.repo)) + p);
  return {
    async pull({ pr }, ctx) {
      const mr = await get(ctx, "/merge_requests/" + positive(pr));
      const pipe = mr.head_pipeline;
      // A failed approvals read leaves approval unknown, which the readiness
      // check reports as approval-unknown rather than a CI problem.
      const approvals = c.readinessChecks?.includes("approval")
        ? await optional(ctx, () =>
            get(ctx, "/merge_requests/" + positive(pr) + "/approvals"),
          )
        : undefined;
      const repo = needsTrunk(c)
        ? await optional(ctx, () => get(ctx, ""))
        : undefined;
      return {
        base: branchName(mr.target_branch),
        head: branchName(mr.source_branch),
        trunk: branchName(repo?.default_branch),
        approved:
          typeof approvals?.approved === "boolean"
            ? approvals.approved
            : undefined,
        open: mr.state === "opened",
        revision: mr.sha,
        url: mr.web_url,
        draft: mr.draft,
        ci:
          pipe?.sha !== mr.sha
            ? "missing"
            : pipe.status === "success"
              ? "passed"
              : ["failed", "canceled"].includes(pipe.status)
                ? "failed"
                : "pending",
      };
    },
    async pulls(_, ctx) {
      const items = await get(
        ctx,
        "/merge_requests?state=opened&per_page=100&order_by=created_at",
      );
      const repo = c.trunk
        ? undefined
        : await optional(ctx, () => get(ctx, ""));
      return {
        ...openPulls(items, 100, (mr) => ({
          number: mr.iid,
          base: branchName(mr.target_branch),
          head: branchName(mr.source_branch),
          draft: mr.draft,
          revision: mr.sha,
          sameRepo:
            mr.source_project_id !== undefined &&
            mr.source_project_id === mr.target_project_id,
        })),
        trunk: branchName(repo?.default_branch),
      };
    },
    discussions: ({ pr, page = 1 }, ctx) =>
      get(
        ctx,
        "/merge_requests/" +
          positive(pr) +
          "/discussions?per_page=30&page=" +
          positive(page),
      ),
    approvals: ({ pr }, ctx) =>
      get(ctx, "/merge_requests/" + positive(pr) + "/approvals"),
    pipelines: (_, ctx) => get(ctx, "/pipelines?per_page=20"),
  };
}
