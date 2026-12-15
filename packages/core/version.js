// Read-only release planning: the latest version tag reachable from HEAD,
// the conventional commits since it, and the next version they call for.
// Nothing here creates a tag, edits a file or publishes.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const LIMIT = 2000;
const SEP = "\x1f";
const END = "\x1e";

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

// Whether CHANGELOG.md has an Unreleased section, and how many entries
// ("- " or "* " lines) it holds.
export function unreleased(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((x) => /^##\s+\[?unreleased\]?\s*$/i.test(x));
  if (start < 0) return { section: false, entries: 0 };
  let entries = 0;
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    if (/^\s*[-*]\s+\S/.test(line)) entries++;
  }
  return { section: true, entries };
}

export async function readVersion(git, ctx, options = {}) {
  const prefix = options.tagPrefix ?? "v";
  const tags = (await git(ctx, "tag", "--merged", "HEAD", "--list"))
    .split("\n")
    .map((name) => ({ name, version: parseTag(name, prefix) }))
    .filter((x) => x.version)
    .sort((a, b) => newer(b.version, a.version));
  const latest = tags[0];
  const log = await git(
    ctx,
    "log",
    "--no-merges",
    "--max-count=" + (LIMIT + 1),
    "--format=%s" + SEP + "%b" + END,
    latest ? "refs/tags/" + latest.name + "..HEAD" : "HEAD",
  );
  const entries = log
    .split(END)
    .map((x) => x.replace(/^\n/, ""))
    .filter(Boolean);
  const truncated = entries.length > LIMIT;
  const levels = entries.slice(0, LIMIT).map((x) => {
    const [subject, body] = x.split(SEP);
    return classify(subject, body);
  });
  const root = await git(ctx, "rev-parse", "--show-toplevel");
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
