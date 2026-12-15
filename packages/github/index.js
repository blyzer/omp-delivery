import { run, api, bindMcp } from "omp-delivery-core";
import {
  branchName,
  check,
  openPulls,
  project,
  positive,
  endpoint,
} from "omp-delivery-contracts";
const query = `query($owner:String!, $name:String!, $pr:Int!){
 repository(owner:$owner,name:$name){nameWithOwner defaultBranchRef{name} pullRequest(number:$pr){
 state headRefOid url isDraft reviewDecision baseRefName headRefName
 commits(last:1){nodes{commit{oid statusCheckRollup{state contexts{
 checkRunCountsByState{state count} statusContextCountsByState{state count}
 }}}}}
 }}}`;
export function fromMcp(client, tools) {
  return bindMcp(
    client,
    tools,
    ["pull", "pulls", "rules", "releases", "reviews"],
    "GitHub",
  );
}
export function route(config, op) {
  const cliAllowed =
    config.cliFallback === undefined || config.cliFallback === true;
  const pin = config.routes?.github?.[op];
  if (pin === "disabled") return { route: pin };
  if (pin === "sdk" || pin === "mcp")
    return { route: typeof config[pin]?.[op] === "function" ? pin : "missing" };
  if (pin === "cli") return { route: cliAllowed ? "cli" : "missing" };
  if (pin !== undefined && pin !== "https") return { route: "missing" };
  const tokenEnv =
    config.tokenEnv ??
    ((config.host ?? "github.com") === "github.com"
      ? ["GH_TOKEN", "GITHUB_TOKEN"].find((key) => process.env[key])
      : undefined);
  if (!pin && config.sdk?.[op]) return { route: "sdk" };
  if (tokenEnv)
    return {
      route: process.env[tokenEnv] ? "https" : "missing-token",
      tokenEnv,
    };
  if (pin === "https") return { route: op === "pull" ? "missing" : "https" };
  if (config.mcp?.[op]) return { route: "mcp" };
  if (op === "reviews") return { route: "https" };
  if (cliAllowed) return { route: "cli" };
  return { route: op === "pull" ? "missing" : "https" };
}

export const supportsRoutes = true;
export function create(config) {
  const [owner, name, ...extra] = project(config.repo).split("/");
  check(!extra.length, "Expected owner/repo");
  const host = config.host ?? "github.com";
  endpoint(host, config.repo);
  const cloud = host === "github.com";
  const base = cloud
    ? "https://api.github.com/"
    : "https://" + host + "/api/v3/";

  async function request(op, ctx, path, payload) {
    ctx.signal?.throwIfAborted();
    const { route: selected, tokenEnv } = route(config, op);
    if (selected === "sdk" || selected === "mcp")
      return config[selected][op]({
        cwd: ctx.cwd,
        signal: ctx.signal,
        host,
        repo: config.repo,
        path,
        payload,
      });
    if (selected === "https" || selected === "missing-token") {
      if (tokenEnv)
        check(process.env[tokenEnv], "Missing configured GitHub token");
      try {
        return await api(base, tokenEnv, ctx)(path, payload);
      } catch (error) {
        // Anonymous REST cannot see private resources. Name the ways out
        // that would actually work for this host and CLI policy.
        if (!tokenEnv && /Provider HTTP (401|403|404)/.test(error?.message)) {
          const fixes = [
            cloud ? "set tokenEnv, GH_TOKEN or GITHUB_TOKEN" : "set tokenEnv",
          ];
          if (config.cliFallback !== false)
            fixes.push("pin routes.github." + op + " to cli");
          throw new Error(
            error.message +
              ". GitHub " +
              op +
              " used anonymous REST without a token. To read private resources, " +
              fixes.join(" or ") +
              ".",
            { cause: error },
          );
        }
        throw error;
      }
    }
    check(selected === "cli", "Missing GitHub capability: " + op);
    const args = payload
      ? [
          "graphql",
          "-f",
          "query=" + query,
          "-f",
          "owner=" + owner,
          "-f",
          "name=" + name,
          "-F",
          "pr=" + payload.variables.pr,
        ]
      : [path];
    return JSON.parse(
      await (ctx.run ?? run)("gh", ["api", "--hostname", host, ...args], ctx),
    );
  }
  return {
    async pull({ pr }, ctx) {
      const response = await request(
        "pull",
        ctx,
        cloud ? "graphql" : "/api/graphql",
        { query, variables: { owner, name, pr: positive(pr) } },
      );
      const repo = response.data?.repository;
      check(
        !response.errors &&
          repo?.nameWithOwner.toLowerCase() === config.repo.toLowerCase(),
        "Unexpected GitHub repository",
      );
      const p = repo.pullRequest;
      const commit = p.commits.nodes[0]?.commit;
      check(
        commit?.oid && commit.oid === p.headRefOid,
        "Inconsistent GitHub head",
      );
      const roll = commit.statusCheckRollup;
      const success =
        roll &&
        [
          ...roll.contexts.checkRunCountsByState,
          ...roll.contexts.statusContextCountsByState,
        ].some((x) => x.state === "SUCCESS" && x.count > 0);
      const ci =
        roll?.state === "SUCCESS"
          ? success
            ? "passed"
            : "missing"
          : ["FAILURE", "ERROR"].includes(roll?.state)
            ? "failed"
            : roll
              ? "pending"
              : "missing";
      return {
        open: p.state === "OPEN",
        revision: commit.oid,
        ci,
        url: p.url,
        draft: p.isDraft,
        base: branchName(p.baseRefName),
        head: branchName(p.headRefName),
        trunk: branchName(repo.defaultBranchRef?.name),
        review: p.reviewDecision,
        // reviewDecision is null when the branch rules require no review,
        // so approval cannot be told from it then.
        approved:
          p.reviewDecision === "APPROVED"
            ? true
            : p.reviewDecision
              ? false
              : undefined,
      };
    },
    async reviews({ pr, page = 1 }, ctx) {
      return request(
        "reviews",
        ctx,
        "repos/" +
          config.repo +
          "/pulls/" +
          positive(pr) +
          "/reviews?per_page=30&page=" +
          positive(page),
      );
    },
    async pulls(_, ctx) {
      const items = await request(
        "pulls",
        ctx,
        "repos/" + config.repo + "/pulls?state=open&per_page=100",
      );
      const repo = config.repo.toLowerCase();
      return {
        ...openPulls(items, 100, (p) => ({
          number: p.number,
          base: branchName(p.base?.ref),
          head: branchName(p.head?.ref),
          draft: p.draft,
          revision: p.head?.sha,
          sameRepo: p.head?.repo?.full_name?.toLowerCase() === repo,
        })),
        trunk: config.trunk
          ? undefined
          : branchName(items[0]?.base?.repo?.default_branch),
      };
    },
    async rules(_, ctx) {
      return request("rules", ctx, "repos/" + config.repo + "/rulesets");
    },
    async releases(_, ctx) {
      return request(
        "releases",
        ctx,
        "repos/" + config.repo + "/releases?per_page=10",
      );
    },
  };
}
