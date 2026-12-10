import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import type { Board } from "./board.js";
import { nameFor, type Threads } from "./threads.js";

const PAGE = new URL("../phone/", import.meta.url);
const FILES = new Set(["index.html", "app.js", "voice.js", "style.css", "manifest.webmanifest", "icon.svg", "icon.png"]);
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

export async function servePage(path: string, res: ServerResponse): Promise<boolean> {
  const name = path === "/" ? "index.html" : path.slice(1);
  if (!FILES.has(name)) return false;
  const body = await readFile(new URL(name, PAGE));
  res.writeHead(200, { "Content-Type": TYPES[extname(name)] ?? "application/octet-stream", "Cache-Control": "no-cache" }).end(body);
  return true;
}

const body = async (req: IncomingMessage) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw || "{}") as { thread?: string; words?: string };
};

export async function say(board: Board, threads: Threads, req: IncomingMessage) {
  const { thread, words } = await body(req);
  const text = words?.trim();
  if (!text) return { said: "nothing" };
  if (!thread) {
    const t = await threads.start(nameFor(text), text);
    return { thread: t.id, said: "started" };
  }
  const question = board.openQuestion(thread);
  if (question) await board.heard([question.id]);
  return { thread, said: await threads.tell(thread, text) };
}
