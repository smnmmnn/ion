import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "./config.js";

const CLAUDE = join(homedir(), ".claude");

export function recordMap(): string {
  return `Where the user's past lives (all plain files on this Mac, read-only for you):
- Ion's conversations: ${config.home}/sessions, one .jsonl file per conversation, named by when it started (2026-12-02T10-33-….jsonl). "said.user" lines are the user's words, written down by speech recognition, so names may be misspelt; "said.assistant" lines are Ion's own words, exact.
- Ion's tasks: ${config.home}/tasks.json (title, instructions, summary, result, sessionId).
- The user's Claude memory, the facts Claude keeps about them and their projects: ${CLAUDE}/CLAUDE.md, and ${CLAUDE}/projects/*/memory/*.md, where each folder's MEMORY.md lists its facts one line each.
- What the user typed into Claude Code, one line per prompt with "project", "timestamp" (ms) and "sessionId": ${CLAUDE}/history.jsonl. It may not be complete.
- Every Claude Code session in full, including Ion's own tasks: ${CLAUDE}/projects/<folder>/<sessionId>.jsonl, where <folder> is the project path with "/" and "." turned into "-" (/Users/me/Dev/app is -Users-me-Dev-app). Lines are long JSON with "type" ("user" or "assistant"), "timestamp" and "cwd". There are hundreds of files: Grep for the words with files_with_matches first, then read only the matching lines of the few newest files (Grep with a head_limit), never whole files.
Search with Grep, case-insensitive; if nothing comes up, try another spelling or word once. Say when something was said ("on Tuesday you said…", "in a Claude Code session on the pitch, last Monday"). When two answers differ, the newest counts.`;
}

export const RECALL_TASK_PROMPT = `Go through the user's history to answer one question, as thoroughly as it needs. Only read: don't change, send or create anything, and don't open the browser.

${recordMap()}

Start with Ion's conversations and the Claude memory, then what they typed into Claude Code, then the full sessions. Follow the trail: one hit often names the project, person or date that finds the next. Stop when you have the answer and can say where it came from; if it isn't anywhere, say what you searched.

Your SPOKEN SUMMARY is the answer itself, with when and where it was said, not a description of the search.

The question:`;
