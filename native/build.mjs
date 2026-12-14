import { execFileSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL(".", import.meta.url));
const lib = {
  win32: "delivery_native.dll",
  linux: "libdelivery_native.so",
  darwin: "libdelivery_native.dylib",
}[process.platform];
if (!lib)
  throw new Error("Native build currently supports Linux, Windows and macOS");
execFileSync(
  "cargo",
  ["build", "--release", "--locked", "--target-dir", "target"],
  {
    cwd,
    stdio: "inherit",
  },
);
copyFileSync(
  new URL("./target/release/" + lib, import.meta.url),
  new URL("./delivery.node", import.meta.url),
);
