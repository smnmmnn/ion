/** Fake tool results for replays and benchmarks, so nothing real runs. */
/** Stand-ins for tools the recording never called. */
export function standIn(name: string, args: Record<string, unknown>): unknown {
  switch (name) {
    case "lookup":
      return { answer: "(replay: no live data) Your most important email is an invoice from Mia Berg, due November 30." };
    case "dispatch_task":
      return { task_id: "t90", title: args.title, project: args.project ?? null };
    case "list_tasks":
    case "whats_new":
      return { tasks: [], pending_decisions: [], updates: [] };
    case "get_task":
      return { id: args.task_id, status: "running", activity: "working" };
    case "answer_decision":
      return { answered: args.decision_id ?? "d1", choice: args.choice };
    case "set_autonomy":
      return { level: args.level, scope: args.task_id ?? "all tasks" };
    case "open_on_mac":
      return { opened: args.target };
    case "list_shortcuts":
      return { shortcuts: ["Call Mom", "Send ETA", "Lights off"] };
    case "run_shortcut":
      return args.user_confirmed ? { ran: args.name, output: "" } : { error: "Tell the user what this shortcut will do and get a clear yes first." };
    case "set_voice":
      return { voice: args.voice, note: "Say one short line; the new voice starts right after it." };
    case "current_time":
      return { date: "Monday, 30 November 2026", time: "10:05", timezone: "Europe/Copenhagen" };
    case "end_conversation":
      return { ok: true };
    case "remember":
      return { remembered: args.fact };
    default:
      return { note: "no recorded result" };
  }
}
