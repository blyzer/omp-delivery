import { bindMcp, selectProvider } from "omp-delivery-core";
export function fromMcp(client, tools) {
  return bindMcp(
    client,
    tools,
    [
      "snapshot",
      "root",
      "add",
      "forget",
      "bookmarks",
      "workspaces",
      "operations",
      "stack",
      "status",
      "diff",
      "origin",
    ],
    "JJ",
  );
}
export function select(options) {
  return selectProvider(
    {
      ...options,
      cliFallback: options.jjCli === false ? false : options.cliFallback,
    },
    "JJ",
  );
}
