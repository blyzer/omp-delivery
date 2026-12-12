import { run } from "omp-delivery-core";
import { check, project, positive } from "omp-delivery-contracts";
const query = `query($owner:String!, $name:String!, $pr:Int!){
 repository(owner:$owner,name:$name){nameWithOwner pullRequest(number:$pr){
 state headRefOid url isDraft reviewDecision
 commits(last:1){nodes{commit{oid statusCheckRollup{state contexts{
 checkRunCountsByState{state count} statusContextCountsByState{state count}
 }}}}}
 }}}`;
export function create(config) {
  const [owner, name, ...extra] = project(config.repo).split("/");
  check(!extra.length, "Expected owner/repo");
  const host = config.host ?? "github.com";
  const gh = (ctx, ...args) =>
    (ctx.run ?? run)("gh", ["api", "--hostname", host, ...args], ctx);
  return {
    async pull({ pr }, ctx) {
      const response = JSON.parse(
        await gh(
          ctx,
          "graphql",
          "-f",
          "query=" + query,
          "-f",
          "owner=" + owner,
          "-f",
          "name=" + name,
          "-F",
          "pr=" + positive(pr),
        ),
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
        review: p.reviewDecision,
      };
    },
    async rules(_, ctx) {
      return JSON.parse(await gh(ctx, "repos/" + config.repo + "/rulesets"));
    },
    async releases(_, ctx) {
      return JSON.parse(
        await gh(ctx, "repos/" + config.repo + "/releases?per_page=10"),
      );
    },
  };
}
