import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { readJson } from "./util.js";

export type ComputerUseMode = "off" | "look" | "control";
export type Session = "on-screen" | "background";
export type ActionKind = "read" | "navigate" | "write";

export const COMPUTER_USE_PREFIX = "mcp__computer-use__";
const SERVER = COMPUTER_USE_PREFIX.slice(0, -2);

const READ_ACTIONS = new Set(["screenshot", "zoom", "cursor_position", "wait", "list_granted_applications", "get_frontmost_application"]);
const NAVIGATE_ACTIONS = new Set(["scroll", "mouse_move", "open_application", "switch_application"]);
const WRITE_ACTIONS = ["left_click", "right_click", "middle_click", "double_click", "triple_click", "left_click_drag", "left_mouse_down", "left_mouse_up", "type", "key", "hold_key"];
const REQUEST_ACCESS = "request_access";

export function actionKind(action: string): ActionKind {
  if (READ_ACTIONS.has(action)) return "read";
  if (NAVIGATE_ACTIONS.has(action)) return "navigate";
  return "write";
}

export const BLOCKED_APPS: { id: string; why: string }[] = [
  { id: "com.apple.keychainaccess", why: "it holds passwords" },
  { id: "com.apple.Passwords", why: "it holds passwords" },
  { id: "com.1password.1password", why: "it holds passwords" },
  { id: "com.agilebits.onepassword7", why: "it holds passwords" },
  { id: "com.bitwarden.desktop", why: "it holds passwords" },
  { id: "com.apple.Terminal", why: "it can run any command" },
  { id: "com.googlecode.iterm2", why: "it can run any command" },
  { id: "com.mitchellh.ghostty", why: "it can run any command" },
  { id: "dev.warp.Warp-Stable", why: "it can run any command" },
  { id: "com.apple.ScriptEditor2", why: "it can run any script" },
  { id: "com.apple.systempreferences", why: "it changes the Mac's settings and permissions" },
  { id: "com.apple.Settings", why: "it changes the Mac's settings and permissions" },
  { id: "com.anthropic.claudefordesktop", why: "it is Claude itself" },
  { id: "dev.ion.ear", why: "it is Ion itself" },
];

const BLOCKED_NAMES = /\b(keychain|password|1password|bitwarden|bank|banking|trading|broker|wallet|crypto|paypal|terminal|iterm|ghostty|warp|script editor|system settings|system preferences)\b/i;

export interface AllowedApp {
  id: string;
  name?: string;
  access?: "view" | "navigate";
}

export interface Allowlist {
  apps: AllowedApp[];
}

export const DEFAULT_ALLOWLIST: Allowlist = {
  apps: [
    { id: "com.anysphere.sand", name: "Grok Bot", access: "navigate" },
    { id: "notion.id", name: "Notion", access: "navigate" },
    { id: "com.figma.Desktop", name: "Figma", access: "navigate" },
    { id: "com.apple.MobileSMS", name: "Messages", access: "navigate" },
  ],
};

export const ALLOWLIST_FILE = () => join(config.home, "computer-use.json");

export function loadAllowlist(file = ALLOWLIST_FILE()): Allowlist {
  if (!existsSync(file)) return { apps: DEFAULT_ALLOWLIST.apps.map((a) => ({ ...a })) };
  const raw = readJson<{ apps?: unknown }>(file, {});
  const apps = Array.isArray(raw.apps) ? raw.apps : [];
  return {
    apps: apps
      .filter((a): a is AllowedApp => !!a && typeof (a as AllowedApp).id === "string" && (a as AllowedApp).id.trim() !== "")
      .map((a) => ({ id: a.id.trim(), name: typeof a.name === "string" ? a.name : undefined, access: a.access === "view" ? "view" : "navigate" })),
  };
}

export function parseMode(value: string | undefined): { mode: ComputerUseMode; warning?: string } {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "" || v === "look" || v === "on" || v === "1") return { mode: "look" };
  if (v === "off" || v === "0") return { mode: "off" };
  if (v === "control" || v === "act") return { mode: "control" };
  return { mode: "off", warning: `ION_COMPUTER_USE="${value}" isn't one of look, control, off; computer use stays off.` };
}

export function blockedReason(app: { id?: string; name?: string }): string | undefined {
  const hit = BLOCKED_APPS.find((b) => app.id && b.id.toLowerCase() === app.id.toLowerCase());
  if (hit) return hit.why;
  if (app.name && BLOCKED_NAMES.test(app.name)) return "it's a kind of app Ion never controls (passwords, money, shells or system settings)";
  if (app.id && BLOCKED_NAMES.test(app.id.replace(/[.-]/g, " "))) return "it's a kind of app Ion never controls (passwords, money, shells or system settings)";
  return undefined;
}

const ACTS_AS_USER = /\b(send|submit|post|publish|share|reply|forward|delete|remove|trash|erase|empty|buy|purchase|pay|transfer|order|accept|decline|invite|sign ?out|log ?out|save|apply|confirm|allow|install|update)\b/i;

export type ComputerVerdict = { kind: "allow" } | { kind: "deny"; reason: string } | { kind: "ask"; question: string; risky: true; always: true };

export interface ComputerContext {
  mode: ComputerUseMode;
  session: Session;
  allowlist: Allowlist;
  app?: { id?: string; name?: string };
  appCheckedAtAccess?: boolean;
}

function describe(action: string, input: Record<string, unknown>): string {
  const target = [input.element, input.label, input.target, input.description].find((x) => typeof x === "string" && x.trim()) as string | undefined;
  const text = typeof input.text === "string" ? input.text : undefined;
  if (/click/.test(action)) return target ? `click "${target}"` : "click";
  if (action === "type") return text ? `type "${text.length > 60 ? text.slice(0, 60) + "…" : text}"` : "type text";
  if (action === "key" || action === "hold_key") return text ? `press ${text}` : "press a key";
  if (/drag/.test(action)) return "drag";
  return action.replace(/_/g, " ");
}

export function requestedApps(input: Record<string, unknown>): { id?: string; name?: string }[] {
  const raw = Array.isArray(input.apps) ? input.apps : Array.isArray(input.applications) ? input.applications : input.app !== undefined ? [input.app] : [];
  const out: { id?: string; name?: string }[] = [];
  for (const a of raw) {
    if (typeof a === "string" && a.trim()) out.push({ id: a.trim(), name: a.trim() });
    else if (a && typeof a === "object") {
      const o = a as Record<string, unknown>;
      const id = [o.bundleId, o.bundle_id, o.id].find((x) => typeof x === "string" && x.trim()) as string | undefined;
      const name = [o.name, o.displayName, o.app].find((x) => typeof x === "string" && x.trim()) as string | undefined;
      if (id || name) out.push({ id: id?.trim(), name: name?.trim() });
    }
  }
  return out;
}

function findAllowed(list: Allowlist, app: { id?: string; name?: string }): AllowedApp | undefined {
  const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  return list.apps.find((a) => eq(a.id, app.id) || eq(a.name, app.name) || eq(a.name, app.id));
}

function checkApp(list: Allowlist, app: { id?: string; name?: string }): { deny: string } | { allowed: AllowedApp } {
  const label = app.name ?? app.id;
  const blocked = blockedReason(app);
  if (blocked) return { deny: `${label} is never controlled by Ion: ${blocked}.` };
  const allowed = findAllowed(list, app);
  if (!allowed) return { deny: `${label} isn't on the computer-use allowlist (~/.ion/computer-use.json). The user can add it; see docs/computer-use.md.` };
  return { allowed };
}

const LOOK_ONLY =
  "Computer use is in look-only mode: looking and navigating only, no clicks, typing or key presses. Full control is off; the user can turn it on with ION_COMPUTER_USE=control, and every click and keystroke is then asked.";

export function computerStep(action: string, input: Record<string, unknown>, ctx: ComputerContext): ComputerVerdict {
  if (ctx.mode === "off") return { kind: "deny", reason: "Computer use is off (ION_COMPUTER_USE). Use app scripting or Claude in Chrome instead, or say it can't be done without it." };
  if (ctx.session !== "on-screen")
    return { kind: "deny", reason: "Computer use only runs in on-screen sessions, never in background tasks. Say the user can open this task with \"my controls\" to do it on screen." };

  if (action === REQUEST_ACCESS) {
    const apps = requestedApps(input);
    if (apps.length === 0) return { kind: "deny", reason: "Can't tell which apps this asks for, so it isn't allowed." };
    for (const app of apps) {
      const r = checkApp(ctx.allowlist, app);
      if ("deny" in r) return { kind: "deny", reason: r.deny };
    }
    return { kind: "allow" };
  }

  let allowed: AllowedApp | undefined;
  let label = "the app";
  if (!ctx.appCheckedAtAccess) {
    const app = ctx.app;
    if (!app || (!app.id && !app.name)) return { kind: "deny", reason: "Can't tell which app this would land on, so it isn't allowed." };
    const r = checkApp(ctx.allowlist, app);
    if ("deny" in r) return { kind: "deny", reason: r.deny };
    allowed = r.allowed;
    label = app.name ?? r.allowed.name ?? app.id!;
  }

  const kind = actionKind(action);
  if (kind === "read") return { kind: "allow" };
  if (kind === "navigate") {
    if (allowed?.access === "view") return { kind: "deny", reason: `${label} is view-only on the allowlist: looking is fine, ${action.replace(/_/g, " ")} isn't.` };
    return { kind: "allow" };
  }
  if (ctx.mode === "look") return { kind: "deny", reason: LOOK_ONLY };
  const what = describe(action, input);
  const acts = ACTS_AS_USER.test(JSON.stringify(input));
  return { kind: "ask", question: `${what} in ${label}${acts ? ", which acts as you" : ""}`, risky: true, always: true };
}

export function onScreenPermissions(mode: ComputerUseMode): { allow?: string[]; ask?: string[]; deny?: string[] } {
  if (mode === "off") return { deny: [SERVER] };
  const allow = [...READ_ACTIONS, ...NAVIGATE_ACTIONS].map((a) => COMPUTER_USE_PREFIX + a);
  const writes = WRITE_ACTIONS.map((a) => COMPUTER_USE_PREFIX + a);
  return mode === "look" ? { allow, deny: writes } : { allow, ask: writes };
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function hookCommand(mode: ComputerUseMode): string {
  const script = fileURLToPath(new URL("../scripts/computer-use-hook.ts", import.meta.url));
  return [process.execPath, "--import", import.meta.resolve("tsx"), script, mode].map(shellQuote).join(" ");
}

export function onScreenSettings(mode: ComputerUseMode, hook = hookCommand(mode)): Record<string, unknown> {
  const permissions = onScreenPermissions(mode);
  if (mode === "off") return { permissions };
  return { permissions, hooks: { PreToolUse: [{ matcher: `${COMPUTER_USE_PREFIX}.*`, hooks: [{ type: "command", command: hook }] }] } };
}

export function hookDecision(event: { tool_name?: unknown; tool_input?: unknown }, mode: ComputerUseMode, allowlist: Allowlist): { hookSpecificOutput: { hookEventName: "PreToolUse"; permissionDecision: "allow" | "deny" | "ask"; permissionDecisionReason: string } } {
  const out = (permissionDecision: "allow" | "deny" | "ask", permissionDecisionReason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision, permissionDecisionReason } });
  const tool = typeof event.tool_name === "string" ? event.tool_name : "";
  if (!tool.startsWith(COMPUTER_USE_PREFIX)) return out("ask", "Not a computer-use tool Ion knows.");
  const input = event.tool_input && typeof event.tool_input === "object" ? (event.tool_input as Record<string, unknown>) : {};
  const v = computerStep(tool.slice(COMPUTER_USE_PREFIX.length), input, { mode, session: "on-screen", allowlist, appCheckedAtAccess: true });
  if (v.kind === "allow") return out("allow", `Ion: allowed in ${mode} mode.`);
  if (v.kind === "deny") return out("deny", v.reason);
  return out("ask", `Ion asks: ${v.question}?`);
}

export type ProblemCode = "off" | "not-macos" | "macos-too-old" | "background" | "no-screen-recording" | "no-accessibility" | "empty-allowlist" | "check-failed";

export interface Problem {
  code: ProblemCode;
  message: string;
  fix: string;
}

export interface EnvDeps {
  platform: NodeJS.Platform;
  darwinRelease: string;
  screenRecording(): Promise<boolean>;
  accessibility(): Promise<boolean>;
}

const MIN_DARWIN = 23;

const jxa = (script: string) =>
  new Promise<boolean>((resolve, reject) =>
    execFile("osascript", ["-l", "JavaScript", "-e", script], { timeout: 10_000 }, (err, out, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(out.trim() === "true"),
    ),
  );

export const macDeps: EnvDeps = {
  platform: process.platform,
  darwinRelease: release(),
  screenRecording: () => jxa(`ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]); String($.CGPreflightScreenCaptureAccess())`),
  accessibility: () => jxa(`ObjC.import("ApplicationServices"); String($.AXIsProcessTrusted())`),
};

export interface EnvReport {
  ready: boolean;
  problems: Problem[];
}

export async function checkEnvironment(ctx: { mode: ComputerUseMode; session: Session; allowlist: Allowlist }, deps: EnvDeps = macDeps): Promise<EnvReport> {
  const problems: Problem[] = [];
  if (ctx.mode === "off") problems.push({ code: "off", message: "Computer use is off.", fix: "Remove ION_COMPUTER_USE=off from ion-core/.env (look-only is the default) and restart Ion." });
  if (deps.platform !== "darwin") {
    problems.push({ code: "not-macos", message: "Computer use only works on a Mac.", fix: "Run Ion on macOS 14 or later." });
    return { ready: false, problems };
  }
  const major = Number.parseInt(deps.darwinRelease, 10);
  if (!Number.isFinite(major) || major < MIN_DARWIN)
    problems.push({ code: "macos-too-old", message: "This version of macOS is too old for computer use.", fix: "Update to macOS 14 or later." });
  if (ctx.session !== "on-screen")
    problems.push({ code: "background", message: "Computer use doesn't run in background tasks.", fix: 'Say "my controls" to open the task on screen.' });
  const check = async (fn: () => Promise<boolean>, code: ProblemCode, message: string, pane: string) => {
    try {
      if (!(await fn())) problems.push({ code, message, fix: `Allow it in System Settings > Privacy & Security > ${pane}, then run ./ion restart.` });
    } catch (e) {
      problems.push({ code: "check-failed", message: `Couldn't check ${pane}: ${(e as Error).message}`, fix: `Check System Settings > Privacy & Security > ${pane} by hand.` });
    }
  };
  await check(deps.screenRecording, "no-screen-recording", "Ion can't see the screen: Screen Recording isn't allowed.", "Screen Recording");
  await check(deps.accessibility, "no-accessibility", "Ion can't read or click app windows: Accessibility isn't allowed.", "Accessibility");
  if (ctx.allowlist.apps.length === 0)
    problems.push({ code: "empty-allowlist", message: "No apps are allowed for computer use yet.", fix: "List apps in ~/.ion/computer-use.json, or delete it to get the default list; see docs/computer-use.md." });
  return { ready: problems.length === 0, problems };
}

export function envReportText(r: EnvReport, mode: ComputerUseMode = "look"): string {
  if (r.ready)
    return mode === "control"
      ? "computer use: ready, full control (look and navigate; every click and keystroke is asked)"
      : "computer use: ready, look-only (look and navigate; no clicks or keystrokes)";
  return ["computer use: not available", ...r.problems.map((p) => `  - ${p.message} ${p.fix}`)].join("\n");
}

export function currentMode(): ComputerUseMode {
  return parseMode(config.computerUse).mode;
}
