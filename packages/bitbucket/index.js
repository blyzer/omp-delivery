import { api } from "omp-delivery-core";
import {
  branchName,
  check,
  ci,
  cursor,
  needsTrunk,
  openPulls,
  optional,
  project,
  positive,
} from "omp-delivery-contracts";
const STATUS_PAGES = 10;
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
  // Read every commit status page by number, building each URL here rather
  // than following `next`. Anything incomplete stays "unknown": more than
  // STATUS_PAGES pages, a total that disagrees with what was collected, or
  // a status key seen twice. A status that moves between pages while they
  // are read (an update can reorder them) pushes another one across the
  // page boundary, so a skipped status shows up as a repeated key.
  async function statuses(ctx, revision) {
    const states = [];
    const keys = new Set();
    for (let page = 1; page <= STATUS_PAGES; page++) {
      const checks = await get(
        ctx,
        "/commit/" +
          encodeURIComponent(revision) +
          "/statuses?pagelen=100&page=" +
          page,
      );
      states.push(...checks.values.map((x) => x.state.toLowerCase()));
      if (checks.next || page > 1)
        for (const { key } of checks.values) {
          if (typeof key !== "string" || keys.has(key)) return "unknown";
          keys.add(key);
        }
      if (checks.next) continue;
      if (checks.size !== undefined && checks.size !== states.length)
        return "unknown";
      return ci(states);
    }
    return "unknown";
  }
  // Pull requests carry an abbreviated head hash; evidence is bound to the
  // full one, so ask for the commit and accept only the same commit in full.
  async function full(ctx, hash) {
    if (/^[0-9a-f]{40}$/.test(hash)) return hash;
    const commit = await get(ctx, "/commit/" + encodeURIComponent(hash));
    check(
      /^[0-9a-f]{40}$/.test(commit.hash) && commit.hash.startsWith(hash),
      "Bitbucket did not return the full commit hash",
    );
    return commit.hash;
  }
  return {
    async pull({ pr }, ctx) {
      const p = await get(ctx, "/pullrequests/" + positive(pr));
      const revision = await full(ctx, p.source.commit.hash);
      const repo = needsTrunk(c)
        ? await optional(ctx, () => get(ctx, ""))
        : undefined;
      return {
        base: branchName(p.destination?.branch?.name),
        head: branchName(p.source?.branch?.name),
        trunk: branchName(repo?.mainbranch?.name),
        open: p.state === "OPEN",
        revision,
        url: p.links.html.href,
        draft: typeof p.draft === "boolean" ? p.draft : undefined,
        ci: await statuses(ctx, revision),
      };
    },
    // Assumed, not documented in Bitbucket's API spec: activity pages with
    // an opaque `ctx` token in `next`. The
    // caller passes that token back as `cursor`; the URL is always rebuilt
    // here from the pinned repository, never taken from the response.
    activity: ({ pr, page = 1, cursor: token }, ctx) =>
      get(
        ctx,
        "/pullrequests/" +
          positive(pr) +
          "/activity?pagelen=30&" +
          (token === undefined
            ? "page=" + positive(page)
            : "ctx=" + encodeURIComponent(cursor(token))),
      ),
    async pulls(_, ctx) {
      const page = await get(ctx, "/pullrequests?state=OPEN&pagelen=50");
      const repo = c.trunk
        ? undefined
        : await optional(ctx, () => get(ctx, ""));
      return {
        ...openPulls(
          page.values,
          50,
          (p) => ({
            number: p.id,
            base: branchName(p.destination?.branch?.name),
            head: branchName(p.source?.branch?.name),
            draft: typeof p.draft === "boolean" ? p.draft : undefined,
            revision: p.source?.commit?.hash,
            sameRepo:
              !!p.source?.repository?.full_name &&
              p.source.repository.full_name ===
                p.destination?.repository?.full_name,
          }),
          !!page.next,
        ),
        trunk: branchName(repo?.mainbranch?.name),
      };
    },
    pipelines: (_, ctx) => get(ctx, "/pipelines/?pagelen=20"),
    restrictions: (_, ctx) => get(ctx, "/branch-restrictions"),
  };
}
