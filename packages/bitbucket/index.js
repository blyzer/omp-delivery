import { api } from "omp-delivery-core";
import { check, ci, project, positive } from "omp-delivery-contracts";
export function route() {
  return { route: "https" };
}
export function create(c) {
  check(!c.host || c.host === "bitbucket.org", "Bitbucket Cloud only");
  check(
    project(c.repo).split("/").length === 2,
    "Expected workspace/repository",
  );
  const get = (ctx, p) =>
    api(
      "https://api.bitbucket.org",
      c.tokenEnv,
      ctx,
    )("/2.0/repositories/" + project(c.repo) + p);
  return {
    async pull({ pr }, ctx) {
      const p = await get(ctx, "/pullrequests/" + positive(pr));
      const revision = p.source.commit.hash;
      const checks = await get(
        ctx,
        "/commit/" + encodeURIComponent(revision) + "/statuses?pagelen=100",
      );
      return {
        open: p.state === "OPEN",
        revision,
        url: p.links.html.href,
        ci: checks.next
          ? "unknown"
          : ci(checks.values.map((x) => x.state.toLowerCase())),
      };
    },
    activity: ({ pr, page = 1 }, ctx) =>
      get(
        ctx,
        "/pullrequests/" +
          positive(pr) +
          "/activity?pagelen=30&page=" +
          positive(page),
      ),
    pipelines: (_, ctx) => get(ctx, "/pipelines/?pagelen=20"),
    restrictions: (_, ctx) => get(ctx, "/branch-restrictions"),
  };
}
