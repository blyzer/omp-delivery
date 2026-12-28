#!/usr/bin/env node
/**
 * Publish workspace packages to the public npm registry in dependency order.
 *
 * Usage:
 *   node scripts/publish.js --dry-run   # default; packs and validates only
 *   node scripts/publish.js --yes       # real publish (requires NODE_AUTH_TOKEN / NPM_TOKEN)
 *
 * A real publish also requires HEAD to carry the tag v<version>, every
 * package to share that version, and internal dependencies to pin it.
 * In GitHub Actions a real publish adds npm provenance.
 *
 * Auth: set NODE_AUTH_TOKEN (or NPM_TOKEN) to an npmjs automation/granular token.
 * omppackages.com is a catalog over registry.npmjs.org — not a separate registry.
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { alreadyPublished, releaseProblems } from "./release-check.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const REGISTRY = "https://registry.npmjs.org/";

/** Leaf packages after contracts → core. */
const PUBLISH_ORDER = [
  "contracts",
  "core",
  "git",
  "jj",
  "github",
  "gitlab",
  "bitbucket",
  "forgejo",
  "azure",
  "omp",
  "fabric",
];

const args = new Set(process.argv.slice(2));
const dryRun = !args.has("--yes") || args.has("--dry-run");
const token = process.env.NODE_AUTH_TOKEN || process.env.NPM_TOKEN || "";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function pkgJson(dir) {
  return JSON.parse(
    readFileSync(join(ROOT, "packages", dir, "package.json"), "utf8"),
  );
}

function run(cmd, cwd, env = process.env) {
  const result = spawnSync(cmd[0], cmd.slice(1), {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    const out = `${result.stdout || ""}${result.stderr || ""}`.trim();
    fail(`Command failed (${cmd.join(" ")}):\n${out}`);
  }
  return (result.stdout || "").trim();
}

if (!dryRun && !token) {
  fail(
    [
      "Refusing real publish: no auth token in the environment.",
      "Set NODE_AUTH_TOKEN or NPM_TOKEN to an npmjs publish token.",
      "Add GitHub Actions secret NPM_TOKEN, or Cursor Cloud Agents secret NPM_TOKEN / NODE_AUTH_TOKEN.",
      "Re-run with --dry-run to validate packs without publishing.",
    ].join("\n"),
  );
}

const tagRead = spawnSync("git", ["tag", "--points-at", "HEAD"], {
  cwd: ROOT,
  encoding: "utf8",
});
if (!dryRun && (tagRead.error || tagRead.status !== 0))
  fail(`Cannot read tags at HEAD: ${tagRead.error?.message ?? tagRead.stderr}`);
const tags = tagRead.stdout
  ?.split("\n")
  .map((tag) => tag.trim())
  .filter(Boolean);
const problems = releaseProblems(ROOT, { tags, requireTag: !dryRun });
if (problems.length) fail(["Release check failed:", ...problems].join("\n"));
const provenance = !dryRun && process.env.GITHUB_ACTIONS === "true";

console.log(`Registry: ${REGISTRY}`);
console.log(`Mode: ${dryRun ? "dry-run" : "publish"}`);
console.log(`Auth: ${token ? "token present" : "none"}`);

const results = [];

for (const dir of PUBLISH_ORDER) {
  const pkgPath = join(ROOT, "packages", dir);
  if (!existsSync(join(pkgPath, "package.json")))
    fail(`Missing package: ${dir}`);
  const pkg = pkgJson(dir);
  if (pkg.private === true) {
    console.log(`skip private ${pkg.name}`);
    results.push({
      name: pkg.name,
      version: pkg.version,
      status: "skipped-private",
    });
    continue;
  }

  const env = { ...process.env };
  if (token) {
    env.NODE_AUTH_TOKEN = token;
    env.NPM_TOKEN = token;
  }

  // Ensure local .npmrc for this package dir does not override publishConfig.
  const publishArgs = [
    "npm",
    "publish",
    "--access",
    "public",
    "--registry",
    REGISTRY,
  ];
  if (dryRun) publishArgs.push("--dry-run");
  if (provenance) publishArgs.push("--provenance");

  const spec = `${pkg.name}@${pkg.version}`;
  console.log(`\n→ ${spec}`);
  // A publish that stopped part way is resumed by running it again.
  if (!dryRun) {
    const [{ integrity }] = JSON.parse(
      run(["npm", "pack", "--dry-run", "--json"], pkgPath, env),
    );
    const view = spawnSync(
      "npm",
      ["view", spec, "dist.integrity", "--json", "--registry", REGISTRY],
      { cwd: pkgPath, env, encoding: "utf8" },
    );
    let published;
    try {
      published = alreadyPublished(spec, integrity, view);
    } catch (e) {
      fail(e.message);
    }
    if (published) {
      console.log("already published with the same content");
      results.push({
        name: pkg.name,
        version: pkg.version,
        status: "already-published",
        registry: REGISTRY,
      });
      continue;
    }
  }
  const out = run(publishArgs, pkgPath, env);
  if (out) console.log(out);
  results.push({
    name: pkg.name,
    version: pkg.version,
    status: dryRun ? "dry-run-ok" : "published",
    registry: REGISTRY,
  });
}

console.log("\nSummary");
for (const r of results) {
  console.log(`${r.status}\t${r.name}@${r.version}\t${r.registry || ""}`);
}
