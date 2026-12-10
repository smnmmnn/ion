#!/usr/bin/env python3
import argparse
import base64
import glob
import json
import os
import re
import sys
import urllib.parse
from datetime import datetime

STORE = os.path.expanduser("~/Library/Application Support/Grok Bot/sand-client-persistence")
ME = None


def key_of(path):
    name = os.path.basename(path)[: -len(".blob")].upper()
    name += "=" * (-len(name) % 8)
    try:
        return base64.b32decode(name).decode()
    except Exception:
        return ""


def load_store():
    global ME
    blobs = {}
    for path in glob.glob(os.path.join(STORE, "*.blob")):
        key = key_of(path)
        if key:
            blobs[key] = path
            found = re.search(r"\.account\.([^.]+)\.", urllib.parse.unquote(key))
            ME = ME or (found and found.group(1))
    return blobs


def read_value(path):
    with open(path) as f:
        return json.load(f).get("value") or {}


def when(ms):
    if not ms:
        return "?"
    return datetime.fromtimestamp(ms / 1000).strftime("%a %d %b %H:%M")


def roster(blobs):
    key = next((k for k in blobs if k.endswith(".roster.last-roster")), None)
    if not key:
        return [], None
    path = blobs[key]
    rows = [r for r in read_value(path).get("rows", []) if not r.get("isRemovedFromSidebar")]
    rows.sort(key=lambda r: r.get("lastActivityAt") or r.get("updatedAt") or 0, reverse=True)
    return rows, os.path.getmtime(path)


def find(rows, wanted):
    wanted = wanted.lower()
    exact = [r for r in rows if r.get("id") == wanted or (r.get("name") or "").lower() == wanted]
    return exact or [r for r in rows if wanted in (r.get("name") or "").lower() or wanted in (r.get("title") or "").lower()]


def text_of(entry):
    kind = entry.get("kind")
    if kind == "message":
        author = entry.get("author") or {}
        mine = entry.get("role") == "user" and (not author or author.get("id") == ME)
        who = "you" if mine else author.get("name") or entry.get("role")
        return who, entry.get("content") or ""
    if kind == "send-message":
        message = entry.get("message") or {}
        kinds = message.get("type")
        if kinds == "text":
            return "bot", message.get("content") or ""
        if kinds == "email-draft":
            draft = message.get("draft") or {}
            return "bot", f"[email draft: {draft.get('subject') or ''}]"
        return "bot", f"[{kinds or 'item'}]"
    if kind == "user-attachment":
        return "you", "[attachment]"
    return None, None


def list_chats(blobs, limit):
    rows, saved = roster(blobs)
    if saved:
        print(f"saved by the app: {datetime.fromtimestamp(saved).strftime('%a %d %b %H:%M')}")
    for r in rows[:limit]:
        flags = []
        if r.get("hasUnread"):
            flags.append(f"unread {r.get('unreadCount') or ''}".strip())
        if r.get("awaitingUserResponse"):
            flags.append("waiting for you")
        last = ((r.get("lastEntry") or {}).get("text") or "").replace("\n", " ")[:140]
        print(f"- {r.get('name')} [{r.get('id')}] {when(r.get('lastActivityAt'))}{' (' + ', '.join(flags) + ')' if flags else ''}")
        if last:
            print(f"    last: {last}")


def read_chat(blobs, wanted, limit):
    rows, _ = roster(blobs)
    matches = find(rows, wanted)
    if len(matches) != 1:
        names = ", ".join(r.get("name") or "?" for r in matches) or "none"
        print(f"{len(matches)} chats match '{wanted}': {names}")
        return 1
    chat = matches[0]
    key = next((k for k in blobs if k.endswith(".transcript.replicas." + chat["id"])), None)
    print(f"{chat.get('name')} [{chat['id']}]")
    if not key:
        print("no local copy of this chat yet: open it once in Grok Bot, then read again")
        return 1
    entries = sorted(read_value(blobs[key]).get("entries", []), key=lambda e: e.get("seq") or 0)
    lines = [(e, *text_of(e)) for e in entries]
    lines = [(e, who, text) for e, who, text in lines if who and text]
    for e, who, text in lines[-limit:]:
        print(f"[{when(e.get('timestampMs'))}] {who}: {text}")
    return 0


def main():
    parser = argparse.ArgumentParser(description="Read Grok Bot chats from the app's local copy")
    sub = parser.add_subparsers(dest="command", required=True)
    listing = sub.add_parser("list")
    listing.add_argument("--limit", type=int, default=10)
    reading = sub.add_parser("read")
    reading.add_argument("chat")
    reading.add_argument("--limit", type=int, default=20)
    args = parser.parse_args()
    if not os.path.isdir(STORE):
        print("Grok Bot has no local chats on this Mac: is it installed and signed in?")
        return 1
    blobs = load_store()
    if args.command == "list":
        list_chats(blobs, args.limit)
        return 0
    return read_chat(blobs, args.chat, args.limit)


if __name__ == "__main__":
    sys.exit(main())
