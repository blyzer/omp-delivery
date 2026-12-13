import { realpathSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check, remote } from "omp-delivery-contracts";
import { run } from "./io.js";

const specifier = "@oh-my-pi/pi-natives/vcs";

// Installed OMP and its extensions need not share a node_modules directory.
// Only search the extension and the host installation, never the target checkout.
function hostRoot() {
  const configured = process.env.OMP_DELIVERY_HOST_ROOT;
  if (configured) {
    check(isAbsolute(configured), "Expected an absolute OMP install root");
    return configured;
  }
  if (!process.argv[1]) return;
  try {
    const root = dirname(dirname(realpathSync(process.argv[1])));
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (pkg.name === "@oh-my-pi/pi-coding-agent") return root;
  } catch {
    // Compiled hosts may have no on-disk entry point.
  }
}

function resolveBindings() {
  // The OMP native module imports Bun APIs. Plain Node uses the CLI adapter.
  if (!process.versions.bun) return null;
  const root = hostRoot();
  const here = dirname(fileURLToPath(import.meta.url));
  const sources = root ? [root, here] : [here];
  for (const source of sources) {
    let path;
    try {
      path = Bun.resolveSync(specifier, source);
    } catch (error) {
      if (
        error.code !== "MODULE_NOT_FOUND" &&
        error.code !== "ERR_MODULE_NOT_FOUND" &&
        error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED"
      )
        throw error;
      continue;
    }
    // A broken installation or failing operation is not a missing capability.
    return pathToFileURL(path).href;
  }
  check(
    !process.env.OMP_DELIVERY_HOST_ROOT,
    "Configured OMP install lacks native VCS bindings",
  );
  return null;
}

export function hasNativeVcs() {
  return resolveBindings() !== null;
}

async function discover() {
  const url = resolveBindings();
  return url ? import(url) : null;
}

let bindings;
export async function nativeRepo(cwd, kind) {
  const vcs = await (bindings ??= discover().catch((error) => {
    bindings = undefined;
    throw error;
  }));
  if (!vcs) return null;
  if (kind === "jj") {
    try {
      return vcs.jj(cwd);
    } catch (error) {
      if (error.code === "NotARepository") return null;
      throw error;
    }
  }
  const repo = vcs.repo(cwd);
  if (kind === "git") check(repo?.kind() === "git", "Expected a Git checkout");
  return repo;
}

export async function remotes(ctx, dir) {
  const prefix = dir ? ["--git-dir", dir] : [];
  // remoteUrl(name) cannot enumerate multiple URLs or select the push direction.
  const lookup = (...flags) =>
    run(
      "git",
      [
        "--no-replace-objects",
        "--no-optional-locks",
        ...prefix,
        "remote",
        "get-url",
        ...flags,
        "--all",
        "origin",
      ],
      ctx,
    );
  const fetch = remote(await lookup());
  const push = remote(await lookup("--push"));
  check(fetch === push, "Different fetch and push destinations");
  return fetch;
}
