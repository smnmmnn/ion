import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export type Comment = { file: string; line: number; text: string };

export const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const SCANNED_DIRS = ["ion-core/src", "ion-core/scripts", "ion-core/eval", "ion-core/test", "ion-ear/Sources", "ion-ear/Tests", "ion-ear/scripts", "ion-ear/Package.swift", "ion", ".github"];
const EXTENSIONS = [".ts", ".swift", ".sh", ".yml", ".yaml"];
const SKIP_DIRS = new Set(["node_modules", ".build", "build", ".git"]);

const TOOLING_DIRECTIVE = /^(\/\/\s*swift-tools-version|#!|\/\/\s*@ts-(expect-error|ignore|nocheck)|#\s*shellcheck\s)/;

function walk(path: string): string[] {
  const abs = join(repoRoot, path);
  let entries;
  try {
    entries = readdirSync(abs, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOTDIR") return [path];
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return entries.flatMap((e) => {
    if (SKIP_DIRS.has(e.name)) return [];
    const child = join(path, e.name);
    return e.isDirectory() ? walk(child) : [child];
  });
}

export function scannedFiles(): string[] {
  return SCANNED_DIRS.flatMap(walk)
    .filter((f) => f === "ion" || EXTENSIONS.some((ext) => f.endsWith(ext)))
    .sort();
}

function lineAt(src: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (src.charCodeAt(i) === 10) line++;
  return line;
}

const REGEX_PRECEDERS = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^", ""]);
const REGEX_KEYWORDS = /(?:^|[^\w$])(return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/;

function regexAllowed(src: string, i: number): boolean {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j])) j--;
  if (j < 0) return true;
  if (REGEX_PRECEDERS.has(src[j])) return true;
  return REGEX_KEYWORDS.test(src.slice(Math.max(0, j - 10), j + 1));
}

function scanCStyle(file: string, src: string, swift: boolean): Comment[] {
  const out: Comment[] = [];
  const braceStack: number[] = [];
  let i = 0;
  const push = (start: number, end: number) =>
    out.push({ file, line: lineAt(src, start), text: src.slice(start, end) });

  const skipQuoted = (quote: string) => {
    i++;
    while (i < src.length && src[i] !== quote) {
      if (src[i] === "\\") i++;
      else if (src[i] === "\n" && quote !== "`") break;
      i++;
    }
    i++;
  };

  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      push(i, stop);
      i = stop;
    } else if (c === "/" && n === "*") {
      const start = i;
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        if (swift && src[i] === "/" && src[i + 1] === "*") { depth++; i += 2; }
        else if (src[i] === "*" && src[i + 1] === "/") { depth--; i += 2; }
        else i++;
      }
      push(start, i);
    } else if (swift && (c === '"' || c === "#")) {
      let hashes = 0;
      while (src[i + hashes] === "#") hashes++;
      if (src[i + hashes] !== '"') { i++; continue; }
      const multi = src.startsWith('"""', i + hashes);
      const close = (multi ? '"""' : '"') + "#".repeat(hashes);
      i += hashes + (multi ? 3 : 1);
      while (i < src.length && !src.startsWith(close, i)) {
        if (src[i] === "\\" && hashes === 0) i++;
        i++;
      }
      i += close.length;
    } else if (!swift && (c === '"' || c === "'")) {
      skipQuoted(c);
    } else if (!swift && c === "`") {
      i++;
      while (i < src.length && src[i] !== "`") {
        if (src[i] === "\\") i += 2;
        else if (src[i] === "$" && src[i + 1] === "{") { braceStack.push(0); i += 2; break; }
        else i++;
      }
      if (src[i] === "`") i++;
    } else if (!swift && c === "}" && braceStack.length && braceStack[braceStack.length - 1] === 0) {
      braceStack.pop();
      i++;
      while (i < src.length && src[i] !== "`") {
        if (src[i] === "\\") i += 2;
        else if (src[i] === "$" && src[i + 1] === "{") { braceStack.push(0); i += 2; break; }
        else i++;
      }
      if (src[i] === "`") i++;
    } else if (!swift && c === "{" && braceStack.length) {
      braceStack[braceStack.length - 1]++;
      i++;
    } else if (!swift && c === "}" && braceStack.length) {
      braceStack[braceStack.length - 1]--;
      i++;
    } else if (!swift && c === "/" && regexAllowed(src, i)) {
      i++;
      let inClass = false;
      while (i < src.length && src[i] !== "\n") {
        if (src[i] === "\\") i++;
        else if (src[i] === "[") inClass = true;
        else if (src[i] === "]") inClass = false;
        else if (src[i] === "/" && !inClass) break;
        i++;
      }
      i++;
    } else i++;
  }
  return out;
}

function scanHash(file: string, src: string): Comment[] {
  const out: Comment[] = [];
  const lines = src.split("\n");
  let heredocEnd: string | null = null;
  lines.forEach((raw, idx) => {
    if (heredocEnd !== null) {
      if (raw.trim() === heredocEnd) heredocEnd = null;
      return;
    }
    const doc = raw.match(/<<-?\s*['"]?(\w+)['"]?/);
    let quote: string | null = null;
    for (let k = 0; k < raw.length; k++) {
      const ch = raw[k];
      if (quote) {
        if (ch === "\\" && quote === '"') k++;
        else if (ch === quote) quote = null;
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "#" && (k === 0 || /\s/.test(raw[k - 1])) && !raw.slice(0, k).trimEnd().endsWith("$")) {
        out.push({ file, line: idx + 1, text: raw.slice(k) });
        break;
      }
    }
    if (doc) heredocEnd = doc[1];
  });
  return out;
}

export function commentsIn(file: string, src = readFileSync(join(repoRoot, file), "utf8")): Comment[] {
  const found = file.endsWith(".ts") ? scanCStyle(file, src, false) : file.endsWith(".swift") ? scanCStyle(file, src, true) : scanHash(file, src);
  return found.filter((c) => !TOOLING_DIRECTIVE.test(c.text));
}

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === "") {
  const target = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const files = target.length ? scannedFiles().filter((f) => target.some((t) => f.startsWith(t))) : scannedFiles();
  const found = files.flatMap((f) => commentsIn(f));
  for (const c of found) console.log(`${c.file}:${c.line}: ${c.text.split("\n")[0]}`);
  process.exitCode = found.length ? 1 : 0;
}
