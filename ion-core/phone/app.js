import { Ear } from "./voice.js";

const $ = (id) => document.getElementById(id);
const fragment = new URLSearchParams(location.hash.slice(1)).get("token");
if (fragment) {
  localStorage.setItem("ion-token", fragment);
  history.replaceState(null, "", location.pathname);
}
let token = localStorage.getItem("ion-token");
let open;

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
const ORDER = { needs_you: 0, working: 1, ready: 2 };
const SPOKEN = { idle: "Tap to talk", listening: "Listening", user_speaking: "Listening", agent_speaking: "Ion is speaking" };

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

async function refresh() {
  try {
    const [threads, status] = await Promise.all([api("/phone/board"), api("/status")]);
    const parts = [];
    if (status.pendingDecisions) parts.push(`${status.pendingDecisions} need${status.pendingDecisions === 1 ? "s" : ""} you`);
    if (status.runningTasks) parts.push(`${status.runningTasks} working`);
    if (status.unheard) parts.push(`${status.unheard} new`);
    $("counts").textContent = parts.join(" · ");
    threads.sort((a, b) => (ORDER[a.state] ?? 3) - (ORDER[b.state] ?? 3) || b.at - a.at);
    $("threads").replaceChildren(
      ...threads.map((t) =>
        el(
          "li",
          { className: `thread ${t.state}`, onclick: () => show(t.thread) },
          el("span", { className: "name" }, t.name),
          el("span", { className: "meta" }, [STATES[t.state] ?? t.state, t.host !== "ion" ? t.host : "", t.channel !== "general" ? t.channel : "", ago(t.at)].filter(Boolean).join(" · ")),
        ),
      ),
    );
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

const compose = (form, thread) => async (e) => {
  e.preventDefault();
  const input = form.querySelector("input");
  const words = input.value.trim();
  if (!words) return;
  input.disabled = true;
  try {
    await api("/phone/say", { method: "POST", body: JSON.stringify({ thread: thread(), words }) });
    input.value = "";
    await refresh();
  } catch (err) {
    fail(err.message);
  } finally {
    input.disabled = false;
  }
};

function start() {
  $("app").hidden = false;
  const ear = new Ear(token, {
    core: (up) => $("link").classList.toggle("up", up),
    state: (state, gate) => {
      $("state").textContent = gate && state === "idle" ? "Listening" : SPOKEN[state];
      document.body.dataset.voice = gate ? state : "idle";
    },
    line: (role, text) => {
      $("lines").append(el("li", { className: role }, text));
      while ($("lines").children.length > 4) $("lines").firstElementChild.remove();
    },
    error: fail,
  });
  $("talk").onclick = () => ear.press();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) ear.close("hidden");
    else refresh();
  });
  $("ask").onsubmit = compose($("ask"), () => undefined);
  $("reply").onsubmit = compose($("reply"), () => open);
  $("back").onclick = () => {
    open = undefined;
    $("sheet").hidden = true;
  };
  refresh();
  setInterval(() => !document.hidden && refresh(), 5000);
}

if (token) start();
else {
  $("setup").hidden = false;
  $("setup-form").onsubmit = (e) => {
    e.preventDefault();
    token = $("token").value.trim();
    if (!token) return;
    localStorage.setItem("ion-token", token);
    $("setup").hidden = true;
    start();
  };
}
