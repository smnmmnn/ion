#!/usr/bin/env python3
"""Drive the Grok Bot app: open a chat, draft/send a message, see and answer bot requests.

Each command does one thing. The ones that act as the user are `send`, `press` and `fill`;
run each only after the user's spoken yes, one per yes.

  check                      app running, signed in, Accessibility allowed?
  open    <bot>              show that chat in the app (no Accessibility needed)
  pending <bot> [--all]      the bot's requests (widgets, approvals, forms) from the local copy
  screen  <bot>              buttons, fields and composer the app shows for that chat now
  draft   <bot> <text>       put text in the chat's message box and check it, without sending
  clear   <bot>              empty the chat's message box
  send    <bot> <text>       ACTS: draft, press Send, then check the message arrived as "you"
  press   <bot> <label>      ACTS: press the one button with exactly that label in that chat
  fill    <bot> <field> <text>  ACTS: type into a form field (never passwords or codes)
  state   <bot> [--after seq]   JSON for programs: the bot's messages and open requests after seq
"""
import argparse
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import time
import urllib.parse

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
AX = os.path.join(os.path.expanduser(os.environ.get("ION_HOME", "~/.ion")), "bin", "ion-ax")
SIGNING = "Ion Local Signing"
AX_SRC = os.path.join(HERE, "ax.swift")
APP = "/Applications/Grok Bot.app"
SUPPORT = os.path.expanduser("~/Library/Application Support/Grok Bot")

spec = importlib.util.spec_from_file_location("grok_chats", os.path.join(HERE, "chats.py"))
chats = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chats)

SEND_LABEL = "Send message"
COMPOSER_PREFIXES = ("Message ", "Ask ", "Reply to ", "Ask anything")
ANSWERED_KEYS = ("respondedValue", "formResolution")


class Stop(Exception):
    pass


# ---------- local copy ----------

def store():
    if not os.path.isdir(chats.STORE):
        raise Stop("Grok Bot has no local chats on this Mac: is it installed and signed in?")
    return chats.load_store()


def chat_for(wanted):
    rows, _ = chats.roster(store())
    matches = chats.find(rows, wanted)
    if len(matches) > 1:
        exact = [r for r in matches if r.get("id") == wanted or (r.get("name") or "") == wanted]
        matches = exact if len(exact) == 1 else matches
    if len(matches) != 1:
        names = ", ".join(r.get("name") or "?" for r in matches) or "none"
        raise Stop(f"{len(matches)} chats match '{wanted}': {names}. Name exactly one.")
    return matches[0]


def selected_agent():
    blobs = store()
    key = next((k for k in blobs if k.endswith(".selection.last-agent")), None)
    return chats.read_value(blobs[key]).get("agentId") if key else None


def entries(chat_id):
    blobs = store()
    key = next((k for k in blobs if k.endswith(".transcript.replicas." + chat_id)), None)
    if not key:
        return []
    return sorted(chats.read_value(blobs[key]).get("entries", []), key=lambda e: e.get("seq") or 0)


def send_journal():
    blobs = store()
    key = next((k for k in blobs if k.endswith(".send-journal")), None)
    return chats.read_value(blobs[key]).get("records", []) if key else []


def request_of(e):
    """Describe a bot request entry: (kind, text, options, open?)."""
    if e.get("kind") != "send-message":
        return None
    m = e.get("message") or {}
    t = m.get("type")
    if t == "widget":
        w = m.get("widget") or {}
        opts = [o.get("label") or o.get("value") for o in w.get("options") or []]
        return "choice", w.get("prompt") or "", opts, "respondedValue" not in e
    if t == "user-form":
        f = m.get("formRequest") or {}
        fields = [x.get("label") or x.get("id") for x in f.get("fields") or []]
        secret = f.get("secureValues") or f.get("reason") == "auth"
        text = (f.get("title") or "form") + (" (sign-in or secret: the user fills it themselves)" if secret else "")
        return "form", text, fields + ["Submit"], "formResolution" not in e
    if t in ("auto-review-approval", "meeting-join-consent"):
        a = m.get("approval") or {}
        return "approval", a.get("summary") or a.get("reason") or t, [], a.get("status") == "pending"
    if t in ("local-tool-permission", "connector-grant"):
        a = m.get("ask") or {}
        return "permission", a.get("description") or a.get("recipientName") or t, [], a.get("status") == "pending"
    if t == "mobile-tool-permission":
        p = m.get("permission") or {}
        return "permission", m.get("body") or m.get("title") or "", [m.get("enableButton") or "Allow"], p.get("status") not in ("granted", "denied", "unavailable")
    if t == "email-draft":
        d = m.get("draft") or {}
        return "email draft", f"to {', '.join(d.get('to') or [])}: {d.get('subject') or ''}", [], False
    if t == "connector":
        return "connect app", m.get("connector") or "", [], False
    return None


def snapshot(chat_id):
    """What can change when a request is answered."""
    out = {}
    for e in entries(chat_id):
        m = e.get("message") or {}
        status = ((m.get("approval") or {}).get("status") or (m.get("ask") or {}).get("status")
                  or (m.get("permission") or {}).get("status"))
        out[e.get("id")] = (tuple(e.get(k) for k in ANSWERED_KEYS), status)
    return out


# ---------- the app ----------

def app_status():
    try:
        with open(os.path.join(SUPPORT, "desktop-status.json")) as f:
            return json.load(f)
    except Exception:
        return {}


def running():
    return subprocess.run(["pgrep", "-f", APP + "/Contents/MacOS/"], capture_output=True).returncode == 0


def ensure_ax_binary():
    with open(AX_SRC, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    stamp = AX + ".sha256"
    if os.path.exists(AX) and os.path.exists(stamp) and open(stamp).read().strip() == digest:
        return
    os.makedirs(os.path.dirname(AX), exist_ok=True)
    r = subprocess.run(["swiftc", "-O", "-o", AX, AX_SRC], capture_output=True, text=True)
    if r.returncode != 0:
        raise Stop("could not build the Accessibility helper: " + r.stderr[-400:])
    signed = subprocess.run(["security", "find-certificate", "-c", SIGNING], capture_output=True).returncode == 0
    subprocess.run(["codesign", "--force", "--sign", SIGNING if signed else "-", "--identifier", "dev.ion.ax", AX], capture_output=True, check=True)
    with open(stamp, "w") as f:
        f.write(digest + "\n")


def ax(*args, check=True):
    ensure_ax_binary()
    r = subprocess.run([AX, *args], capture_output=True, text=True, timeout=60)
    if r.returncode == 2:
        raise Stop(PERMISSION_HELP)
    if check and r.returncode != 0:
        raise Stop(r.stderr.strip() or f"ax {args[0]} failed")
    return r


PERMISSION_HELP = (
    "Accessibility is not allowed for ion-ax, so it can't press or type in Grok Bot. "
    "Run `drive.py check`: it lists ion-ax in System Settings > Privacy & Security > Accessibility, "
    "where the user turns it on once. Nothing needs restarting."
)


def ax_trusted():
    ensure_ax_binary()
    return subprocess.run([AX, "trusted"], capture_output=True, text=True).stdout.strip() == "true"


def tree():
    return json.loads(ax("dump").stdout or "[]")


def lbl(el):
    return (el.get("title") or el.get("desc") or "").strip()


def open_chat(chat):
    if not running():
        subprocess.run(["open", "-g", "-a", "Grok Bot"])
        for _ in range(30):
            if app_status().get("signedIn") is not None and running():
                break
            time.sleep(1)
        time.sleep(3)
    if app_status().get("signedIn") is False:
        raise Stop("Grok Bot is not signed in: the user has to sign in on screen. Don't type passwords or codes.")
    subprocess.run(["open", "-g", f"grokbot://app/v1/agent?id={chat['id']}"], check=True)
    for _ in range(20):
        if selected_agent() == chat["id"]:
            break
        time.sleep(0.5)
    else:
        raise Stop(f"Grok Bot did not switch to {chat.get('name')} (it may be showing a dialog). Nothing was done.")
    if not ax_trusted():
        return
    for _ in range(20):
        try:
            verify_on_screen(chat, tree())
            return
        except Stop:
            time.sleep(0.5)


def composers(els):
    return [e for e in els if e["role"] in ("AXTextArea", "AXTextField") and e.get("editable")
            and any((e.get(k) or "").startswith(COMPOSER_PREFIXES) or e.get(k) == "Prompt" for k in ("placeholder", "desc", "title"))]


def verify_on_screen(chat, els):
    """The persisted selection says the chat is open; also make sure the screen agrees."""
    name = (chat.get("name") or "").strip().lower()
    if selected_agent() != chat["id"]:
        raise Stop(f"Grok Bot is no longer on {chat.get('name')}. Nothing was done.")
    hints = []
    for e in els:
        text = " ".join(str(e.get(k) or "") for k in ("title", "desc", "placeholder")).lower()
        if e["role"] == "AXWindow" and name in (e.get("title") or "").lower():
            hints.append("window title")
        if (e.get("selected") or e.get("current")) and name and name in text:
            hints.append("selected in the sidebar")
        if e in composers(els) and name and name in text:
            hints.append("message box")
    if not hints:
        seen = sorted({lbl(e) for e in els if e.get("selected") or e.get("current") or e["role"] == "AXWindow"} - {""})
        raise Stop(f"Couldn't confirm on screen that {chat.get('name')} is the open chat "
                   f"(window/selected items: {seen[:8]}). Nothing was done.")
    return hints


def the_composer(chat, els):
    cs = composers(els)
    name = (chat.get("name") or "").lower()
    named = [c for c in cs if name and name in (c.get("placeholder") or c.get("desc") or "").lower()]
    if len(named) == 1:
        return named[0]
    if len(cs) == 1:
        return cs[0]
    raise Stop(f"found {len(cs)} message boxes, can't tell which is {chat.get('name')}'s. Nothing was done.")


def composer_text(path):
    return ax("value", path).stdout.rstrip("\n")


def close_prompt_dialog(confirm):
    """The prompt link asks 'Confirm / Cancel' before filling the box."""
    for _ in range(10):
        time.sleep(0.5)
        els = tree()
        btn = [e for e in els if e["role"] == "AXButton" and lbl(e) == ("Confirm" if confirm else "Cancel")]
        if len(btn) == 1:
            ax("press", btn[0]["path"], lbl(btn[0]))
            time.sleep(0.8)
            return True
    return False


def put_text(chat, text):
    """Fill the chat's message box with text and verify. Never presses Send."""
    els = tree()
    verify_on_screen(chat, els)
    box = the_composer(chat, els)
    current = composer_text(box["path"])
    if current.strip() == text.strip():
        return box
    if current.strip():
        raise Stop(f"{chat.get('name')}'s message box already holds a draft ({current[:80]!r}). "
                   "Ask the user before clearing it with `clear`.")
    single_line = "\n" not in text and len(text) <= 1000
    if single_line:
        # The app's own link for filling the message box: no keystrokes involved.
        url = "grokbot://app/v1/prompt?" + urllib.parse.urlencode({"id": chat["id"], "text": text}, quote_via=urllib.parse.quote)
        subprocess.run(["open", "-g", url], check=True)
        close_prompt_dialog(confirm=True)
    els = tree()
    verify_on_screen(chat, els)
    box = the_composer(chat, els)
    if composer_text(box["path"]).strip() != text.strip():
        # Fallback: focus the box and paste.
        subprocess.run(["pbcopy"], input=text.encode(), check=True)
        ax("focus", box["path"])
        time.sleep(0.3)
        ax("key", "paste")
        time.sleep(0.8)
        els = tree()
        box = the_composer(chat, els)
    got = composer_text(box["path"])
    if got.strip() != text.strip():
        raise Stop(f"the message box shows {got[:120]!r}, not the message. Nothing was sent; run `clear` and try again.")
    return box


def clear_box(chat):
    els = tree()
    verify_on_screen(chat, els)
    box = the_composer(chat, els)
    if not composer_text(box["path"]).strip():
        return
    ax("setvalue", box["path"], "", check=False)
    time.sleep(0.4)
    if composer_text(box["path"]).strip():
        ax("focus", box["path"])
        time.sleep(0.3)
        els = tree()
        box = the_composer(chat, els)
        if not box.get("focused"):
            raise Stop("couldn't put the cursor in the message box, so it wasn't cleared")
        ax("key", "clear")
        time.sleep(0.5)
    if composer_text(the_composer(chat, tree())["path"]).strip():
        raise Stop("the message box is still not empty")


# ---------- commands ----------

def cmd_check(_):
    print(f"installed: {os.path.isdir(APP)}")
    print(f"running: {running()}")
    print(f"signed in: {app_status().get('signedIn')}")
    ensure_ax_binary()
    ok = subprocess.run([AX, "ask"], capture_output=True, text=True).stdout.strip() == "true"
    print(f"accessibility: {'allowed' if ok else 'NOT allowed'} for {AX}")
    if not ok:
        subprocess.run(["open", "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"])
        print("  turn on ion-ax in System Settings > Privacy & Security > Accessibility (it is listed there now).")
        print("  It is signed with a fixed identity, so the switch stays on across rebuilds and whoever runs it.")
    return 0


def cmd_open(a):
    chat = chat_for(a.chat)
    open_chat(chat)
    print(f"open: {chat.get('name')} [{chat['id']}]")
    return 0


def cmd_pending(a):
    chat = chat_for(a.chat)
    found = 0
    for e in entries(chat["id"]):
        r = request_of(e)
        if not r:
            continue
        kind, text, opts, is_open = r
        if not is_open and not a.all:
            continue
        found += 1
        state = "WAITING" if is_open else ("answered: " + str(e.get("respondedValue") or e.get("formResolution") or "done"))
        print(f"- [{e.get('id')}] {chats.when(e.get('timestampMs'))} {kind}: {text}")
        if opts:
            print(f"    buttons/fields: {' | '.join(o for o in opts if o)}")
        print(f"    {state}")
    if not found:
        print(f"{chat.get('name')}: nothing waiting for the user" + ("" if a.all else " (use --all for answered ones)"))
    return 0


def cmd_state(a):
    chat = chat_for(a.chat)
    rows, _ = chats.roster(store())
    row = next((r for r in rows if r.get("id") == chat["id"]), chat)
    es = entries(chat["id"])
    out = {"id": chat["id"], "name": chat.get("name"), "seq": max([e.get("seq") or 0 for e in es] or [0]),
           "lastYou": max([e.get("seq") or 0 for e in es if chats.text_of(e)[0] == "you"] or [0]),
           "awaiting": bool(row.get("awaitingUserResponse")), "messages": [], "requests": []}
    for e in es:
        if (e.get("seq") or 0) <= a.after:
            continue
        r = request_of(e)
        if r and r[3]:
            out["requests"].append({"id": e.get("id"), "kind": r[0], "text": r[1], "options": [o for o in r[2] if o]})
        who, text = chats.text_of(e)
        if who and who != "you" and text:
            out["messages"].append({"seq": e.get("seq") or 0, "text": text, "streaming": bool(e.get("isStreaming"))})
    print(json.dumps(out))
    return 0


def cmd_screen(a):
    chat = chat_for(a.chat)
    open_chat(chat)
    els = tree()
    hints = verify_on_screen(chat, els)
    print(f"{chat.get('name')} is open (confirmed by: {', '.join(sorted(set(hints)))})")
    for c in composers(els):
        print(f"message box: {c.get('placeholder') or c.get('desc')!r} holds {composer_text(c['path'])[:120]!r}")
    for e in els:
        if e["role"] in ("AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton") and lbl(e) and e.get("enabled", True):
            print(f"button: {lbl(e)}")
        elif e["role"] in ("AXTextField", "AXTextArea", "AXSecureTextField") and e not in composers(els):
            secure = " (secret: never fill)" if e["role"] == "AXSecureTextField" else ""
            print(f"field: {lbl(e) or e.get('placeholder') or '?'}{secure}")
    return 0


def cmd_draft(a):
    chat = chat_for(a.chat)
    open_chat(chat)
    put_text(chat, a.text)
    print(f"drafted in {chat.get('name')}, not sent: {a.text!r}")
    return 0


def cmd_clear(a):
    chat = chat_for(a.chat)
    open_chat(chat)
    clear_box(chat)
    print(f"{chat.get('name')}'s message box is empty")
    return 0


def cmd_send(a):
    chat = chat_for(a.chat)
    started = time.time() * 1000
    open_chat(chat)
    put_text(chat, a.text)
    els = tree()
    verify_on_screen(chat, els)
    buttons = [e for e in els if e["role"] == "AXButton" and lbl(e) == SEND_LABEL and e.get("enabled", True)]
    if len(buttons) == 1:
        ax("press", buttons[0]["path"], SEND_LABEL)
    else:
        box = the_composer(chat, els)
        ax("focus", box["path"])
        time.sleep(0.3)
        if not the_composer(chat, tree()).get("focused"):
            raise Stop("couldn't find the Send button or focus the message box. Nothing was sent; the text is still drafted.")
        ax("key", "return")
    want = a.text.strip()
    for _ in range(40):
        time.sleep(1)
        for e in reversed(entries(chat["id"])[-10:]):
            who, text = chats.text_of(e)
            if who == "you" and (text or "").strip() == want and (e.get("timestampMs") or 0) >= started - 5000:
                print(f"sent to {chat.get('name')} and confirmed in the chat: {a.text!r}")
                return 0
    queued = any(want in json.dumps(r) for r in send_journal())
    print(f"pressed Send in {chat.get('name')}, but the message isn't in the chat copy yet"
          + (" (it is queued in the app)" if queued else "") + ". Check with chats.py read before saying it was sent.")
    return 1


def cmd_press(a):
    chat = chat_for(a.chat)
    open_chat(chat)
    before = snapshot(chat["id"])
    els = tree()
    verify_on_screen(chat, els)
    hits = [e for e in els if e["role"] in ("AXButton", "AXCheckBox", "AXRadioButton", "AXLink")
            and lbl(e) == a.label and e.get("enabled", True)]
    if len(hits) != 1:
        others = sorted({lbl(e) for e in els if e["role"] == "AXButton" and lbl(e)})
        raise Stop(f"{len(hits)} buttons labelled {a.label!r} in {chat.get('name')}; need exactly one. "
                   f"Buttons on screen: {others[:40]}. Nothing was pressed.")
    ax("press", hits[0]["path"], a.label)
    for _ in range(20):
        time.sleep(1)
        if snapshot(chat["id"]) != before:
            print(f"pressed {a.label!r} in {chat.get('name')}; the request now shows as answered")
            return 0
    print(f"pressed {a.label!r} in {chat.get('name')}, but the local copy hasn't changed yet: check with `pending`.")
    return 1


def cmd_fill(a):
    chat = chat_for(a.chat)
    open_chat(chat)
    els = tree()
    verify_on_screen(chat, els)
    fields = [e for e in els if e["role"] in ("AXTextField", "AXTextArea", "AXSecureTextField")
              and e not in composers(els) and a.field in (lbl(e), e.get("placeholder"))]
    if len(fields) != 1:
        raise Stop(f"{len(fields)} fields called {a.field!r}; need exactly one. Nothing was typed.")
    f = fields[0]
    if f["role"] == "AXSecureTextField" or any(w in a.field.lower() for w in ("password", "code", "pin", "otp", "cvc", "cvv")):
        raise Stop("that's a secret field: the user fills it in themselves.")
    ax("setvalue", f["path"], a.text, check=False)
    time.sleep(0.4)
    if ax("value", f["path"]).stdout.rstrip("\n") != a.text:
        ax("focus", f["path"])
        subprocess.run(["pbcopy"], input=a.text.encode(), check=True)
        ax("key", "clear")
        ax("key", "paste")
        time.sleep(0.5)
    if ax("value", f["path"]).stdout.rstrip("\n") != a.text:
        raise Stop("the field doesn't show the text; nothing submitted")
    print(f"filled {a.field!r} in {chat.get('name')} (not submitted; `press` Submit after a yes)")
    return 0


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("check")
    for name in ("open", "screen", "clear"):
        sub.add_parser(name).add_argument("chat")
    pe = sub.add_parser("pending")
    pe.add_argument("chat")
    pe.add_argument("--all", action="store_true")
    for name in ("draft", "send"):
        s = sub.add_parser(name)
        s.add_argument("chat")
        s.add_argument("text")
    pr = sub.add_parser("press")
    pr.add_argument("chat")
    pr.add_argument("label")
    st = sub.add_parser("state")
    st.add_argument("chat")
    st.add_argument("--after", type=int, default=0)
    fi = sub.add_parser("fill")
    fi.add_argument("chat")
    fi.add_argument("field")
    fi.add_argument("text")
    a = p.parse_args()
    try:
        return globals()["cmd_" + a.command](a)
    except Stop as e:
        print(str(e))
        return 1


if __name__ == "__main__":
    sys.exit(main())
