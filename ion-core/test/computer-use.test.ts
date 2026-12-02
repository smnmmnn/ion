import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
delete process.env.ION_COMPUTER_USE;
const cu = await import("../src/computer-use.js");
const { classify, isReadOnlyTool } = await import("../src/policy.js");
const { screenCommand } = await import("../src/controls.js");
const { SCREEN_PROBES } = await import("../src/permissions.js");

type Mode = import("../src/computer-use.js").ComputerUseMode;
const XCODE = { id: "com.apple.dt.Xcode", name: "Xcode" };
const allow = (...apps: { id: string; name?: string; access?: "view" | "navigate" }[]) => ({ apps });
const onScreen = (app = XCODE, allowlist = allow({ id: XCODE.id }), mode: Mode = "control") => ({ mode, session: "on-screen" as const, allowlist, app });
const kind = (v: { kind: string }) => v.kind;
const reason = (v: unknown) => (v as { reason: string }).reason;

test("look-only by default; full control only when asked for; typos turn it off", () => {
  assert.equal(cu.currentMode(), "look");
  assert.deepEqual(cu.parseMode(undefined), { mode: "look" });
  assert.equal(cu.parseMode("on").mode, "look");
  assert.equal(cu.parseMode("off").mode, "off");
  assert.equal(cu.parseMode("control").mode, "control");
  assert.equal(cu.parseMode("act").mode, "control");
  const typo = cu.parseMode("yes please");
  assert.equal(typo.mode, "off");
  assert.match(typo.warning ?? "", /look, control, off/);
});

test("the first allowlist is Grok Bot, Notion, Figma and Messages; the file replaces it; a broken file allows nothing", () => {
  const first = cu.loadAllowlist();
  assert.deepEqual(first.apps.map((a) => a.name), ["Grok Bot", "Notion", "Figma", "Messages"]);
  assert.deepEqual(first.apps.map((a) => a.id), ["com.anysphere.sand", "notion.id", "com.figma.Desktop", "com.apple.MobileSMS"]);
  for (const a of first.apps) assert.equal(cu.blockedReason(a), undefined, a.name);
  const f = join(process.env.ION_HOME!, "broken.json");
  writeFileSync(f, "{ not json");
  assert.deepEqual(cu.loadAllowlist(f), { apps: [] });
  const empty = join(process.env.ION_HOME!, "empty.json");
  writeFileSync(empty, JSON.stringify({ apps: [] }));
  assert.deepEqual(cu.loadAllowlist(empty), { apps: [] });
  const g = join(process.env.ION_HOME!, "list.json");
  writeFileSync(g, JSON.stringify({ apps: [{ id: " com.apple.dt.Xcode " }, { id: "" }, { name: "no id" }, { id: "com.apple.Preview", access: "view" }, { id: "x", access: "write" }] }));
  assert.deepEqual(cu.loadAllowlist(g).apps, [
    { id: "com.apple.dt.Xcode", name: undefined, access: "navigate" },
    { id: "com.apple.Preview", name: undefined, access: "view" },
    { id: "x", name: undefined, access: "navigate" },
  ]);
});

test("refused when off, in background sessions, in unknown apps and in apps not on the list", () => {
  const off = cu.computerStep("screenshot", {}, { ...onScreen(), mode: "off" });
  assert.equal(off.kind, "deny");
  for (const mode of ["look", "control"] as const) {
    const bg = cu.computerStep("screenshot", {}, { ...onScreen(), mode, session: "background" });
    assert.equal(bg.kind, "deny");
    assert.match(reason(bg), /on-screen sessions.*my controls/);
  }
  assert.equal(kind(cu.computerStep("screenshot", {}, { ...onScreen(), app: undefined })), "deny");
  const unlisted = cu.computerStep("screenshot", {}, onScreen({ id: "com.apple.Notes", name: "Notes" }));
  assert.match(reason(unlisted), /Notes isn't on the computer-use allowlist/);
  // An empty list allows nothing, not even a screenshot.
  assert.equal(kind(cu.computerStep("screenshot", {}, onScreen(XCODE, allow()))), "deny");
});

test("blocked apps stay blocked even when someone puts them on the list", () => {
  for (const app of [
    { id: "com.apple.keychainaccess", name: "Keychain Access" },
    { id: "com.1password.1password", name: "1Password" },
    { id: "com.apple.Terminal", name: "Terminal" },
    { id: "com.apple.systempreferences", name: "System Settings" },
    { id: "com.anthropic.claudefordesktop", name: "Claude" },
    { id: "com.example.mybank", name: "My Bank" },
  ]) {
    const v = cu.computerStep("screenshot", {}, onScreen(app, allow({ id: app.id })));
    assert.equal(v.kind, "deny", app.name);
    assert.match(reason(v), /never controlled/, app.name);
  }
});

test("looking and navigating run without asking in an allowed app, in look and control mode", () => {
  for (const mode of ["look", "control"] as const)
    for (const a of ["screenshot", "zoom", "cursor_position", "wait", "scroll", "mouse_move", "open_application"])
      assert.equal(kind(cu.computerStep(a, {}, onScreen(XCODE, undefined, mode))), "allow", `${mode} ${a}`);
});

test("view-only apps may be looked at but not navigated", () => {
  const ctx = onScreen(XCODE, allow({ id: XCODE.id, access: "view" }));
  assert.equal(kind(cu.computerStep("screenshot", {}, ctx)), "allow");
  assert.equal(kind(cu.computerStep("scroll", {}, ctx)), "deny");
});

const WRITES = ["left_click", "double_click", "right_click", "type", "key", "left_click_drag", "hold_key", "some_new_action"];

test("look-only mode never clicks or types: every write is refused, unknown actions too", () => {
  for (const a of WRITES) {
    const v = cu.computerStep(a, { text: "x" }, onScreen(XCODE, undefined, "look"));
    assert.equal(v.kind, "deny", a);
    assert.match(reason(v), /look-only.*Full control is off/, a);
  }
});

test("full control asks before every write, always (even in autonomous mode), and unknown actions count as writes", () => {
  for (const a of WRITES) {
    const v = cu.computerStep(a, { text: "x" }, onScreen());
    assert.equal(v.kind, "ask", a);
    assert.equal((v as { always: boolean }).always, true, a);
  }
});

test("the question names the target, and says when it acts as the user", () => {
  const send = cu.computerStep("left_click", { element: "Send" }, onScreen());
  assert.equal((send as { question: string }).question, 'click "Send" in Xcode, which acts as you');
  const typing = cu.computerStep("type", { text: "hello" }, onScreen());
  assert.equal((typing as { question: string }).question, 'type "hello" in Xcode');
  const del = cu.computerStep("key", { text: "cmd+Delete", description: "delete the selection" }, onScreen());
  assert.match((del as { question: string }).question, /acts as you/);
});

test("request_access is checked against the allowlist and blocked apps, by name or bundle id", () => {
  const list = cu.loadAllowlist();
  const ctx = { mode: "look" as const, session: "on-screen" as const, allowlist: list, appCheckedAtAccess: true };
  assert.equal(kind(cu.computerStep("request_access", { apps: ["Messages", "Figma"] }, ctx)), "allow");
  assert.equal(kind(cu.computerStep("request_access", { apps: [{ name: "Notion", bundleId: "notion.id" }] }, ctx)), "allow");
  assert.equal(kind(cu.computerStep("request_access", { apps: ["com.anysphere.sand"] }, ctx)), "allow");
  assert.match(reason(cu.computerStep("request_access", { apps: ["Messages", "Mail"] }, ctx)), /Mail isn't on the computer-use allowlist/);
  assert.match(reason(cu.computerStep("request_access", { apps: ["Terminal"] }, ctx)), /never controlled/);
  assert.equal(kind(cu.computerStep("request_access", {}, ctx)), "deny");
  assert.equal(kind(cu.computerStep("request_access", { apps: ["Messages"] }, { ...ctx, session: "background" as const })), "deny");
});

test("background workers are refused computer use through the main policy, whatever the mode", () => {
  for (const tool of ["mcp__computer-use__screenshot", "mcp__computer-use__left_click", "mcp__computer-use__type", "mcp__computer-use__request_access"]) {
    const v = classify(tool, { apps: ["Messages"] }, "/tmp");
    assert.equal(v.kind, "deny", tool);
  }
  // A screenshot doesn't match the outbound words, but a lookup still mustn't have it.
  assert.equal(isReadOnlyTool("mcp__computer-use__screenshot"), false);
  assert.equal(isReadOnlyTool("mcp__computer-use__left_click"), false);
});

test("on-screen rules: denied when off, writes denied in look mode, writes asked in control mode", () => {
  assert.deepEqual(cu.onScreenPermissions("off"), { deny: ["mcp__computer-use"] });
  for (const mode of ["look", "control"] as const) {
    const p = cu.onScreenPermissions(mode);
    assert.ok(p.allow?.includes("mcp__computer-use__screenshot"), mode);
    assert.ok(p.allow?.includes("mcp__computer-use__scroll"), mode);
    for (const a of p.allow ?? []) assert.equal(cu.actionKind(a.replace("mcp__computer-use__", "")) === "write", false, a);
    // request_access has no rule: Claude Code asks unless Ion's hook checked the apps.
    assert.equal([...(p.allow ?? []), ...(p.ask ?? []), ...(p.deny ?? [])].includes("mcp__computer-use__request_access"), false, mode);
  }
  const look = cu.onScreenPermissions("look");
  const control = cu.onScreenPermissions("control");
  for (const w of ["left_click", "type", "key", "left_click_drag"]) {
    assert.ok(look.deny?.includes(`mcp__computer-use__${w}`), w);
    assert.ok(control.ask?.includes(`mcp__computer-use__${w}`), w);
  }
  assert.equal(look.ask, undefined);
  assert.equal(control.deny, undefined);
});

test("on-screen sessions carry the rules and the hook in --settings", () => {
  assert.deepEqual(cu.onScreenSettings("off"), { permissions: { deny: ["mcp__computer-use"] } });
  const s = cu.onScreenSettings("look", "HOOK") as { hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } };
  assert.equal(s.hooks.PreToolUse[0].matcher, "mcp__computer-use__.*");
  assert.equal(s.hooks.PreToolUse[0].hooks[0].command, "HOOK");
  assert.match(cu.hookCommand("look"), /computer-use-hook\.ts' 'look'$/);
  const sid = "0b9d3c1e-1111-2222-3333-444455556666";
  assert.match(screenCommand({ cwd: "/tmp", sessionId: sid }, undefined, "off")!, /--settings '\{"permissions":\{"deny":\["mcp__computer-use"\]\}\}' --resume /);
  assert.match(screenCommand({ cwd: "/tmp", sessionId: sid }, undefined, "look")!, /"PreToolUse".*computer-use-hook\.ts/);
});

test("the hook answers allow, deny or ask, and its question names the step", () => {
  const list = cu.loadAllowlist();
  const d = (tool: string, input: object, mode: Mode = "look") => cu.hookDecision({ tool_name: `mcp__computer-use__${tool}`, tool_input: input }, mode, list).hookSpecificOutput;
  assert.equal(d("screenshot", {}).permissionDecision, "allow");
  assert.equal(d("request_access", { apps: ["Messages"] }).permissionDecision, "allow");
  assert.equal(d("request_access", { apps: ["Mail"] }).permissionDecision, "deny");
  assert.equal(d("left_click", {}).permissionDecision, "deny");
  assert.equal(d("type", { text: "hi" }).permissionDecision, "deny");
  const ask = d("left_click", { element: "Send" }, "control");
  assert.equal(ask.permissionDecision, "ask");
  assert.equal(ask.permissionDecisionReason, 'Ion asks: click "Send" in the app, which acts as you?');
  assert.equal(d("screenshot", {}, "off").permissionDecision, "deny");
});

test("the hook script runs end to end, and fails closed", () => {
  const script = new URL("../scripts/computer-use-hook.ts", import.meta.url).pathname;
  const run = (input: string, mode = "look") =>
    JSON.parse(execFileSync(process.execPath, ["--import", "tsx", script, mode], { input, env: { ...process.env, ION_HOME: process.env.ION_HOME } }).toString()).hookSpecificOutput;
  assert.equal(run(JSON.stringify({ tool_name: "mcp__computer-use__screenshot", tool_input: {} })).permissionDecision, "allow");
  assert.equal(run(JSON.stringify({ tool_name: "mcp__computer-use__left_click", tool_input: {} })).permissionDecision, "deny");
  assert.equal(run(JSON.stringify({ tool_name: "mcp__computer-use__left_click", tool_input: {} }), "control").permissionDecision, "ask");
  assert.equal(run("{ not json").permissionDecision, "deny");
  assert.equal(run(JSON.stringify({ tool_name: "mcp__computer-use__screenshot" }), "everything").permissionDecision, "deny");
});

const deps = (over: Partial<import("../src/computer-use.js").EnvDeps> = {}) => ({
  platform: "darwin" as NodeJS.Platform,
  darwinRelease: "25.1.0",
  screenRecording: async () => true,
  accessibility: async () => true,
  ...over,
});
const ready = { mode: "look" as const, session: "on-screen" as const, allowlist: allow({ id: XCODE.id }) };
const codes = (r: { problems: { code: string }[] }) => r.problems.map((p) => p.code);

test("environment: ready when on, on screen, permitted and with an app on the list", async () => {
  const r = await cu.checkEnvironment(ready, deps());
  assert.deepEqual(r, { ready: true, problems: [] });
  assert.match(cu.envReportText(r), /ready/);
});

test("environment: missing permissions say which pane to open", async () => {
  const r = await cu.checkEnvironment(ready, deps({ screenRecording: async () => false, accessibility: async () => false }));
  assert.deepEqual(codes(r), ["no-screen-recording", "no-accessibility"]);
  const text = cu.envReportText(r);
  assert.match(text, /Screen Recording isn't allowed.*Privacy & Security > Screen Recording/);
  assert.match(text, /Accessibility isn't allowed.*Privacy & Security > Accessibility/);
});

test("environment: a check that fails is reported, not taken as a yes", async () => {
  const r = await cu.checkEnvironment(ready, deps({ accessibility: async () => { throw new Error("osascript timed out"); } }));
  assert.equal(r.ready, false);
  assert.deepEqual(codes(r), ["check-failed"]);
});

test("environment: unsupported setups are named, every problem at once", async () => {
  assert.deepEqual(codes(await cu.checkEnvironment(ready, deps({ platform: "linux" }))), ["not-macos"]);
  assert.deepEqual(codes(await cu.checkEnvironment(ready, deps({ darwinRelease: "22.6.0" }))), ["macos-too-old"]);
  const r = await cu.checkEnvironment({ mode: "off", session: "background", allowlist: allow() }, deps({ accessibility: async () => false }));
  assert.deepEqual(codes(r), ["off", "background", "no-accessibility", "empty-allowlist"]);
});

test("the setup probe binds the screen-capture function JXA doesn't bridge", () => {
  const screen = SCREEN_PROBES.find((p) => p.pane === "Screen Recording")!;
  assert.match(screen.script, /ObjC\.bindFunction\("CGRequestScreenCaptureAccess"/);
});
