import { test } from "node:test";
import assert from "node:assert/strict";
import { commentsIn, scannedFiles } from "../scripts/comments.js";

const texts = (file: string, src: string) => commentsIn(file, src).map((c) => c.text);

test("Ion's code has no comments", () => {
  const found = scannedFiles().flatMap((f) => commentsIn(f)).map((c) => `${c.file}:${c.line}: ${c.text.split("\n")[0]}`);
  assert.deepEqual(
    found,
    [],
    "Ion's code has no comments. A reason goes in the commit message, a workaround becomes a GitHub issue, and a decision someone could break gets a test.",
  );
});

test("finds TypeScript comments but not // inside strings, templates or regexes", () => {
  const src = [
    `const url = "https://example.com"; // trailing`,
    "const t = `a ${b ? `//x` : '//'} // not a comment`;",
    `const r = /\\/\\/[a-z]/g;`,
    `/** block`,
    ` * more */`,
    `const d = a / b; // after division`,
  ].join("\n");
  assert.deepEqual(texts("x.ts", src), ["// trailing", "/** block\n * more */", "// after division"]);
});

test("finds Swift comments, nested blocks, and skips raw and multi-line strings", () => {
  const src = [
    `let a = "// no" // yes`,
    `let b = #"raw "// no""#`,
    `let c = """`,
    `  // no`,
    `  """`,
    `/* outer /* inner */ still */`,
  ].join("\n");
  assert.deepEqual(texts("x.swift", src), ["// yes", "/* outer /* inner */ still */"]);
});

test("finds shell comments but not shebangs, $#, quoted # or heredoc bodies", () => {
  const src = ["#!/bin/bash", "# one", `echo "# no" $# # two`, "cat <<EOF", "# no", "EOF"].join("\n");
  assert.deepEqual(texts("x.sh", src), ["# one", "# two"]);
});
