import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export type Comment = { file: string; line: number; endLine: number; text: string; ownLine: boolean };

export const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
export const baselinePath = join(repoRoot, "comments-baseline.json");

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

function ownLine(src: string, start: number): boolean {
  const lineStart = src.lastIndexOf("\n", start - 1) + 1;
  return src.slice(lineStart, start).trim() === "";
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
    out.push({ file, line: lineAt(src, start), endLine: lineAt(src, end - 1), text: src.slice(start, end), ownLine: ownLine(src, start) });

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
        out.push({ file, line: idx + 1, endLine: idx + 1, text: raw.slice(k), ownLine: raw.slice(0, k).trim() === "" });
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

export function countLines(comments: Comment[]): number {
  return comments.reduce((sum, c) => sum + (c.ownLine ? c.endLine - c.line + 1 : 0), 0);
}

export function currentCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of scannedFiles()) {
    const n = commentsIn(f).length;
    if (n > 0) counts[f] = n;
  }
  return counts;
}

export function readBaseline(): Record<string, number> {
  try {
    return JSON.parse(readFileSync(baselinePath, "utf8")).files;
  } catch {
    return {};
  }
}

export function ratchetViolations(current: Record<string, number>, baseline: Record<string, number>) {
  const grew = Object.entries(current).filter(([f, n]) => n > (baseline[f] ?? 0)).map(([f, n]) => ({ file: f, now: n, allowed: baseline[f] ?? 0 }));
  const shrank = Object.entries(baseline).filter(([f, n]) => (current[f] ?? 0) < n).map(([f, n]) => ({ file: f, now: current[f] ?? 0, allowed: n }));
  return { grew, shrank };
}

function writeBaseline(files: Record<string, number>) {
  const total = Object.values(files).reduce((a, b) => a + b, 0);
  const body = {
    about: "Comments allowed per file. This only goes down: see docs/development.md#comments. Lower it with `npm run comments -- --update`.",
    total,
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))),
  };
  writeFileSync(baselinePath, JSON.stringify(body, null, 2) + "\n");
}

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === "") {
  const args = process.argv.slice(2);
  if (args.includes("--list")) {
    const target = args.filter((a) => !a.startsWith("--"));
    const files = target.length ? scannedFiles().filter((f) => target.some((t) => f.startsWith(t))) : scannedFiles();
    for (const f of files) for (const c of commentsIn(f)) console.log(`${c.file}:${c.line}: ${c.text.split("\n")[0]}`);
  } else if (args.includes("--stats")) {
    const all = scannedFiles().flatMap((f) => commentsIn(f));
    console.log(JSON.stringify({ comments: all.length, linesShedIfAllDeleted: countLines(all), files: new Set(all.map((c) => c.file)).size }));
  } else if (args.includes("--init")) {
    writeBaseline(currentCounts());
  } else if (args.includes("--update")) {
    const current = currentCounts();
    const baseline = readBaseline();
    const lowered = Object.fromEntries(Object.entries(baseline).map(([f, n]) => [f, Math.min(n, current[f] ?? 0)]).filter(([, n]) => (n as number) > 0));
    writeBaseline(lowered);
    const { grew } = ratchetViolations(current, lowered);
    for (const g of grew) console.error(`${g.file}: ${g.now} comments, ${g.allowed} allowed. Delete the new ones (see /delete-comment).`);
    process.exitCode = grew.length ? 1 : 0;
  } else {
    const { grew, shrank } = ratchetViolations(currentCounts(), readBaseline());
    for (const g of grew) console.error(`${g.file}: ${g.now} comments, ${g.allowed} allowed.`);
    for (const s of shrank) console.error(`${s.file}: down to ${s.now} comments from ${s.allowed}. Run npm run comments -- --update to lock it in.`);
    process.exitCode = grew.length || shrank.length ? 1 : 0;
  }
}
