import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { sh } from "./util.js";

/**
 * Apple Notes for the quick lookup path, read-only. Lookups have no shell, so they used to answer
 * "the Notes database is locked" (1 Dec). These two tools run fixed AppleScript through the
 * Notes app; the user's words only ever reach it as an argument, never as script.
 */

const FIND = `on run argv
  set q to item 1 of argv
  set out to {}
  tell application "Notes"
    if q is "" then
      set found to notes 1 thru (my min(10, count of notes))
    else
      set found to (notes whose name contains q)
      if (count of found) is 0 then set found to (notes whose plaintext contains q)
    end if
    repeat with n in found
      if (count of out) ≥ 10 then exit repeat
      set end of out to (name of n) & " | changed " & ((modification date of n) as «class isot» as string)
    end repeat
  end tell
  set AppleScript's text item delimiters to linefeed
  return out as text
end run
on min(a, b)
  if a < b then return a
  return b
end min`;

const READ = `on run argv
  set t to item 1 of argv
  tell application "Notes"
    set found to (notes whose name is t)
    if (count of found) is 0 then set found to (notes whose name contains t)
    if (count of found) is 0 then return ""
    set n to item 1 of found
    if password protected of n then return (name of n) & linefeed & "(locked)"
    return (name of n) & linefeed & (plaintext of n)
  end tell
end run`;

const MAX_CHARS = 6000;

/** Runs one of the fixed scripts with the user's words as its argument. */
async function notes(script: string, arg: string): Promise<string> {
  try {
    const { stdout } = await sh("osascript", ["-e", script, "--", arg], { timeout: 12_000 });
    return stdout.trim();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not allowed|not authori[sz]ed|-1743/.test(msg)) {
      throw new Error("macOS hasn't allowed Ion to read Notes yet. The user can allow it in System Settings, Privacy & Security, Automation.");
    }
    throw new Error(`Notes didn't answer: ${msg.split("\n")[0]}`);
  }
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const failed = (err: unknown) => ({ content: [{ type: "text" as const, text: String(err instanceof Error ? err.message : err) }], isError: true });

export const notesServer = createSdkMcpServer({
  name: "apple-notes",
  tools: [
    tool(
      "notes_find",
      "Find the user's Apple Notes: titles and when each changed, newest first, at most 10. Matches the title first, then the text. An empty query lists the 10 most recent notes.",
      { query: z.string().describe("Words from the note's title or text; empty for the most recent notes.") },
      async ({ query }) => {
        try {
          return text((await notes(FIND, query)) || "No notes match.");
        } catch (err) {
          return failed(err);
        }
      },
      { alwaysLoad: true },
    ),
    tool(
      "notes_read",
      "Read one Apple Note as plain text, by its title (exact, or the first title containing these words).",
      { title: z.string().describe("The note's title, or words from it.") },
      async ({ title }) => {
        try {
          const body = await notes(READ, title);
          if (!body) return text(`No note titled "${title}". Use notes_find to look for it.`);
          return text(body.length > MAX_CHARS ? `${body.slice(0, MAX_CHARS)}\n(cut off here; the note is longer)` : body);
        } catch (err) {
          return failed(err);
        }
      },
      { alwaysLoad: true },
    ),
  ],
});
