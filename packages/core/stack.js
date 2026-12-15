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
  // One entry per number, in case a forge lists a pull request twice.
  const own = [
    ...new Map(
      pulls
        .filter((p) => p.sameRepo && p.base && p.head)
        .map((p) => [p.number, p]),
    ).values(),
  ];
  const notes = [];
  if (truncated)
    notes.push("Only the first page of open pull requests was read");
  if (!pulls.length) notes.push("There are no open pull requests");
  else if (!trunk)
    notes.push("Trunk is unknown; set trunk in the configuration");
  const heads = (branch) => own.filter((p) => p.head === branch);
  const children = (p) => own.filter((q) => q.base === p.head && q !== p);

  let matched;
  if (changes) {
    // A JJ stack, bottom first: match each change's bookmarks to PR heads.
    matched = changes.map((change) => {
      const prs = (change.bookmarks ?? []).flatMap(heads);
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
    "Pull request " +
      pr +
      " is not an open pull request from this repository" +
      (truncated
        ? ", or is past the first page of open pull requests that was read"
        : ""),
  );
  const chain = [start];
  for (let cur = start; trunk && cur.base !== trunk; ) {
    const all = heads(cur.base);
    const below = all.filter((p) => !chain.includes(p));
    if (below.length !== 1) {
      notes.push(
        below.length
          ? "More than one open pull request has head " + cur.base
          : all.length
            ? cur.base === cur.head
              ? "#" + cur.number + " has the same base and head branch"
              : "Branch " +
                cur.base +
                " under #" +
                cur.number +
                " forms a cycle"
            : "Branch " +
              cur.base +
              " under #" +
              cur.number +
              " has no open pull request" +
              (truncated ? " in the first page read" : ""),
      );
      break;
    }
    chain.unshift((cur = below[0]));
  }
  // A pull request lower in the stack with other pull requests on top is
  // likely a long-lived branch (a release or develop branch), not a link of
  // this stack: say so rather than plan around it silently.
  for (const p of chain.slice(0, chain.indexOf(start))) {
    const others = children(p).filter((q) => !chain.includes(q));
    if (others.length)
      notes.push(
        "#" +
          p.number +
          " (" +
          p.head +
          ") also has " +
          others.map((q) => "#" + q.number).join(", ") +
          " on top; if " +
          p.head +
          " is a long-lived branch, it is not part of this stack",
      );
  }
  for (let cur = start; ; ) {
    if (cur.head === trunk) {
      notes.push(
        "#" +
          cur.number +
          " merges trunk into " +
          cur.base +
          "; nothing stacks on it",
      );
      break;
    }
    if (heads(cur.head).length > 1) {
      notes.push("More than one open pull request has head " + cur.head);
      break;
    }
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
  if (next?.draft) notes.push("#" + next.number + " is a draft");
  return {
    trunk,
    stack: chain.map(row),
    next: next ? next.number : null,
    // After `next` merges, the pull requests on top of it must target trunk.
    // A pull request whose head is trunk (a backport) is never retargeted
    // to trunk: it would merge trunk into itself.
    retarget:
      next && next.head !== trunk
        ? children(next)
            .filter((p) => p.head !== trunk)
            .map((p) => ({ pr: p.number, from: p.base, to: trunk }))
        : [],
    ...(matched ? { changes: matched } : {}),
    notes,
  };
}
