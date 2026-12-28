import { api } from "omp-delivery-core";
import {
  branchName,
  openPulls,
  project,
  positive,
} from "omp-delivery-contracts";
const STATUS_PAGES = 20;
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
  // Gitea and Forgejo compute the combined state from the returned page only,
  // and the server may cap a page below the requested size. Read until a page
  // is empty. More than STATUS_PAGES pages, a page for another commit, or a
  // context seen twice (a status moved between reads) stays "unknown".
  async function statuses(ctx, revision) {
    const states = [];
    const contexts = new Set();
    for (let page = 1; page <= STATUS_PAGES; page++) {
      const status = await get(
        ctx,
        "/commits/" +
          encodeURIComponent(revision) +
          "/status?limit=50&page=" +
          page,
      );
      if (page === 1 && (status.sha !== revision || !status.total_count))
        return "missing";
      if (status.sha !== revision) return "unknown";
      if (status.total_count === 0) break;
      if (!Array.isArray(status.statuses) || !status.statuses.length)
        return "unknown";
      for (const { context } of status.statuses) {
        if (typeof context !== "string" || contexts.has(context))
          return "unknown";
        contexts.add(context);
      }
      states.push(status.state);
      if (page === STATUS_PAGES) return "unknown";
    }
    if (states.includes("failure")) return "failed";
    return states.every((s) => s === "success") ? "passed" : "pending";
  }
  return {
    async pull({ pr }, ctx) {
      const p = await get(ctx, "/pulls/" + positive(pr));
      const revision = p.head.sha;
      return {
        open: p.state === "open",
        revision,
        url: p.html_url,
        base: branchName(p.base?.ref),
        head: branchName(p.head?.ref),
        trunk: branchName(p.base?.repo?.default_branch),
        draft: typeof p.draft === "boolean" ? p.draft : undefined,
        ci: await statuses(ctx, revision),
      };
    },
    async pulls(_, ctx) {
      const items = await get(ctx, "/pulls?state=open&limit=50");
      const list = openPulls(items, 50, (p) => ({
        number: p.number,
        base: branchName(p.base?.ref),
        head: branchName(p.head?.ref),
        draft: typeof p.draft === "boolean" ? p.draft : undefined,
        revision: p.head?.sha,
        sameRepo:
          !!p.head?.repo?.full_name &&
          p.head.repo.full_name === p.base?.repo?.full_name,
      }));
      return {
        ...list,
        trunk: c.trunk
          ? undefined
          : branchName(items[0]?.base?.repo?.default_branch),
      };
    },
    reviews: ({ pr }, ctx) => get(ctx, "/pulls/" + positive(pr) + "/reviews"),
    releases: (_, ctx) => get(ctx, "/releases?limit=10"),
  };
}
