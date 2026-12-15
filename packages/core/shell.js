// A small reader for the Bash commands the PR guard inspects. It splits a
// command into simple commands and their words the way the shell does:
// quotes and backslashes are removed, $'...' is decoded, and a word that
// the shell would rewrite (variables, substitutions, globs, braces) is
// marked dynamic, since its final text cannot be known. Command
// substitutions, `bash -c` strings and other quoted text that looks like a
// command are read as commands too.

const SEPARATORS = new Set([";", "&", "|", "(", ")", "\n"]);
const KEYWORDS = new Set([
  "!",
  "{",
  "}",
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "do",
  "done",
  "while",
  "until",
  "for",
  "in",
  "case",
  "esac",
  "select",
  "function",
  "[[",
  "]]",
]);

// ANSI-C quoting, as bash decodes $'...'.
function ansi(body) {
  const named = {
    a: "\x07",
    b: "\b",
    e: "\x1b",
    E: "\x1b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
    "\\": "\\",
    "'": "'",
    '"': '"',
    "?": "?",
  };
  return body.replace(
    /\\(?:([abeEfnrtv\\'"?])|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|c(.))/g,
    (_, name, x, u, U, octal, control) =>
      name
        ? named[name]
        : x || u || U
          ? String.fromCodePoint(parseInt(x || u || U, 16) % 0x110000)
          : octal
            ? String.fromCharCode(parseInt(octal, 8) & 0xff)
            : String.fromCharCode(control.charCodeAt(0) & 0x1f),
  );
}

// The end of a $(...) or `...` substitution starting at `i`, and its text.
function substitution(text, i) {
  if (text[i] === "`") {
    let j = i + 1;
    while (j < text.length && text[j] !== "`") j += text[j] === "\\" ? 2 : 1;
    return [text.slice(i + 1, j), j + 1];
  }
  // $( ... ): count parentheses outside quotes.
  let depth = 0;
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\\") j++;
    else if (ch === "'")
      j = text.indexOf("'", j + 1) < 0 ? text.length : text.indexOf("'", j + 1);
    else if (ch === '"') {
      j++;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    } else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return [text.slice(i + 2, j), j + 1];
  }
  return [text.slice(i + 2), text.length];
}

// Lex `text` into simple commands: arrays of words {text, dynamic}, plus the
// texts of command substitutions found along the way.
export function lex(text) {
  const commands = [];
  const nested = [];
  let words = [];
  let word = null;
  const start = () => (word ??= { text: "", dynamic: false, bare: "" });
  const end = () => {
    if (word) {
      // Unquoted globs and brace lists are rewritten by the shell.
      if (/[*?]|\[[^\]]*\]|\{[^{}]*(?:,|\.\.)[^{}]*\}|^~/.test(word.bare))
        word.dynamic = true;
      delete word.bare;
      words.push(word);
    }
    word = null;
  };
  const finish = () => {
    end();
    if (words.length) commands.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      if (text[i + 1] === "\n") {
        i++;
        continue;
      }
      start().text += text[++i] ?? "";
    } else if (ch === "'") {
      const close = text.indexOf("'", i + 1);
      const stop = close < 0 ? text.length : close;
      start().text += text.slice(i + 1, stop);
      i = stop;
    } else if (ch === "$" && text[i + 1] === "'") {
      let j = i + 2;
      while (j < text.length && text[j] !== "'") j += text[j] === "\\" ? 2 : 1;
      start().text += ansi(text.slice(i + 2, j));
      i = j;
    } else if (ch === '"' || (ch === "$" && text[i + 1] === '"')) {
      start();
      let j = i + (ch === "$" ? 2 : 1);
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === "\\" && '$`"\\\n'.includes(text[j + 1] ?? "")) {
          if (text[j + 1] !== "\n") word.text += text[j + 1];
          j++;
        } else if (
          text[j] === "`" ||
          (text[j] === "$" && text[j + 1] === "(")
        ) {
          const [inner, next] = substitution(text, j);
          nested.push(inner);
          word.dynamic = true;
          j = next - 1;
        } else {
          if (text[j] === "$") word.dynamic = true;
          word.text += text[j];
        }
      }
      i = j;
    } else if (ch === "`" || (ch === "$" && text[i + 1] === "(")) {
      const [inner, next] = substitution(text, i);
      nested.push(inner);
      start().dynamic = true;
      i = next - 1;
    } else if (ch === "#" && !word) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (/[<>]/.test(ch) || (ch === "&" && text[i + 1] === ">")) {
      // A redirection: drop it and its target, unless it is the
      // descriptor of one (2>&1).
      end();
      if (
        words.length &&
        /^\d+$/.test(words.at(-1).text) &&
        !words.at(-1).dynamic
      )
        words.pop();
      let j = i;
      while (/[<>&|-]/.test(text[j + 1] ?? "") && j - i < 3) j++;
      while (text[j + 1] === " " || text[j + 1] === "\t") j++;
      // The target: one word, whose substitutions still run.
      const target = text
        .slice(j + 1)
        .match(/^(?:\\.|'[^']*'|"(?:\\.|[^"\\])*"|[^\s;&|()<>'"\\])*/)[0];
      nested.push(...lex(target).nested);
      i = j + target.length;
    } else if (SEPARATORS.has(ch)) {
      finish();
    } else if (ch === " " || ch === "\t" || ch === "\r") {
      end();
    } else {
      const w = start();
      w.text += ch;
      w.bare += ch;
      if (ch === "$") w.dynamic = true;
    }
  }
  finish();
  return { commands, nested };
}

const WRAPPERS = {
  env: { values: new Set(["-u", "--unset", "-C", "--chdir"]) },
  command: { values: new Set() },
  exec: { values: new Set(["-a"]) },
  sudo: {
    values: new Set([
      "-u",
      "-g",
      "-h",
      "-p",
      "-C",
      "-D",
      "-r",
      "-t",
      "-U",
      "-T",
    ]),
  },
  doas: { values: new Set(["-u", "-C"]) },
  nohup: { values: new Set() },
  time: { values: new Set() },
  nice: { values: new Set(["-n"]) },
  stdbuf: { values: new Set(["-i", "-o", "-e"]) },
};
// Programs that run a string as a shell command.
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "su"]);

export function base(text) {
  return text
    .split(/[\\/]/)
    .pop()
    .replace(/\.(?:exe|cmd|bat)$/i, "")
    .toLowerCase();
}

// Every call of a program in `text`: { program, args, direct }. `direct`
// is false when something before it could change its arguments or how it
// runs (xargs, find -exec, an unknown wrapper). Text that cannot be read
// is reported as { program: null }: a program named by a variable is a
// documented limit, and `overflow` marks text nested too deep to read.
export function calls(text, depth = 0) {
  const out = [];
  // Text nested deeper than this is not read; callers refuse it.
  if (depth > 4)
    return [
      { program: null, args: [], words: [], direct: false, overflow: true },
    ];
  const { commands, nested } = lex(String(text ?? ""));
  for (const inner of nested) out.push(...calls(inner, depth + 1));
  for (const words of commands) {
    let i = 0;
    let direct = true;
    // Keywords and assignments before the program.
    for (;;) {
      const w = words[i];
      if (!w) break;
      if (!w.dynamic && KEYWORDS.has(w.text)) i++;
      else if (/^[A-Za-z_]\w*\+?=/.test(w.text)) i++;
      else if (!w.dynamic && WRAPPERS[base(w.text)]) {
        const wrapper = WRAPPERS[base(w.text)];
        const name = base(w.text);
        i++;
        while (
          words[i] &&
          words[i].text.startsWith("-") &&
          words[i].text !== "-"
        ) {
          const flag = words[i].text;
          if (name === "env" && /^(?:-S|--split-string)/.test(flag)) {
            // env -S STRING runs STRING split into words.
            const value =
              flag.length > 2 && flag[1] === "S"
                ? flag.slice(2)
                : flag.includes("=")
                  ? flag.split("=").slice(1).join("=")
                  : (words[++i]?.text ?? "");
            out.push(...calls(value, depth + 1));
          } else if (wrapper.values.has(flag)) i++;
          else if (name === "sudo" && /^-[sie]/.test(flag)) direct = false;
          if (words[i]?.dynamic) direct = false;
          i++;
        }
      } else break;
    }
    const rest = words.slice(i);
    if (!rest.length) continue;
    const [program, ...args] = rest;
    if (program.dynamic)
      out.push({ program: null, args, direct: false, words: rest });
    else out.push({ program: base(program.text), args, direct, words: rest });
    // A shell given a command string: read the string too.
    if (
      !program.dynamic &&
      (SHELLS.has(base(program.text)) || base(program.text) === "eval")
    ) {
      const at =
        base(program.text) === "eval"
          ? 0
          : args.findIndex(
              (w) =>
                /^-[a-z]*c[a-z]*$/i.test(w.text) && !w.text.startsWith("--"),
            ) + 1;
      if (at > 0 || base(program.text) === "eval") {
        const script =
          base(program.text) === "eval" ? args : args.slice(at, at + 1);
        if (script.some((w) => w.dynamic))
          out.push({ program: null, args: [], direct: false });
        out.push(...calls(script.map((w) => w.text).join(" "), depth + 1));
      }
    }
    // Quoted text that names a guarded program, such as a message or a
    // script for another interpreter, is read as a command too.
    for (const w of rest)
      if (
        /\s/.test(w.text) &&
        /(?:^|[^\w.-])(?:gh|glab|tea|az|git)(?:\.exe|\.cmd)?\s/i.test(w.text)
      )
        for (const call of calls(w.text, depth + 1))
          out.push({ ...call, direct: false });
    // A program later in the words (xargs gh ..., find -exec gh ...,
    // timeout 5 gh ...) runs with arguments that cannot be checked.
    for (let j = 1; j < rest.length; j++)
      if (!rest[j].dynamic)
        out.push({
          program: base(rest[j].text),
          args: rest.slice(j + 1),
          direct: false,
          words: rest.slice(j),
          indirect: true,
        });
  }
  return out;
}
