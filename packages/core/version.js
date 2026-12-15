// Read-only release planning: the latest version tag reachable from HEAD,
// the conventional commits since it, and the next version they call for.
// Nothing here creates a tag, edits a file or publishes.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { check } from "omp-delivery-contracts";

const LIMIT = 2000;

// "v1.2.3" -> [1, 2, 3]. Pre-release and build tags are not release points.
export function parseTag(name, prefix) {
  if (!name.startsWith(prefix)) return null;
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(
    name.slice(prefix.length),
  );
  return m ? m.slice(1).map(Number) : null;
}
const newer = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// The release level a conventional commit asks for, or null.
export function classify(subject, body = "") {
  const m = /^(\w+)(?:\([^)]*\))?(!)?:\s/.exec(subject);
  if (m?.[2] || /^BREAKING[ -]CHANGE:\s/m.test(body)) return "major";
  if (!m) return null;
  const type = m[1].toLowerCase();
  if (type === "feat") return "minor";
  if (type === "fix" || type === "perf") return "patch";
  return null;
}

// While the major version is 0, a breaking change raises the minor version,
// as most 0.x projects do; semver itself makes no promise below 1.0.0.
export function plan(current, levels) {
  const count = (level) => levels.filter((x) => x === level).length;
  const commits = {
    total: levels.length,
    breaking: count("major"),
    features: count("minor"),
    fixes: count("patch"),
  };
  let bump = commits.breaking
    ? "major"
    : commits.features
      ? "minor"
      : commits.fixes
        ? "patch"
        : "none";
  if (bump === "major" && current[0] === 0) bump = "minor";
  const [maj, min, pat] = current;
  const next =
    bump === "major"
      ? [maj + 1, 0, 0]
      : bump === "minor"
        ? [maj, min + 1, 0]
        : bump === "patch"
          ? [maj, min, pat + 1]
          : current;
  return { bump, next: next.join("."), commits };
}

// Whether CHANGELOG.md has an Unreleased section, and how many top-level
// entries ("- " or "* " at the start of a line) it holds. Headings may link
// ("## [Unreleased](...)" or "## [Unreleased][]"); fenced code, HTML
// comments, nested bullets and rules ("* * *") are not entries.
export function unreleased(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const heading = /^#{1,2}\s+\[?unreleased\]?(?:\(.*\)|\[\])?\s*$/i;
  const start = lines.findIndex((x) => heading.test(x));
  if (start < 0) return { section: false, entries: 0 };
  let entries = 0;
  let fenced = false;
  let comment = false;
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (comment || /^\s*<!--/.test(line)) {
      comment = !line.includes("-->");
      continue;
    }
    if (/^#{1,2}\s/.test(line)) break;
    if (/^[-*]\s+\S/.test(line) && !/^([-*])(\s*\1){2,}\s*$/.test(line))
      entries++;
  }
  return { section: true, entries };
}

export async function readVersion(git, ctx, options = {}) {
  const prefix = options.tagPrefix ?? "v";
  // Ignore user settings that change what these commands print: columns,
  // signature checks and pagers would otherwise mix into the output.
  const read = (...args) =>
    git(ctx, "-c", "log.showSignature=false", "-c", "column.ui=never", ...args);
  // A repository with no commit yet has no history to plan from.
  let born = true;
  try {
    await read("rev-parse", "--verify", "--quiet", "HEAD^{commit}");
  } catch {
    ctx.signal?.throwIfAborted();
    born = false;
  }
  const tags = born
    ? (
        await read(
          "for-each-ref",
          "--merged=HEAD",
          "--format=%(refname:strip=2)",
          "refs/tags/",
        )
      )
        .split("\n")
        .map((name) => ({ name, version: parseTag(name, prefix) }))
        .filter((x) => x.version)
        .sort((a, b) => newer(b.version, a.version))
    : [];
  const latest = tags[0];
  const range = latest ? "refs/tags/" + latest.name + "..HEAD" : "HEAD";
  // One line per commit: its hash and subject (%s never holds a newline).
  // Bodies are not read in full, so large release notes cannot overflow the
  // output limit; commits with a breaking-change footer are found by grep.
  const log = (...extra) =>
    born
      ? read(
          "log",
          "--no-merges",
          "--max-count=" + (LIMIT + 1),
          ...extra,
          range,
          "--",
        )
      : "";
  const entries = (await log("--format=%H %s")).split("\n").filter(Boolean);
  const breaking = new Set(
    (
      await log(
        "--format=%H",
        "--extended-regexp",
        "--grep=^BREAKING[ -]CHANGE: ",
      )
    )
      .split("\n")
      .filter(Boolean),
  );
  const root = await git(ctx, "rev-parse", "--show-toplevel");
  return summarize(root, latest, entries, breaking, options);
}

// The shared result: the plan from the latest tag (or the initial version)
// and the CHANGELOG.md at the checkout root. Each entry is "<hash> <subject>";
// breaking holds the hashes with a breaking-change footer.
async function summarize(root, latest, entries, breaking, options) {
  const truncated = entries.length > LIMIT;
  const levels = entries.slice(0, LIMIT).map((line) => {
    const space = line.indexOf(" ");
    const hash = line.slice(0, space);
    return breaking.has(hash) ? "major" : classify(line.slice(space + 1));
  });
  const path = join(root, "CHANGELOG.md");
  let changelog = null;
  try {
    changelog = { path, ...unreleased(await readFile(path, "utf8")) };
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (!latest) {
    const initial = options.initialVersion ?? "0.1.0";
    return {
      tag: null,
      current: null,
      next: initial,
      bump: "initial",
      commits: plan([0, 0, 0], levels).commits,
      truncated,
      changelog,
    };
  }
  return {
    tag: latest.name,
    current: latest.version.join("."),
    ...plan(latest.version, levels),
    truncated,
    changelog,
  };
}

const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

// The same plan from JJ's own view of the repository. JJ's tags are read
// with jj, not from the backing Git repository: a checkout that is not
// colocated exports tags there only on `jj git export`, and fetched tags sit
// under refs/jj/remote-tags/. `jj` must already pass --no-pager and
// --color never.
export async function readJjVersion(jj, ctx, options = {}) {
  const prefix = options.tagPrefix ?? "v";
  // Snapshot the working copy once, then read every revision at that one
  // operation, so a concurrent jj command cannot mix two states.
  const op = await jj(
    ctx,
    "op",
    "log",
    "--limit",
    "1",
    "--no-graph",
    "-T",
    'id ++ "\\n"',
  );
  check(/^[a-f0-9]+$/.test(op), "Invalid JJ operation");
  const read = (...args) =>
    jj(
      ctx,
      "--at-op",
      op,
      "--ignore-working-copy",
      "log",
      "--no-graph",
      ...args,
    );
  const [id, empty, parents = ""] = (
    await read(
      "-r",
      "@",
      "-T",
      'commit_id ++ " " ++ empty ++ " " ++ parents.map(|c| c.commit_id()).join(",")',
    )
  ).split(" ");
  const ids = parents.split(",");
  check(
    commitId.test(id) &&
      ["true", "false"].includes(empty) &&
      ids.every((x) => commitId.test(x)),
    "Invalid JJ working copy",
  );
  // The working-copy commit is part of the history when it holds changes.
  // An empty one, as `jj new` or `jj commit` leaves it, is not: the plan
  // then ends at its parent, as Git's ends at HEAD. An empty merge is kept;
  // merges are never counted, but its parents' histories are.
  let end = id;
  if (empty === "true" && ids.length === 1)
    end = /^0+$/.test(ids[0]) ? null : ids[0];
  const tags = end
    ? (
        await read(
          "-r",
          "tags() & ::" + end,
          "-T",
          'local_tags.map(|t| if(!t.conflict(), t.name() ++ " " ++ commit_id ++ "\\n")).join("")',
        )
      )
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const space = line.lastIndexOf(" ");
          const name = line.slice(0, space);
          const target = line.slice(space + 1);
          check(commitId.test(target), "Invalid JJ tag");
          return { name, target, version: parseTag(name, prefix) };
        })
        .filter((x) => x.version)
        .sort((a, b) => newer(b.version, a.version))
    : [];
  const latest = tags[0];
  const range =
    "(" +
    (latest ? latest.target + ".." + end : "::" + end) +
    ")" +
    " ~ merges() ~ root()";
  const log = (revset, template) =>
    end ? read("--limit", String(LIMIT + 1), "-r", revset, "-T", template) : "";
  // One line per commit: its id and the first paragraph of its description
  // as JSON, cut in jj so that long bodies are never read. Git's %s skips
  // leading blank lines, ends at the first blank line (spaces, tabs and
  // carriage returns only) and joins the lines, each trimmed at the end.
  const entries = [];
  for (const line of (
    await log(
      range,
      'commit_id ++ " " ++ description' +
        '.replace(regex:"^(?:[ \\t\\r]*\\n)+", "")' +
        '.replace(regex:"(?s)\\n[ \\t\\r]*(?:\\n.*)?$", "")' +
        '.escape_json() ++ "\\n"',
    )
  )
    .split("\n")
    .filter(Boolean)) {
    const space = line.indexOf(" ");
    const hash = line.slice(0, space);
    let paragraph;
    try {
      paragraph = JSON.parse(line.slice(space + 1));
    } catch {}
    check(
      commitId.test(hash) && typeof paragraph === "string",
      "Invalid JJ commit",
    );
    const subject = paragraph
      .split("\n")
      .map((part) => part.replace(/[ \t\r]+$/, ""))
      .join(" ");
    entries.push(hash + " " + subject);
  }
  // Breaking-change footers anywhere in the body, matched after a newline
  // only, as Git's --grep matches them.
  const breaking = new Set(
    (
      await log(
        "(" + range + ') & description(regex:"(?m)^BREAKING[ -]CHANGE: ")',
        'commit_id ++ "\\n"',
      )
    )
      .split("\n")
      .filter(Boolean),
  );
  const root = await jj(ctx, "--ignore-working-copy", "root");
  return summarize(root, latest, entries, breaking, options);
}
