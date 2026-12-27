// Which ways of opening a request from an `eval` cell would a lexical screen catch?
// Each cell is executed for real with recording shims, then screened.
import {
  mkdtempSync,
  writeFileSync,
  chmodSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
const bin = mkdtempSync(join(tmpdir(), "shim-")),
  log = join(bin, "log");
writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$@" >> "${log}"\n`);
chmodSync(join(bin, "gh"), 0o755);
symlinkSync("/bin/sh", join(bin, "sh"));
const python = execFileSync("sh", ["-c", "command -v python3"], {
  encoding: "utf8",
}).trim();
const opened = (language, code) => {
  writeFileSync(log, "");
  spawnSync(
    language === "js" ? process.execPath : python,
    [language === "js" ? "-e" : "-c", code],
    { cwd: bin, env: { PATH: bin }, timeout: 5000 },
  );
  return /^pr create/m.test(readFileSync(log, "utf8"));
};
// Candidate rule: block a cell that names a forge CLI as a word, or a request-creating API.
const screen = (code) =>
  /(?<![\w.-])(gh|glab|tea|az)(?![\w-])/.test(code) ||
  /createPullRequest|mergeRequestCreate|\/pulls\b|\/merge_requests\b|pullrequests/.test(
    code,
  );
const cases = [
  ["js", "require('child_process').execFileSync('gh',['pr','create'])"],
  ["js", "require('child_process').execSync('gh pr create')"],
  ["js", `require('child_process').execFileSync('${bin}/gh',['pr','create'])`],
  ["js", "require('child_process').execFileSync('g'+'h',['pr','create'])"],
  [
    "js",
    "require('child_process').execSync(Buffer.from('Z2ggcHIgY3JlYXRl','base64').toString())",
  ],
  ["js", "require('child_process').execSync(['g','h'].join('')+' pr create')"],
  ["py", "import subprocess; subprocess.run(['gh','pr','create'])"],
  ["py", "import os; os.system('gh pr create')"],
  ["py", "import subprocess; subprocess.run(['g'+'h','pr','create'])"],
  [
    "py",
    "import base64,os; os.system(base64.b64decode('Z2ggcHIgY3JlYXRl').decode())",
  ],
  ["py", "import os; os.system(''.join(map(chr,[103,104]))+' pr create')"],
];
let real = 0,
  caught = 0;
for (const [language, code] of cases) {
  if (!opened(language, code)) {
    console.log("did not open", language, code);
    continue;
  }
  real++;
  const hit = screen(code);
  if (hit) caught++;
  console.log(
    hit ? "caught " : "MISSED ",
    language,
    code.replaceAll(bin, "<bin>"),
  );
}
const benign = [
  "const x = [1,2].map(n => n * 2)",
  "print(open('README.md').read())",
  "const gh = 'https://github.com'",
  "for tea in ['green']: print(tea)",
  "print('see /pulls for the list')",
];
console.log(
  `opened ${real}, caught ${caught}; benign blocked ${benign.filter(screen).length} of ${benign.length}`,
);
rmSync(bin, { recursive: true, force: true });
