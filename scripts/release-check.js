/**
 * Checks that a release is consistent before anything is published:
 * every workspace package shares the root version, internal dependencies
 * pin exactly that version, and (for a real publish) HEAD carries the
 * matching `v<version>` tag.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

/** @returns {string[]} problems; empty when the release is consistent. */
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
