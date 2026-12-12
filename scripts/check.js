import { readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
for (const file of readdirSync("packages", { recursive: true })) {
  if (file.endsWith(".js"))
    execFileSync(process.execPath, ["--check", "packages/" + file]);
}
