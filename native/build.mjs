import { execFileSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL(".", import.meta.url));
const lib = {
  linux: "libdelivery_native.so",
  darwin: "libdelivery_native.dylib",
}[process.platform];
if (!lib) throw new Error("Native build currently supports Linux and macOS");
execFileSync("cargo", ["build", "--locked", "--target-dir", "target"], {
  cwd,
  stdio: "inherit",
});
copyFileSync(
  new URL("./target/debug/" + lib, import.meta.url),
  new URL("./delivery.node", import.meta.url),
);
