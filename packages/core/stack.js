// Merge order for a stack of pull requests: a PR whose base is another open
// PR's head branch sits on top of it. Only PRs from the pinned repository
// itself can chain, since a fork's branch names belong to the fork.
import { check } from "omp-delivery-contracts";

const row = (p) => ({
  pr: p.number,
  base: p.base,
  head: p.head,
  draft: p.draft,
  revision: p.revision,
});

export function stackPlan({ pulls, trunk, truncated = false, pr, changes }) {
  const own = pulls.filter((p) => p.sameRepo && p.base && p.head);
  const notes = [];
  if (truncated)
    notes.push("Only the first page of open pull requests was read");
  if (!trunk) notes.push("Trunk is unknown; set trunk in the configuration");
  const heads = (branch) => own.filter((p) => p.head === branch);
  const children = (p) => own.filter((q) => q.base === p.head && q !== p);

  let matched;
  if (changes) {
    // A JJ stack, bottom first: match each change's bookmarks to PR heads.
    matched = changes.map((change) => {
      const prs = change.bookmarks.flatMap(heads);
      if (prs.length > 1)
        notes.push(
          "Change " + change.changeId + " has more than one open pull request",
        );
      return { ...change, pr: prs.length === 1 ? prs[0].number : null };
    });
    pr = matched.findLast((change) => change.pr !== null)?.pr;
    if (pr === undefined)
      return {
        trunk,
        stack: [],
        next: null,
        retarget: [],
        changes: matched,
        notes,
      };
  }

  const start = own.find((p) => p.number === pr);
  check(
    start,
    "Pull request " + pr + " is not an open pull request from this repository",
  );
  const chain = [start];
  for (let cur = start; trunk && cur.base !== trunk; ) {
    const below = heads(cur.base).filter((p) => !chain.includes(p));
    if (below.length !== 1) {
      notes.push(
        below.length
          ? "More than one open pull request has head " + cur.base
          : "Branch " +
              cur.base +
              " under #" +
              cur.number +
              " has no open pull request",
      );
      break;
    }
    chain.unshift((cur = below[0]));
  }
  for (let cur = start; ; ) {
    const above = children(cur).filter((p) => !chain.includes(p));
    if (above.length !== 1) {
      if (above.length > 1)
        notes.push(
          "#" +
            cur.number +
            " has more than one pull request on top: " +
            above.map((p) => "#" + p.number).join(", "),
        );
      break;
    }
    chain.push((cur = above[0]));
  }
  const bottom = chain[0];
  const next = trunk && bottom.base === trunk ? bottom : null;
  return {
    trunk,
    stack: chain.map(row),
    next: next ? next.number : null,
    // After `next` merges, the pull requests on top of it must target trunk.
    retarget: next
      ? children(next).map((p) => ({ pr: p.number, from: p.base, to: trunk }))
      : [],
    ...(matched ? { changes: matched } : {}),
    notes,
  };
}
