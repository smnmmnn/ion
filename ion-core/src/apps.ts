import { execFile } from "node:child_process";
import { z } from "zod";

export type Tier = "read" | "local" | "outward";
export type Osascript = (script: string, payload: string) => Promise<string>;

type Verb<S extends z.ZodTypeAny = z.ZodTypeAny> = {
  app: string;
  about: string;
  args: S;
  tier: Tier;
  what: (a: z.infer<S>) => string;
  input?: (a: z.infer<S>) => Record<string, unknown>;
  script: string;
};

const verb = <S extends z.ZodTypeAny>(v: Verb<S>): Verb => v as unknown as Verb;

const words = z.string().trim().min(1);
const id = words.describe("The id an earlier action returned.");
const date = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "an ISO date like 2026-12-11T09:00:00+01:00");
const list = z.union([z.string(), z.array(z.string())]).transform((v) => (Array.isArray(v) ? v : v.split(",")).map((s) => s.trim()).filter(Boolean)).refine((v) => v.length > 0, "at least one");
const count = (fallback: number, most: number) => z.coerce.number().int().min(1).max(most).default(fallback);

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const html = (text: string) => text.split("\n").map((line) => `<div>${line.trim() ? escape(line) : "<br>"}</div>`).join("");
const jxa = (body: string) => `function run(argv) { const a = JSON.parse(argv[0]); ${body} }`;

const NOTE = `const N = Application("Notes"); const n = N.notes.byId(a.id); n.name();`;

export const VERBS: Record<string, Verb> = {
  "notes.search": verb({
    app: "Notes",
    about: "Find notes whose title or text contains the words.",
    args: z.object({ query: words, limit: count(10, 50) }),
    tier: "read",
    what: (a) => `search Notes for "${a.query}"`,
    script: jxa(`const N = Application("Notes"); const q = a.query;
      return JSON.stringify(N.notes.whose({ _or: [{ name: { _contains: q } }, { plaintext: { _contains: q } }] })().slice(0, a.limit).map((n) => ({ id: n.id(), name: n.name(), modified: n.modificationDate().toISOString() })));`),
  }),
  "notes.read": verb({
    app: "Notes",
    about: "Read one note as plain text.",
    args: z.object({ id }),
    tier: "read",
    what: () => "read a note",
    script: jxa(`${NOTE} return JSON.stringify({ id: n.id(), name: n.name(), text: n.plaintext() });`),
  }),
  "notes.create": verb({
    app: "Notes",
    about: "Make a new note. folder is optional (the default folder otherwise).",
    args: z.object({ title: words, body: z.string().default(""), folder: words.optional() }),
    tier: "local",
    what: (a) => `make the note "${a.title}"`,
    input: (a) => ({ ...a, html: `<div><h1>${escape(a.title)}</h1></div>${html(a.body)}` }),
    script: jxa(`const N = Application("Notes"); const acc = N.defaultAccount();
      const f = a.folder ? acc.folders.byName(a.folder) : acc.defaultFolder(); f.name();
      const n = N.Note({ body: a.html }); f.notes.push(n);
      return JSON.stringify({ id: n.id(), name: n.name() });`),
  }),
  "notes.append": verb({
    app: "Notes",
    about: "Add text to the end of a note.",
    args: z.object({ id, body: words }),
    tier: "local",
    what: () => "add to a note",
    input: (a) => ({ ...a, html: html(a.body) }),
    script: jxa(`${NOTE} n.body = n.body() + a.html; return JSON.stringify({ id: n.id(), name: n.name() });`),
  }),
  "notes.delete": verb({
    app: "Notes",
    about: "Delete a note. Ion asks the user first.",
    args: z.object({ id, title: words.describe("The note's title, so the user knows which one.") }),
    tier: "outward",
    what: (a) => `delete the note "${a.title}"`,
    script: jxa(`${NOTE} const name = n.name(); N.delete(n); return JSON.stringify({ deleted: name });`),
  }),
  "reminders.add": verb({
    app: "Reminders",
    about: "Add a reminder. due is an ISO date; list is optional (the default list otherwise).",
    args: z.object({ title: words, due: date.optional(), notes: z.string().optional(), list: words.optional() }),
    tier: "local",
    what: (a) => `add the reminder "${a.title}"`,
    script: jxa(`const R = Application("Reminders"); const l = a.list ? R.lists.byName(a.list) : R.defaultList(); l.name();
      const r = R.Reminder({ name: a.title }); l.reminders.push(r);
      if (a.due) r.dueDate = new Date(a.due); if (a.notes) r.body = a.notes;
      return JSON.stringify({ id: r.id(), name: r.name(), list: l.name() });`),
  }),
  "reminders.list": verb({
    app: "Reminders",
    about: "Open reminders, from one list or all.",
    args: z.object({ list: words.optional(), limit: count(30, 200) }),
    tier: "read",
    what: () => "read reminders",
    script: jxa(`const R = Application("Reminders"); const out = [];
      for (const l of a.list ? [R.lists.byName(a.list)] : R.lists()) {
        const open = l.reminders.whose({ completed: false }); const ids = open.id(), names = open.name(), dues = open.dueDate(), list = l.name();
        ids.forEach((id, i) => out.push({ id, name: names[i], list, ...(dues[i] && { due: dues[i].toISOString() }) }));
      }
      return JSON.stringify(out.slice(0, a.limit));`),
  }),
  "calendar.list": verb({
    app: "Calendar",
    about: "Events starting in the next days (1 by default), from one calendar or all.",
    args: z.object({ days: count(1, 31), calendar: words.optional() }),
    tier: "read",
    what: () => "read the calendar",
    script: jxa(`const C = Application("Calendar"); const from = new Date(); const to = new Date(from.getTime() + a.days * 864e5); const out = [];
      for (const c of a.calendar ? [C.calendars.byName(a.calendar)] : C.calendars())
        for (const e of c.events.whose({ _and: [{ startDate: { _greaterThan: from } }, { startDate: { _lessThan: to } }] })())
          out.push({ title: e.summary(), start: e.startDate().toISOString(), end: e.endDate().toISOString(), calendar: c.name(), ...(e.location() && { location: e.location() }) });
      return JSON.stringify(out.sort((x, y) => x.start.localeCompare(y.start)));`),
  }),
  "calendar.add": verb({
    app: "Calendar",
    about: "Add an event to the user's own calendar, with nobody invited. start and end are ISO dates.",
    args: z.object({ title: words, start: date, end: date, calendar: words.optional(), location: z.string().optional(), notes: z.string().optional() }),
    tier: "local",
    what: (a) => `add "${a.title}" to the calendar`,
    script: jxa(`const C = Application("Calendar"); const c = a.calendar ? C.calendars.byName(a.calendar) : C.calendars.whose({ writable: true })()[0]; c.name();
      const e = C.Event({ summary: a.title, startDate: new Date(a.start), endDate: new Date(a.end), ...(a.location && { location: a.location }), ...(a.notes && { description: a.notes }) });
      c.events.push(e); return JSON.stringify({ id: e.uid(), calendar: c.name() });`),
  }),
  "mail.send": verb({
    app: "Mail",
    about: "Send an email from Mail. recipients and cc are addresses, comma-separated. Ion asks the user first.",
    args: z.object({ recipients: list, subject: words, body: words, cc: list.optional() }),
    tier: "outward",
    what: (a) => `send an email to ${a.recipients.join(", ")} with the subject "${a.subject}"`,
    script: jxa(`const M = Application("Mail"); const m = M.OutgoingMessage({ subject: a.subject, content: a.body, visible: false }); M.outgoingMessages.push(m);
      for (const r of a.recipients) m.toRecipients.push(M.ToRecipient({ address: r }));
      for (const r of a.cc ?? []) m.ccRecipients.push(M.CcRecipient({ address: r }));
      m.send(); return JSON.stringify({ sent: true });`),
  }),
  open: verb({
    app: "the app",
    about: "Bring Notes, Reminders, Calendar or Mail to the front, or show one note.",
    args: z.object({ app: z.enum(["Notes", "Reminders", "Calendar", "Mail"]), note: id.optional() }),
    tier: "local",
    what: (a) => `open ${a.note ? "a note in Notes" : a.app}`,
    script: jxa(`if (a.note) Application("Notes").show(Application("Notes").notes.byId(a.note)); Application(a.app).activate(); return JSON.stringify({ opened: a.app });`),
  }),
};

export const catalog = () =>
  Object.entries(VERBS).map(([name, v]) => ({
    action: name,
    about: v.about,
    asksUserFirst: v.tier === "outward",
    args: Object.fromEntries(Object.entries((v.args as z.ZodObject<z.ZodRawShape>).shape).map(([k, s]) => [k, (s as z.ZodTypeAny).safeParse(undefined).success ? "optional" : "required"])),
  }));

export const osascript: Osascript = (script, payload) =>
  new Promise((resolve, reject) =>
    execFile("osascript", ["-l", "JavaScript", "-e", script, payload], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.trim());
      if (err.killed) return reject(new Error("The app took more than a minute to answer, so Ion stopped waiting. If macOS is asking whether Ion may control it, the user has to allow that once."));
      if (/-1743|not authori[sz]ed/i.test(stderr)) return reject(new Error("macOS hasn't allowed Ion to control this app yet. The user can allow it in System Settings, Privacy & Security, Automation, under node."));
      if (/-1728|can't get/i.test(stderr)) return reject(new Error("That note, list, folder or calendar wasn't found."));
      reject(new Error(stderr.trim().split("\n").at(-1)?.replace(/^.*execution error: /, "") || err.message));
    }),
  );

export function prepare(name: string, raw: unknown): { verb: Verb; args: Record<string, unknown>; payload: string } {
  const verb = VERBS[name];
  if (!verb) throw new Error(`There is no app action "${name}". The ones there are: ${Object.keys(VERBS).join(", ")}. If none fits, hand that step to the Mac host with start --to mac.`);
  const parsed = verb.args.safeParse(raw ?? {});
  if (!parsed.success) throw new Error(`${name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "args"} ${i.message}`).join("; ")}`);
  const args = parsed.data as Record<string, unknown>;
  return { verb, args, payload: JSON.stringify(verb.input ? verb.input(args) : args) };
}
