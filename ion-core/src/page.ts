import type { Board, Thread } from "./board.js";

export function boardView(board: Board, running: (threadId: string) => boolean) {
  return {
    counts: board.counts(),
    threads: board.recent(7 * 24 * 60 * 60 * 1000).map((thread) => ({
      ...thread,
      running: running(thread.id),
      items: board.itemsOf(thread.id).slice(-6),
    })),
  };
}

export function terminalCommand(thread: Thread): string | undefined {
  if (!thread.sessionId || !/^[\w-]+$/.test(thread.sessionId)) return undefined;
  return `cd '${thread.cwd.replace(/'/g, `'\\''`)}' && claude --resume ${thread.sessionId}`;
}

export const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ion</title>
<style>
  :root { color-scheme: light dark; --line: color-mix(in srgb, currentColor 14%, transparent); --soft: color-mix(in srgb, currentColor 60%, transparent); }
  body { font: 16px/1.45 -apple-system, system-ui, sans-serif; margin: 0 auto; max-width: 720px; padding: 28px 18px 80px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  #counts { color: var(--soft); margin-bottom: 22px; }
  article { border-top: 1px solid var(--line); padding: 16px 0; }
  article.target { background: color-mix(in srgb, currentColor 5%, transparent); margin: 0 -12px; padding: 16px 12px; border-radius: 10px; }
  .head { display: flex; gap: 10px; align-items: baseline; }
  .name { font-weight: 600; flex: 1; }
  .state { font-size: 13px; color: var(--soft); white-space: nowrap; }
  .state.needs_you { color: #c2410c; font-weight: 600; }
  .state.failed { color: #b91c1c; }
  .request { color: var(--soft); font-size: 14px; margin: 2px 0 8px; }
  .item { white-space: pre-wrap; margin: 8px 0; overflow-wrap: anywhere; }
  .item.question { font-weight: 600; }
  .item small { display: block; font-weight: 400; color: var(--soft); }
  form { display: flex; gap: 8px; margin-top: 10px; }
  input { flex: 1; font: inherit; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: inherit; min-width: 0; }
  button { font: inherit; padding: 8px 12px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: inherit; cursor: pointer; }
  .tools { display: flex; gap: 8px; margin-top: 8px; }
  .tools button { font-size: 13px; padding: 5px 10px; color: var(--soft); }
</style>
<h1>Ion</h1>
<div id="counts"></div>
<main id="threads"></main>
<script>
  const key = new URLSearchParams(location.search).get("k") || "";
  const words = { needs_you: "Needs you", working: "Working", done: "Done", failed: "Failed", stopped: "Stopped" };
  const drafts = {};
  const api = (path, body) => fetch(path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const when = (at) => new Date(at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

  function card(thread) {
    const box = el("article");
    box.id = thread.id;
    if (location.hash.slice(1) === thread.id) box.classList.add("target");
    const head = el("div", "head");
    head.append(el("div", "name", thread.name), el("div", "state " + thread.state, words[thread.state] + " · " + when(thread.updatedAt)));
    box.append(head, el("div", "request", thread.request));
    for (const item of thread.items) {
      const line = el("div", "item " + item.kind, item.text);
      if (item.answer) line.append(el("small", "", "You answered: " + item.answer));
      else if (!item.heardAt) line.append(el("small", "", "Not heard yet"));
      box.append(line);
    }
    const form = el("form");
    const input = el("input");
    input.placeholder = thread.state === "needs_you" ? "Your answer" : "Tell this thread something";
    input.value = drafts[thread.id] || "";
    input.oninput = () => { drafts[thread.id] = input.value; };
    form.append(input, el("button", "", thread.state === "needs_you" ? "Answer" : "Send"));
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (!input.value.trim()) return;
      const sent = input.value;
      drafts[thread.id] = "";
      await api("/threads/" + thread.id + "/tell", { words: sent });
      refresh(true);
    };
    const tools = el("div", "tools");
    const open = el("button", "", "Open the session in Terminal");
    open.onclick = () => api("/threads/" + thread.id + "/terminal", {}).then(() => refresh(true));
    tools.append(open);
    if (thread.state === "working" || thread.state === "needs_you") {
      const stop = el("button", "", "Stop");
      stop.onclick = () => api("/threads/" + thread.id + "/stop", {}).then(() => refresh(true));
      tools.append(stop);
    }
    box.append(form, tools);
    return box;
  }

  let last = "";
  async function refresh(force) {
    const res = await api("/board.json");
    if (!res.ok) { document.getElementById("counts").textContent = "Can't reach Ion (" + res.status + ")."; return; }
    const raw = await res.text();
    if (!force && (raw === last || document.activeElement?.tagName === "INPUT")) return;
    last = raw;
    const view = JSON.parse(raw);
    const c = view.counts;
    document.getElementById("counts").textContent = c.needsYou + " waiting for you · " + c.working + " working · " + c.unheard + " not heard yet";
    document.getElementById("threads").replaceChildren(...view.threads.map(card));
  }
  refresh(true);
  setInterval(refresh, 2000);
</script>
</html>
`;
