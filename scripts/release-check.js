/**
 * Checks that a release is consistent before anything is published:
 * every workspace package shares the root version, internal dependencies
 * pin exactly that version, and (for a real publish) HEAD carries the
 * matching `v<version>` tag.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

/** @returns {string[]} problems; empty when the release is consistent. */
// Whether the registry already holds this version. `view` is the result of
// `npm view name@version dist.integrity --json`. A version published from
// other content cannot be resumed.
export function alreadyPublished(spec, integrity, view) {
  let answer;
  try {
    answer = JSON.parse(view.stdout || "null");
  } catch {
    answer = undefined;
  }
  if (answer?.error?.code === "E404") return false;
  if (view.status !== 0 || answer === undefined)
    throw new Error("Cannot read " + spec + " from the registry");
  if (answer === null) return false;
  if (answer !== integrity)
    throw new Error(
      spec + " is already published with different content; bump the version",
    );
  return true;
}

export function releaseProblems(root, { tags, requireTag = false } = {}) {
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  const version = read(join(root, "package.json")).version;
  const problems = [];
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(version)))
    problems.push(`Root version ${version} is not x.y.z or x.y.z-prerelease`);
  const packages = readdirSync(join(root, "packages"))
    .map((dir) => join(root, "packages", dir, "package.json"))
    .filter((file) => existsSync(file))
    .map(read);
  const names = new Set(packages.map((pkg) => pkg.name));
  for (const pkg of packages) {
    if (pkg.version !== version)
      problems.push(`${pkg.name} is ${pkg.version}, expected ${version}`);
    for (const field of [
      "dependencies",
      "peerDependencies",
      "optionalDependencies",
    ])
      for (const [name, range] of Object.entries(pkg[field] ?? {}))
        if (names.has(name) && range !== version)
          problems.push(
            `${pkg.name} pins ${name}@${range}, expected ${version}`,
          );
  }
  if (requireTag && !(tags ?? []).includes(`v${version}`))
    problems.push(`HEAD is not tagged v${version}`);
  return problems;
}
