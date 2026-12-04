import { test } from "node:test";
import assert from "node:assert/strict";
import { commentsIn, countLines, currentCounts, ratchetViolations, readBaseline } from "../scripts/comments.js";

const texts = (file: string, src: string) => commentsIn(file, src).map((c) => c.text);

test("no file has more comments than comments-baseline.json allows", () => {
  const { grew } = ratchetViolations(currentCounts(), readBaseline());
  assert.deepEqual(
    grew,
    [],
    "New comments. Ion's code has no comments: delete them, put a decision in the commit message, or file an issue for a shortcut. See docs/development.md#comments and the /delete-comment skill.",
  );
});

test("the baseline goes down when comments are deleted", () => {
  const { shrank } = ratchetViolations(currentCounts(), readBaseline());
  assert.deepEqual(shrank, [], "Fewer comments than the baseline allows. Run `npm run comments -- --update` to lock it in.");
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

test("counts only lines that hold nothing but a comment", () => {
  const src = ["// one", "code(); // trailing", "/* two", "   three */"].join("\n");
  assert.equal(countLines(commentsIn("x.ts", src)), 3);
});
