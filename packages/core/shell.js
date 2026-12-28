// A small reader for the Bash commands the PR guard inspects. It splits a
// command into simple commands and their words the way the shell does:
// quotes and backslashes are removed, $'...' is decoded, and a word that
// the shell would rewrite (variables, substitutions, globs, braces) is
// marked dynamic, since its final text cannot be known. Command
// substitutions, `bash -c` strings, here-documents and quoted text with
// spaces are read as commands too.
//
// A dynamic word also records `prefix`, the text before the first part the
// shell rewrites, and `split`, whether the shell may split it into several
// words (an unquoted expansion). Unquoted $HOME, $USER, $LOGNAME and
// $TMPDIR are taken not to split unless the text could set them.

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
  // bash ends the string at a NUL byte, however it is written.
  return body
    .replace(
      /\\(?:([abeEfnrtv\\'"?])|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|c(.))/g,
      (_, name, x, u, U, octal, control) =>
        name
          ? named[name]
          : x || u || U
            ? String.fromCodePoint(parseInt(x || u || U, 16) % 0x110000)
            : octal
              ? String.fromCharCode(parseInt(octal, 8) & 0xff)
              : String.fromCharCode(control.charCodeAt(0) & 0x1f),
    )
    .split("\0")[0];
}

const CASE = /case\s+(?:"[^"]*"|'[^']*'|[^\s;&|()'"]+)\s+in\s/y;
const ESAC = /esac(?![\w-])/y;

// The end of a $(...) or `...` substitution starting at `i`, and its text.
function substitution(text, i) {
  if (text[i] === "`") {
    let j = i + 1;
    while (j < text.length && text[j] !== "`") j += text[j] === "\\" ? 2 : 1;
    return [text.slice(i + 1, j), j + 1];
  }
  // $( ... ): count parentheses outside quotes. The ")" that ends a case
  // pattern closes nothing.
  let depth = 0;
  const cases = [];
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\\") j++;
    else if (ch === "'")
      j = text.indexOf("'", j + 1) < 0 ? text.length : text.indexOf("'", j + 1);
    else if (ch === '"') {
      j++;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    } else if (ch === "(") depth++;
    else if (ch === ")") {
      if (cases.at(-1) !== depth && --depth === 0)
        return [text.slice(i + 2, j), j + 1];
    } else if (/[ce]/.test(ch) && /[\s;&|(){}]/.test(text[j - 1])) {
      CASE.lastIndex = j;
      ESAC.lastIndex = j;
      if (CASE.test(text)) cases.push(depth);
      else if (ESAC.test(text)) cases.pop();
    }
  }
  return [text.slice(i + 2), text.length];
}

// Where the word starting at `i`, a redirection's target, ends. Quotes and
// substitutions are part of it.
function wordEnd(text, i) {
  let j = i;
  if (/^[<>]\(/.test(text.slice(j, j + 2))) return substitution(text, j)[1];
  while (j < text.length) {
    const ch = text[j];
    if (ch === "\\") j += 2;
    else if (ch === "'") {
      const close = text.indexOf("'", j + 1);
      j = close < 0 ? text.length : close + 1;
    } else if (ch === '"') {
      for (j++; j < text.length && text[j] !== '"'; j++)
        if (text[j] === "\\") j++;
        else if (text[j] === "`" || (text[j] === "$" && text[j + 1] === "("))
          j = substitution(text, j)[1] - 1;
      j++;
    } else if (ch === "`" || (ch === "$" && text[j + 1] === "("))
      j = substitution(text, j)[1];
    else if (/[\s;&|()<>]/.test(ch)) break;
    else j++;
  }
  return Math.min(j, text.length);
}

// Variables a caller sets, which the shell does not split.
const STEADY = ["HOME", "USER", "LOGNAME", "TMPDIR"];
// Whether `text` could change one of them.
export function resets(text) {
  return new RegExp(
    "\\b(?:" +
      STEADY.join("|") +
      ")\\s*\\+?=|\\b(?:read|declare|typeset|local|export|readonly|unset|mapfile|readarray|getopts|printf|for|select|let|source)\\b|(?:^|[\\s;&|(])\\.\\s",
  ).test(text);
}

// Lex `text` into simple commands: arrays of words, plus the texts of
// command substitutions (`nested`, run by the shell) and of here-documents,
// here-strings and quoted text (`texts`, data that may still be run).
export function lex(text, steady = !resets(text)) {
  const commands = [];
  const nested = [];
  const texts = [];
  const heredocs = [];
  let words = [];
  let word = null;
  const start = () =>
    (word ??= {
      text: "",
      dynamic: false,
      bare: "",
      prefix: "",
      fixed: true,
      split: false,
    });
  // Text the shell keeps as written.
  const literal = (str) => {
    start().text += str;
    if (word.fixed) word.prefix += str;
  };
  // Text the shell rewrites.
  const rewritten = (split) => {
    start().dynamic = true;
    word.fixed = false;
    if (split) word.split = true;
  };
  const end = () => {
    if (word) {
      // Unquoted globs and brace lists are rewritten by the shell.
      if (/[*?]|\[[^\]]*\]|\{[^{}]*(?:,|\.\.)[^{}]*\}|^~/.test(word.bare))
        word.dynamic = true;
      delete word.bare;
      delete word.fixed;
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
      literal(text[++i] ?? "");
    } else if (ch === "'") {
      const close = text.indexOf("'", i + 1);
      const stop = close < 0 ? text.length : close;
      literal(text.slice(i + 1, stop));
      i = stop;
    } else if (ch === "$" && text[i + 1] === "'") {
      let j = i + 2;
      while (j < text.length && text[j] !== "'") j += text[j] === "\\" ? 2 : 1;
      literal(ansi(text.slice(i + 2, j)));
      i = j;
    } else if (ch === '"' || (ch === "$" && text[i + 1] === '"')) {
      start();
      let j = i + (ch === "$" ? 2 : 1);
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === "\\" && '$`"\\\n'.includes(text[j + 1] ?? "")) {
          if (text[j + 1] !== "\n") literal(text[j + 1]);
          j++;
        } else if (
          text[j] === "`" ||
          (text[j] === "$" && text[j + 1] === "(")
        ) {
          const [inner, next] = substitution(text, j);
          nested.push(inner);
          rewritten(false);
          j = next - 1;
        } else if (text[j] === "$") {
          rewritten(false);
          word.text += "$";
        } else literal(text[j]);
      }
      i = j;
    } else if (ch === "`" || (ch === "$" && text[i + 1] === "(")) {
      const [inner, next] = substitution(text, i);
      nested.push(inner);
      rewritten(true);
      i = next - 1;
    } else if (ch === "#" && !word) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (/[<>]/.test(ch) && text[i + 1] === "(") {
      // Process substitution: the shell runs it and passes a file name.
      const [inner, next] = substitution(text, i);
      nested.push(inner);
      rewritten(false);
      i = next - 1;
    } else if (/[<>]/.test(ch) || (ch === "&" && text[i + 1] === ">")) {
      // A redirection: drop it and its target, unless it is the
      // descriptor of one (2>&1).
      end();
      const last = words.at(-1);
      // {name}>file names a variable for the descriptor, not an argument.
      if (
        last &&
        ((/^\d+$/.test(last.text) && !last.dynamic) ||
          (/^\{[A-Za-z_]\w*\}$/.test(last.text) && text[i - 1] === "}"))
      )
        words.pop();
      let j = i;
      while (/[<>&|-]/.test(text[j + 1] ?? "") && j - i < 3) j++;
      const op = text.slice(i, j + 1);
      // >&- and <&- close a descriptor and take no target.
      if (op.endsWith("&-")) {
        i = j;
        continue;
      }
      while (text[j + 1] === " " || text[j + 1] === "\t") j++;
      // The target: one word, whose substitutions still run.
      const target = text.slice(j + 1, wordEnd(text, j + 1));
      const read = lex(target, steady);
      nested.push(...read.nested);
      if (op === "<<<")
        texts.push(
          read.commands
            .flat()
            .map((w) => w.text)
            .join(" "),
        );
      else if (op === "<<" || op === "<<-")
        heredocs.push({
          delimiter: target.replace(/\\(.)|['"]/g, "$1"),
          tabs: op === "<<-",
        });
      i = j + target.length;
    } else if (SEPARATORS.has(ch)) {
      finish();
      // Here-document bodies start on the next line and are data.
      if (ch === "\n")
        for (const { delimiter, tabs } of heredocs.splice(0)) {
          const body = [];
          let at = i + 1;
          while (at < text.length) {
            const stop = text.indexOf("\n", at);
            const line = text.slice(at, stop < 0 ? text.length : stop);
            at = stop < 0 ? text.length : stop + 1;
            if ((tabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
            body.push(line);
          }
          texts.push(body.join("\n"));
          i = at - 1;
        }
    } else if (ch === " " || ch === "\t" || ch === "\r") {
      end();
    } else {
      const w = start();
      w.bare += ch;
      if (ch === "$") {
        const name = /^\{?(\w+)\}?/.exec(text.slice(i + 1))?.[1];
        rewritten(!(steady && STEADY.includes(name)));
        w.text += ch;
      } else if (/[*?[{]/.test(ch) || (ch === "~" && !w.text)) {
        w.fixed = false;
        w.text += ch;
      } else literal(ch);
    }
  }
  finish();
  return { commands, nested, texts };
}

const WRAPPERS = {
  env: { values: new Set(["-u", "--unset", "-C", "--chdir"]) },
  command: { values: new Set() },
  builtin: { values: new Set() },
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
      "--user",
      "--group",
      "--host",
      "--prompt",
      "--close-from",
      "--chdir",
      "--role",
      "--type",
      "--other-user",
      "--command-timeout",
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
// Programs the guard reads, and those that can start them.
const TOOLS = new Set(["gh", "glab", "tea", "az", "git"]);
const PYTHON = /^(?:python[\d.]*w?|py)$/;
import { parallelLongs, parallelShorts } from "./parallel-options.js";

// Programs that run another program with words they fill in.
const RUNNERS = new Set(["xargs", "parallel", "sem", "find", "rush", "xe"]);
// Placeholders that cannot be known: every word may be one.
export const ANY = "\0any";
// Each runner's options, as its own parser reads them: short letters that
// take a value (`valued`), take one only when attached (`optional`), or take
// none (`flags`), and long names (v: value, o: optional value, f: none).
// parallel uses Getopt::Long, where an optional value may also be the next
// word, and both accept unique prefixes of long names.
const XARGS = {
  valued: "adEIJLnPRsS",
  optional: "eil",
  flags: "0oprtx",
  longs: {
    "arg-file": "v",
    delimiter: "v",
    eof: "o",
    replace: "o",
    "max-lines": "o",
    "max-args": "v",
    "max-procs": "v",
    "max-chars": "v",
    "process-slot-var": "v",
    null: "f",
    interactive: "f",
    "no-run-if-empty": "f",
    verbose: "f",
    exit: "f",
    "open-tty": "f",
    "show-limits": "f",
    help: "f",
    version: "f",
  },
};
const PARALLEL = {
  ...parallelShorts,
  nextOptional: true,
  longs: parallelLongs,
  // Options that load more options or define replacement strings the guard
  // cannot read: every word may then be a placeholder.
  any: new Set([
    "J",
    "profile",
    "U",
    "er",
    "extensionreplace",
    "bnr",
    "basenamereplace",
    "dnr",
    "dirnamereplace",
    "bner",
    "basenameextensionreplace",
    "seqreplace",
    "slotreplace",
    "parens",
    "template",
    "tmpl",
  ]),
};
// The placeholder an option sets, from its name and value: a string, ""
// for one that cannot be read, or undefined for none.
function holderOf(spec, name, value) {
  if (spec.any?.has(name)) return "";
  if (["I", "J"].includes(name)) return value ?? "";
  if (["i", "replace"].includes(name)) return value || "{}";
  if (["arg-sep", "argsep", "arg-file-sep", "argfilesep"].includes(name))
    return value ?? "";
  // --rpl 'TAG perl': a tag with a pattern, such as QQ(\d), matches more
  // than its text, so only the text before the pattern is kept.
  if (name === "rpl") return String(value ?? "").split(/\s|\(/)[0];
  return undefined;
}
// A value Getopt::Long takes from the next word for an optional option.
const numeric = (text) =>
  /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(text);
function nextValue(spec, words, i, name) {
  const next = words[i + 1];
  if (!spec.nextOptional || !next || next.text.startsWith("-")) return false;
  const kind = spec.longs[name];
  if (spec.numeric?.includes(name) || kind === "n") return numeric(next.text);
  return true;
}
// Read a runner's options from words[at + 1]. Returns { start, holders }:
// where its command starts, and its placeholders, or ANY when an option is
// unknown or the words cannot be read.
function runnerOptions(spec, words, at) {
  const holders = ["{}"];
  let any = false;
  const add = (h) => {
    if (h === undefined) return;
    if (h) holders.push(h);
    else any = true;
  };
  let i = at + 1;
  for (; i < words.length; i++) {
    const w = words[i];
    const t = w.text;
    if (w.dynamic && t.startsWith("-")) any = true;
    if (t === "--") {
      i++;
      break;
    }
    if (t.startsWith("--")) {
      const [name, ...rest] = t.slice(2).split("=");
      const value = rest.length ? rest.join("=") : undefined;
      const names = Object.keys(spec.longs);
      const found = names.includes(name)
        ? [name]
        : names.filter((n) => n.startsWith(name));
      if (found.length !== 1) {
        any = true;
        continue;
      }
      const kind = spec.longs[found[0]];
      if (kind === "v")
        add(holderOf(spec, found[0], value ?? words[++i]?.text));
      else if (kind === "o" || kind === "n")
        add(
          holderOf(
            spec,
            found[0],
            value ??
              (nextValue(spec, words, i, found[0]) ? words[++i].text : ""),
          ),
        );
      else add(holderOf(spec, found[0]));
      continue;
    }
    if (t.length > 1 && t.startsWith("-")) {
      for (let k = 1; k < t.length; k++) {
        const c = t[k];
        const attached = t.slice(k + 1);
        if (spec.valued.includes(c)) {
          add(holderOf(spec, c, attached || words[++i]?.text));
          break;
        }
        if (spec.optional.includes(c)) {
          add(
            holderOf(
              spec,
              c,
              attached || (nextValue(spec, words, i, c) ? words[++i].text : ""),
            ),
          );
          break;
        }
        if (!spec.flags.includes(c)) any = true;
        else add(holderOf(spec, c));
      }
      continue;
    }
    break;
  }
  return { first: i, holders: any ? ANY : holders };
}
// The runners in a command's words, each with where its command starts
// (`first`) and its placeholders, plus every index where a runner's
// command starts. find runs the word after each -exec; rush and xe are
// read with any option unknown.
function runners(words, parallelEnv) {
  const found = [];
  const starts = new Set();
  const execs = [];
  for (let k = 0; k < words.length; k++)
    if (/^-(?:exec|execdir|ok|okdir)$/.test(words[k].text)) execs.push(k + 1);
  for (let j = 0; j < words.length; j++) {
    if (words[j].dynamic) continue;
    const name = base(words[j].text);
    if (!RUNNERS.has(name)) continue;
    let r;
    if (name === "find") {
      const later = execs.find((k) => k > j);
      r = { first: later ?? Infinity, holders: ["{}"] };
    } else if (name === "xargs") r = runnerOptions(XARGS, words, j);
    else if (name === "parallel" || name === "sem") {
      r = runnerOptions(PARALLEL, words, j);
      if (parallelEnv) r.holders = ANY;
    } else
      r = {
        first: runnerOptions(
          { valued: "", optional: "", flags: "", longs: {} },
          words,
          j,
        ).first,
        holders: ANY,
      };
    found.push({ at: j, ...r });
    if (name !== "find") starts.add(r.first);
  }
  for (const k of execs) if (found.some((r) => r.at < k)) starts.add(k);
  return { found, starts };
}
// Programs that only run the next one, with their options.
const PASSING = new Set([
  ...Object.keys(WRAPPERS),
  "timeout",
  "setsid",
  "ionice",
  "chrt",
  "taskset",
  "doas",
  "time",
  "strace",
  "ltrace",
  "watch",
  "unbuffer",
]);
// Programs that run the next one after one word of their own: a lock file,
// a new root, a host.
const PASSING_AFTER_ONE = new Set(["flock", "chroot", "ssh"]);
// An unquoted brace list, which the shell expands into several words.
const BRACES = /(?<!\$)\{[^{}]*(?:,|\.\.)[^{}]*\}/;
// Whether the words after an unreadable program could open a request: "pr"
// or "mr", then "create" or "new", where any of them may itself be
// unreadable (null) but at least one is written out.
function opens(words) {
  const [a, b, c] = words
    .filter((w) => !w.text.startsWith("-"))
    .map((w) => (w.dynamic ? w.prefix || null : w.text));
  const verb = (v) => v === "create" || v === "new";
  if (a === null && b === null) return verb(c);
  if (a === "repos")
    return (b === "pr" || b === null) && (verb(c) || c === null);
  return (
    (a === "pr" || a === "mr" || a === "pulls" || a === null) &&
    (verb(b) || b === null)
  );
}
// Whether the program of a command, past any wrappers, cannot be read and
// may be a forge CLI: a brace list, a word starting with a CLI's name, or
// any unreadable program followed by words that open a request.
function unread(words) {
  return programAt(words, 0).some((k) => {
    const w = words[k];
    if (!w.dynamic) return false;
    if (BRACES.test(w.text) || TOOLS.has(base(w.prefix))) return true;
    return opens(words.slice(k + 1));
  });
}
// The indexes where the program of a command starting at `i` may stand:
// past wrappers, their options, values that may belong to an option,
// numbers and assignments, and the first other word. `seen` is shared by
// every start in one command, so words are scanned once in all.
function programAt(words, i, seen = new Set()) {
  const out = [];
  let owed = 0;
  for (let n = 0; words[i]; n++, i++) {
    if (seen.has(i)) break;
    seen.add(i);
    out.push(i);
    const t = words[i].text;
    if (words[i].dynamic) break;
    const prev = n > 0 ? words[i - 1].text : "";
    let passes =
      PASSING.has(base(t)) ||
      /^[A-Za-z_]\w*=/.test(t) ||
      t.startsWith("-") ||
      /^\d/.test(t) ||
      (/^-[^=]*$/.test(prev) && prev !== "--");
    if (PASSING_AFTER_ONE.has(base(t))) {
      owed = 1;
      continue;
    }
    if (!passes && owed && !t.startsWith("-")) {
      owed--;
      passes = true;
    }
    if (!passes) break;
  }
  return out;
}
// Placeholders together: ANY if either is.
function both(a = [], b = []) {
  return a === ANY || b === ANY ? ANY : [...new Set([...a, ...b])];
}
// Whether a word holds a placeholder.
export function holds(text, holders = []) {
  return (
    holders === ANY ||
    /\{[^{}]*\}/.test(text) ||
    /^:::/.test(text) ||
    holders.some((h) => text.includes(h))
  );
}

// A command with more words than this is not read; callers refuse it.
const MAX_WORDS = 4096;

export function base(text) {
  return text
    .split(/[\\/]/)
    .pop()
    .replace(/\.(?:exe|cmd|bat)$/i, "")
    .toLowerCase();
}

// The words a shell or eval runs as a script, or null. For a shell, the
// script is the first operand after an option cluster holding c; options
// may stand between (bash -c -e 'x', bash -o x -c 'y').
function script(name, args) {
  if (name === "eval") return args;
  let c = false;
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    if (args[i].dynamic) return c ? args.slice(i, i + 1) : null;
    if (t === "--") return c ? args.slice(i + 1, i + 2) : null;
    if (/^[-+][a-zA-Z]+$/.test(t)) {
      if (t[0] === "-" && t.includes("c")) c = true;
      // -o and -O take a name; su -s takes a shell.
      if (/[oO]$/.test(t) || (name === "su" && /^-\w*s$/.test(t))) i++;
    } else if (t.startsWith("--")) {
      if (/^--(?:rcfile|init-file|command|shell)$/.test(t)) {
        if (t === "--command") return args.slice(i + 1, i + 2);
        i++;
      } else if (t.startsWith("--command=")) return [args[i]];
    } else if (c) return args.slice(i, i + 1);
    else if (name !== "su") return null;
  }
  return null;
}

// Every call of a program in `text`: { program, args, direct, words }.
// `direct` is false when something before it could change its arguments or
// how it runs (xargs, find -exec, an unknown wrapper). `indirect` is "args"
// for a program named later in another command's words, which may be given
// more arguments when it runs, and "text" for one read from quoted text or
// a here-document. Text that cannot be read is reported as
// { program: null }: a program named by a variable is a documented limit,
// and `overflow` marks text nested too deep or too long to read.
export function calls(text, depth = 0, steady, outer, parallelEnv) {
  text = String(text ?? "");
  steady ??= !resets(text);
  // PARALLEL anywhere in the text, set, exported or read, may give GNU
  // parallel options, and placeholders, the guard cannot see.
  parallelEnv ??= /\bPARALLEL\b/.test(text);
  const out = [];
  const overflow = () =>
    out.push({
      program: null,
      args: [],
      words: [],
      direct: false,
      overflow: true,
    });
  // Text nested deeper than this is not read; callers refuse it.
  if (depth > 4) {
    overflow();
    return out;
  }
  const read = (inner, mark, holders) => {
    for (const call of calls(inner, depth + 1, steady, holders, parallelEnv))
      out.push(
        mark
          ? {
              ...call,
              direct: false,
              indirect: call.indirect === "args" ? "args" : mark,
              ...(holders ? { holders: both(call.holders, holders) } : {}),
            }
          : call,
      );
  };
  const { commands, nested, texts } = lex(text, steady);
  for (const inner of nested) read(inner);
  for (const words of commands) {
    if (words.length > MAX_WORDS) {
      overflow();
      continue;
    }
    let i = 0;
    let direct = true;
    // Keywords and assignments before the program.
    for (;;) {
      const w = words[i];
      if (!w) break;
      if (!w.dynamic && KEYWORDS.has(w.text)) i++;
      else if (/^[A-Za-z_]\w*\+?=/.test(w.text)) i++;
      else if (!w.dynamic && Object.hasOwn(WRAPPERS, base(w.text))) {
        const wrapper = WRAPPERS[base(w.text)];
        const name = base(w.text);
        i++;
        while (
          words[i] &&
          words[i].text.startsWith("-") &&
          words[i].text !== "-"
        ) {
          const flag = words[i].text;
          if (flag === "--") {
            i++;
            break;
          }
          if (name === "env" && /^(?:-S|--split-string)/.test(flag)) {
            // env -S STRING runs STRING split into words.
            const value =
              flag.length > 2 && flag[1] === "S"
                ? flag.slice(2)
                : flag.includes("=")
                  ? flag.split("=").slice(1).join("=")
                  : (words[++i]?.text ?? "");
            read(value);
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
    const call = (name, from, mark, holders) =>
      out.push({
        program: name,
        args: rest.slice(from + 1),
        direct: !mark && direct,
        words: rest.slice(from),
        ...(mark ? { indirect: mark } : {}),
        ...(holders ? { holders } : {}),
      });
    // A placeholder of the runner whose script this is, where the program
    // stands, may be any program.
    if (outer)
      for (const k of programAt(rest, 0))
        if (holds(rest[k].text, outer))
          for (const tool of TOOLS) call(tool, k, "args", outer);
    if (unread(rest))
      out.push({
        program: null,
        args: [],
        words: rest,
        direct: false,
        unread: true,
      });
    if (program.dynamic)
      out.push({ program: null, args, direct: false, words: rest });
    else out.push({ program: base(program.text), args, direct, words: rest });
    // What a program runs in turn: a shell's script, the az CLI started
    // through Python, and a program named later in the words (xargs gh ...,
    // find -exec gh ..., timeout 5 bash -c ...), which runs with arguments
    // that cannot all be checked. A runner's placeholders apply to its own
    // command, and one where that command's program stands may be any
    // program.
    const { found, starts } = runners(rest, parallelEnv);
    // A word in nested runners may be filled in by any of them. Built once,
    // in word order, so long commands stay linear.
    const enclosing = [];
    {
      let k = 0;
      let acc;
      for (let j = 0; j < rest.length; j++) {
        while (k < found.length && found[k].at < j) {
          const r = found[k++];
          acc = acc
            ? {
                first: Math.min(acc.first, r.first),
                holders: both(acc.holders, r.holders),
              }
            : { first: r.first, holders: both([], r.holders) };
        }
        enclosing.push(acc);
      }
    }
    const runnerOf = (j) => enclosing[j];
    const scanned = new Set();
    const programs = new Set(
      [...starts].flatMap((k) => programAt(rest, k, scanned)),
    );
    for (let j = 0; j < rest.length; j++) {
      const r = runnerOf(j);
      const holders = r ? both(r.holders, outer) : outer;
      if (rest[j].dynamic) continue;
      const name = base(rest[j].text);
      const after = rest.slice(j + 1);
      if (j > 0 && TOOLS.has(name)) {
        call(name, j, "args", holders);
        // A runner that runs this program may add arguments from its input.
        if (r && programs.has(j)) out.at(-1).fed = true;
      } else if (r && programs.has(j) && holds(rest[j].text, holders))
        for (const tool of TOOLS) call(tool, j, "args", holders);
      if (SHELLS.has(name) || name === "eval") {
        const run = script(name, after);
        if (run) {
          if (run.some((w) => w.dynamic))
            out.push({ program: null, args: [], words: [], direct: false });
          read(
            run.map((w) => w.text).join(" "),
            j > 0 ? "args" : undefined,
            j > 0 ? holders : outer,
          );
          // The script's words are read; go on after them.
          j = rest.indexOf(run.at(-1) ?? rest[j]);
        }
      }
      if (PYTHON.test(name)) {
        const m = after.findIndex(
          (w) => w.text === "-m" || w.text.startsWith("-m"),
        );
        const module =
          m < 0
            ? ""
            : after[m].text === "-m"
              ? after[m + 1]?.text
              : after[m].text.slice(2);
        if (/^azure\.cli(?:\.|$)/.test(module ?? ""))
          call(
            "az",
            j + (after[m].text === "-m" ? m + 2 : m + 1),
            j > 0 ? "args" : undefined,
            j > 0 ? holders : undefined,
          );
      }
    }
    // Quoted text with spaces, such as a message or a script for another
    // interpreter or a remote shell, is read as a command too; in a
    // runner's command it is a command the runner may complete.
    for (let j = 0; j < rest.length; j++)
      if (/\s/.test(rest[j].text)) {
        const r = runnerOf(j);
        if (r && j >= r.first)
          read(rest[j].text, "args", both(r.holders, outer));
        else read(rest[j].text, "text", outer);
      }
  }
  for (const inner of texts) read(inner, "text");
  return out;
}
