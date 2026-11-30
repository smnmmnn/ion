/**
 * EXPERIMENTAL: a GPT-Live session built from the same instructions, context and tools as the
 * Realtime one, for side-by-side tests only (npm run bench:voice -- --backend live).
 * Nothing in the server or ion-ear uses this; Realtime stays the default and only voice path.
 *
 * Mapping: GPT-Live does the talking and turn-taking; Ion's tools go to a Responses backend
 * (delegation type "responses"), whose function calls arrive wrapped in response.event and are
 * answered with response.item.create + response.create, the same way ion-core answers Realtime.
 */
import { config } from "./config.js";
import { sessionUpdate } from "./realtime.js";
import type { TaskStore } from "./store.js";
import type { Workers } from "./workers.js";

/** Extra guidance for the delegation split; Live otherwise tends to answer "got it" without calling remember or end_conversation. */
export const LIVE_ADDENDUM = `Tools on this connection run in a backend you delegate to. Saving a fact, checking the time, task status, ending the conversation and every other tool listed above only happen if you delegate; never say "got it", "saved" or "bye" without delegating first.`;

export function liveSessionStart(store: TaskStore, workers: Workers) {
  const { session } = sessionUpdate(store, workers);
  const instructions = `${session.instructions}\n\n${LIVE_ADDENDUM}`;
  return {
    type: "session.start",
    session: {
      model: config.liveModel,
      instructions,
      audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: session.audio.output.voice } },
      delegation: {
        type: "responses",
        responses: { model: config.liveDelegateModel, instructions, tools: session.tools, tool_choice: "auto" },
      },
    },
  };
}
