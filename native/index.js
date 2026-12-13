// Explicit host import only. Never search the checkout being inspected for code.
import { hasNativeVcs } from "omp-delivery-core";
import { createRequire } from "node:module";
const native = createRequire(import.meta.url)("./delivery.node");
const deliveryName =
  /^delivery-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const git = {
  origin: ({ cwd }) => native.gitOrigin(cwd),
  strictStatus: ({ cwd }) => native.gitStrictStatus(cwd),
};
export const jj = {
  origin: ({ cwd }) => native.jjOrigin(cwd),
  root: ({ cwd }) => native.jjRoot(cwd),
  snapshot: ({ cwd }) => native.jjSnapshot(cwd),
  add: ({ cwd, path, name, revision, colocate }) => {
    if (revision !== "@" || colocate !== false || !deliveryName.test(name))
      throw new Error("Invalid workspace lease");
    return native.jjAdd(cwd, path, name);
  },
  forget: ({ cwd, name }) => {
    if (!deliveryName.test(name)) throw new Error("Invalid workspace lease");
    return native.jjForget(cwd, name);
  },
};
// Preserve OMP reads when available, including in a separate host installation.
export const standaloneGit = {
  ...git,
  root: ({ cwd }) => native.gitRoot(cwd),
  head: ({ cwd }) => native.gitHead(cwd),
  tree: ({ cwd, revision }) => native.gitTree(cwd, revision),
};
export const providers = {
  git: {
    get sdk() {
      return hasNativeVcs() ? git : standaloneGit;
    },
  },
  jj: { sdk: jj },
};
