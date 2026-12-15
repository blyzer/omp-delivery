import { bindMcp } from "omp-delivery-core";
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
      "version",
    ],
    "JJ",
  );
}
