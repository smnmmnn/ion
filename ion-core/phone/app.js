import { Ear } from "./voice.js";

const $ = (id) => document.getElementById(id);
const clean = (t) => (t ?? "").replace(/[^A-Za-z0-9_-]/g, "");
const fragment = clean(new URLSearchParams(location.hash.slice(1)).get("token"));
if (fragment) localStorage.setItem("ion-token", fragment);
if (location.hash) history.replaceState(null, "", location.pathname);
let token = clean(localStorage.getItem("ion-token"));
let open;
let threads = [];
let status = {};
let up = false;
let elsewhere = false;
let voice = { state: "idle", gate: false };
let filter = localStorage.getItem("ion-filter") ?? "running";
let cleared = Number(localStorage.getItem("ion-cleared") ?? 0);

const api = async (path, init = {}) => {
  const res = await fetch(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  if (res.status === 401) {
    localStorage.removeItem("ion-token");
    location.reload();
  }
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body;
};

const STATES = { needs_you: "Needs you", working: "Working", ready: "Waiting for an agent", done: "Done", failed: "Failed", stopped: "Stopped" };
const FILTERS = { running: ["needs_you", "working", "ready"], finished: ["done"], failed: ["failed", "stopped"] };
const EMPTY = { running: "Nothing running.", finished: "Nothing finished yet.", failed: "Nothing failed." };
const ORDER = { needs_you: 0, working: 1, ready: 2 };
const SPOKEN = { listening: "Listening", user_speaking: "Listening", agent_speaking: "Ion is speaking" };

const ago = (at) => {
  const s = Math.max(0, (Date.now() - new Date(at).getTime()) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

const fail = (message) => {
  $("error").textContent = message;
  $("error").hidden = false;
  clearTimeout(fail.timer);
  fail.timer = setTimeout(() => ($("error").hidden = true), 6000);
};

const gone = (t) => FILTERS.failed.includes(t.state) && t.at <= cleared;
const look = (t) => (t.state === "working" && t.host !== "ion" ? "peer" : t.state);

function header() {
  const signal = $("signal");
  const counts = [];
  if (status.pendingDecisions) counts.push(`${status.pendingDecisions} need${status.pendingDecisions === 1 ? "s" : ""} you`);
  if (status.runningTasks) counts.push(`${status.runningTasks} working`);
  const failed = threads.filter((t) => t.state === "failed" && Date.now() - t.at < 3600_000).length;
  if (failed) counts.push(`${failed} failed`);
  let text = counts.join(" · ") || "All quiet";
  let tone = status.pendingDecisions ? "needs_you" : failed ? "failed" : status.runningTasks ? "working" : "";
  if (voice.gate) [text, tone] = [SPOKEN[voice.state] ?? "Listening", "talking"];
  if (!up) [text, tone] = [elsewhere ? "Open on another screen · tap to use here" : "Mac offline", ""];
  signal.textContent = text;
  signal.className = tone;
  const frame = status.light ?? [];
  $("matrix").classList.toggle("down", !up);
  [...$("matrix").children].forEach((cell, n) => {
    const p = frame[n];
    cell.className = p ? `lit ${p.effect}` : "";
    cell.style.setProperty("--c", p ? `#${p.color}` : "");
  });
  for (const glow of $("matrix").getAnimations({ subtree: true })) glow.startTime = 0;
  $("badge").hidden = !status.pendingDecisions;
  $("badge").textContent = status.pendingDecisions ?? "";
}

function list() {
  const shown = threads.filter((t) => FILTERS[filter].includes(t.state)).sort((a, b) => (ORDER[a.state] ?? 3) - (ORDER[b.state] ?? 3) || b.at - a.at);
  for (const button of $("filters").children) {
    button.setAttribute("aria-selected", button.dataset.filter === filter);
    button.querySelector(".n").textContent = threads.filter((t) => FILTERS[button.dataset.filter].includes(t.state)).length || "";
  }
  $("threads").replaceChildren(
    ...shown.map((t) =>
      el(
        "li",
        { className: `thread ${look(t)}`, onclick: () => show(t.thread) },
        el(
          "span",
          { className: "text" },
          el("span", { className: "name" }, t.name),
          el("span", { className: "meta" }, [STATES[t.state] ?? t.state, t.host !== "ion" ? t.host : "", t.channel !== "general" ? t.channel : "", ago(t.at)].filter(Boolean).join(" · ")),
        ),
      ),
    ),
  );
  $("empty").hidden = shown.length > 0;
  $("empty").textContent = EMPTY[filter];
  $("clear").hidden = filter !== "failed" || !shown.length;
}

async function refresh() {
  try {
    let all;
    [all, status] = await Promise.all([api("/phone/board"), api("/status")]);
    threads = all.filter((t) => !gone(t));
    header();
    list();
    if (open) await show(open, true);
  } catch (err) {
    fail(err.message);
  }
}

async function show(id, quiet) {
  open = id;
  const t = await api(`/phone/thread?id=${encodeURIComponent(id)}`);
  if (open !== id) return;
  $("sheet-name").textContent = t.name;
  $("sheet-meta").textContent = [STATES[t.state] ?? t.state, t.host !== "ion" ? `hosted by ${t.host}` : ""].filter(Boolean).join(" · ");
  const rows = [{ id: "request", by: "you", kind: "request", text: t.request }, ...t.messages];
  $("messages").replaceChildren(
    ...rows.map((m) =>
      el("li", { className: `message ${m.kind}${m.for === "agents" ? " agents" : ""}` }, el("span", { className: "who" }, label(m)), el("p", {}, m.text)),
    ),
  );
  const asking = t.messages.some((m) => m.kind === "question" && m.for !== "agents" && !t.messages.some((a) => a.to === m.id));
  $("reply").querySelector("input").placeholder = asking ? "Answer" : t.state === "done" ? "Follow up" : "Tell it something";
  if (!quiet) {
    $("sheet").hidden = false;
    $("messages").lastElementChild?.scrollIntoView();
  }
}

const label = (m) =>
  ({ request: "You asked", question: m.for === "agents" ? `${m.by} asks the agents` : `${m.by} asks you`, result: `${m.by} · result`, failure: `${m.by} · failed`, answer: `${m.by === "user" ? "You" : m.by} answered`, told: "You said" })[m.kind] ?? `${m.by} · ${m.kind}`;

const chat = JSON.parse(localStorage.getItem("ion-chat") ?? "[]");
const day = (at) => new Date(at).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });

function line(role, text) {
  chat.push({ role, text, at: Date.now() });
  chat.splice(0, chat.length - 200);
  localStorage.setItem("ion-chat", JSON.stringify(chat));
  lines();
}

function lines() {
  const items = [];
  let last;
  for (const m of chat) {
    if (day(m.at) !== last) items.push(el("li", { className: "day" }, (last = day(m.at))));
    items.push(el("li", { className: m.role }, m.text));
  }
  $("lines").replaceChildren(...items);
  $("quiet").hidden = chat.length > 0;
  if (!$("chat").hidden) scrollTo(0, document.body.scrollHeight);
}

const TABS = ["tasks", "chat"];
let current;

function tab(name) {
  $("tabs").style.setProperty("--x", `${TABS.indexOf(name) * 100}%`);
  for (const button of document.querySelectorAll(".tab")) {
    button.classList.toggle("on", button.dataset.tab === name);
    button.setAttribute("aria-selected", button.dataset.tab === name);
  }
  if (name === current) return scrollTo({ top: name === "chat" ? document.body.scrollHeight : 0, behavior: "smooth" });
  current = name;
  $("chat").hidden = name !== "chat";
  $("tasks").hidden = name !== "tasks";
  scrollTo(0, name === "chat" ? document.body.scrollHeight : 0);
}

function slide(bar) {
  let from;
  const at = (e) => {
    const box = bar.getBoundingClientRect();
    const span = (box.width - 8) / TABS.length;
    return Math.min(Math.max(e.clientX - box.left - 4 - span / 2, 0), span * (TABS.length - 1)) / span;
  };
  const end = (e, pick) => {
    if (from === undefined) return;
    bar.classList.remove("held", "dragging");
    tab(pick ? TABS[Math.round(at(e))] : current);
    from = undefined;
  };
  bar.onpointerdown = (e) => {
    from = e.clientX;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add("held");
  };
  bar.onpointermove = (e) => {
    if (from === undefined) return;
    if (Math.abs(e.clientX - from) > 6) bar.classList.add("dragging");
    bar.style.setProperty("--x", `${at(e) * 100}%`);
  };
  bar.onpointerup = (e) => end(e, true);
  bar.onpointercancel = (e) => end(e, false);
}

const compose = (form, thread, after) => async (e) => {
  e.preventDefault();
  const input = form.querySelector("input");
  const words = input.value.trim();
  if (!words) return;
  input.disabled = true;
  try {
    const said = await api("/phone/say", { method: "POST", body: JSON.stringify({ thread: thread(), words }) });
    input.value = "";
    after?.(words, said);
    await refresh();
  } catch (err) {
    fail(err.message);
  } finally {
    input.disabled = false;
  }
};

function start() {
  $("app").hidden = false;
  $("matrix").replaceChildren(...Array.from({ length: 25 }, () => el("i")));
  header();
  const ear = new Ear(token, {
    core: (on, replaced = false) => {
      up = on;
      elsewhere = replaced;
      header();
    },
    state: (state, gate) => {
      voice = { state, gate };
      document.body.dataset.voice = gate ? state : "idle";
      header();
    },
    line,
    error: fail,
  });
  $("talk").onclick = () => ear.press();
  $("signal").onclick = () => ear.resume();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) ear.close("hidden");
    else {
      ear.resume();
      refresh();
    }
  });
  for (const button of document.querySelectorAll(".tab")) button.onclick = (e) => e.detail === 0 && tab(button.dataset.tab);
  slide($("tabs"));
  for (const button of $("filters").children)
    button.onclick = () => {
      filter = button.dataset.filter;
      localStorage.setItem("ion-filter", filter);
      list();
    };
  $("ask").onsubmit = compose($("ask"), () => undefined, (words, said) => {
    line("user", words);
    if (said.thread) line("note", "Started a task. It is under Tasks.");
  });
  $("reply").onsubmit = compose($("reply"), () => open);
  $("clear").onclick = () => {
    cleared = Math.max(cleared, ...threads.filter((t) => FILTERS.failed.includes(t.state)).map((t) => t.at));
    localStorage.setItem("ion-cleared", cleared);
    threads = threads.filter((t) => !gone(t));
    header();
    list();
  };
  $("back").onclick = () => {
    open = undefined;
    $("sheet").hidden = true;
  };
  lines();
  tab("tasks");
  header();
  refresh();
  setInterval(() => !document.hidden && refresh(), 5000);
}

if (token) start();
else {
  $("setup").hidden = false;
  $("setup-form").onsubmit = (e) => {
    e.preventDefault();
    token = clean($("token").value.split("token=").pop());
    if (!token) return;
    localStorage.setItem("ion-token", token);
    $("setup").hidden = true;
    start();
  };
}
