/**
 * Voice benchmark: OpenAI Realtime with Ion's real instructions, context and tools.
 * One spoken request per session, streamed at real-time pace as synthetic speech; tools
 * return eval stand-ins, so nothing real runs and nothing is sent.
 *
 *   npm run bench:voice -- --case lookup
 *   npm run bench:voice -- --case lookup --barge chit
 *   npm run bench:voice -- --all --runs 3            # every case, plus barge-ins
 *   npm run bench:voice -- --summary <results.jsonl>
 *
 * Audio is generated once with gpt-4o-mini-tts into ~/.ion/bench/audio. Results append to
 * ~/.ion/bench/<date>.jsonl. Times are measured from the real end of the user's speech to when
 * the reply would be heard (audio plays at real speed from when it arrives).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import WebSocket from "ws";

const realHome = process.env.ION_HOME ?? join(homedir(), ".ion");
process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-bench-"));
const { config } = await import("../src/config.js");
const { sessionUpdate } = await import("../src/realtime.js");
const { TaskStore } = await import("../src/store.js");
const { Attention } = await import("../src/attention.js");
const { Workers } = await import("../src/workers.js");
const { standIn } = await import("../eval/standins.js");

export const CASES: Record<string, { text: string; expect: string[] }> = {
  time: { text: "What time is it?", expect: ["current_time"] },
  lookup: { text: "Do I have any emails from Crustdata this week?", expect: ["lookup"] },
  task: { text: "In the ion project, can you fix the flaky readme test?", expect: ["dispatch_task"] },
  status: { text: "How's the readme fix going?", expect: ["list_tasks", "get_task", "whats_new"] },
  remember: { text: "Remember that my sister's name is Ana, A N A.", expect: ["remember"] },
  chit: { text: "What's the capital of Australia?", expect: [] },
  bye: { text: "Okay thanks, that's all, bye.", expect: ["end_conversation"] },
};

const PRICE = {
  realtime: { text: 4, cachedText: 0.4, audio: 32, cachedAudio: 0.4, textOut: 24, audioOut: 64 }, // $ per 1M, gpt-realtime-2.1
  transcribePerMin: 0.003, // gpt-4o-mini-transcribe
};

const { values } = parseArgs({
  options: {
    case: { type: "string" },
    barge: { type: "string" },
    all: { type: "boolean" },
    runs: { type: "string", default: "3" },
    parallel: { type: "string", default: "4" },
    out: { type: "string" },
    summary: { type: "string" },
  },
});

const benchDir = join(realHome, "bench");
const audioDir = join(benchDir, "audio");

async function ensureAudio() {
  mkdirSync(audioDir, { recursive: true });
  for (const [k, c] of Object.entries(CASES)) {
    const f = join(audioDir, `${k}.pcm`);
    if (existsSync(f)) continue;
    const r = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.openaiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: "ash", input: c.text, response_format: "pcm" }),
    });
    if (!r.ok) throw new Error(`tts ${k}: ${r.status} ${await r.text()}`);
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
}

// ---------- One session ----------

type Result = Record<string, any>;

function runOne(key: string, barge?: string): Promise<Result> {
  return new Promise((resolveRun) => {
    const audio = readFileSync(join(audioDir, `${key}.pcm`));
    const bargeAudio = barge ? readFileSync(join(audioDir, `${barge}.pcm`)) : null;
    const CHUNK = 1920; // 40 ms at 24 kHz, 16-bit mono
    // Real end of speech in the file (TTS adds trailing silence): last 40 ms window with RMS > 300.
    let speechEndOffset = 0;
    for (let off = 0; off + CHUNK <= audio.length; off += CHUNK) {
      let sum = 0;
      for (let i = 0; i < CHUNK / 2; i++) sum += audio.readInt16LE(off + i * 2) ** 2;
      if (Math.sqrt(sum / (CHUNK / 2)) > 300) speechEndOffset = ((off + CHUNK) / 48000) * 1000;
    }
    const t0 = Date.now();
    const now = () => Date.now() - t0;
    const R: Result = { key, barge: barge ?? null, at: new Date().toISOString(), userTx: "", botTx: "", tools: [], errors: [], usage: [] };
    let speechEnd = 0, toolAt: number | null = null, done = false, pendingTool = false;
    let bargeAt: number | null = null, bargePos = 0;
    let playhead = 0, lastVoiced: number | null = null, voiced = 0;
    const timers: NodeJS.Timeout[] = [];

    const finish = (why: string) => {
      if (done) return;
      done = true;
      R.end = why;
      R.totalMs = now();
      R.correct = barge ? undefined : isCorrect(key, R.tools.map((t: any) => t.name));
      R.costUsd = cost(R);
      timers.forEach(clearInterval);
      try { ws.close(); } catch {}
      resolveRun(R);
    };

    const stream = (send: (b: Buffer) => void) => {
      const silence = Buffer.alloc(CHUNK);
      let i = 0;
      speechEnd = now() + speechEndOffset;
      timers.push(setInterval(() => {
        if (done) return;
        if (bargeAudio && R.firstSoundMs !== undefined && bargeAt === null && now() >= speechEnd + R.firstSoundMs + 700) {
          bargeAt = now();
          R.bargeAtMs = bargeAt - speechEnd;
        }
        if (bargeAt !== null && bargePos < bargeAudio!.length) {
          send(bargeAudio!.subarray(bargePos, (bargePos += CHUNK)));
        } else if (i * CHUNK < audio.length) send(audio.subarray(i * CHUNK, (i + 1) * CHUNK));
        else if (i * CHUNK - audio.length > 300 * CHUNK) return finish("timeout");
        else send(silence);
        i++;
      }, 40));
    };

    const onAudio = (b64: string) => {
      const buf = Buffer.from(b64, "base64");
      const n = buf.length / 2;
      let sum = 0;
      for (let i = 0; i < n; i++) sum += buf.readInt16LE(i * 2) ** 2;
      const start = Math.max(playhead, now());
      playhead = start + (n / 24000) * 1000;
      if (Math.sqrt(sum / Math.max(n, 1)) > 300) {
        voiced++;
        if (toolAt !== null && R.answerSoundMs === undefined) R.answerSoundMs = Math.round(start - speechEnd);
        if (R.firstSoundMs === undefined) R.firstSoundMs = Math.round(start - speechEnd);
        // Audio that would still be heard after the barge-in started: the old reply talking over the user.
        if (bargeAt !== null && start > bargeAt && R.bargeDetectMs === undefined) R.talkOverMs = Math.round(playhead - bargeAt);
        lastVoiced = playhead;
      } else if (bargeAt !== null && R.bargeStopMs === undefined && lastVoiced !== null && start >= lastVoiced && start > bargeAt) {
        R.bargeStopMs = Math.round(lastVoiced - bargeAt);
      }
    };

    const noteBotText = () => {
      if (bargeAt !== null && R.bargeAnsweredMs === undefined && /canberra/i.test(R.botTx)) R.bargeAnsweredMs = now() - bargeAt;
    };

    timers.push(setInterval(() => {
      if (bargeAt !== null) {
        if (now() - bargeAt > 14000) finish("barge timeout");
        else if (R.bargeAnsweredMs !== undefined && lastVoiced !== null && now() - lastVoiced > 2500) finish("barge answered");
        return;
      }
      if (bargeAudio && now() < 12000) return;
      if (toolAt !== null && R.answerSoundMs === undefined && now() - toolAt < 10000) return;
      if (voiced > 0 && !pendingTool && lastVoiced !== null && now() - lastVoiced > 2500 && now() > playhead - 100) finish("spoken+quiet");
    }, 200));
    timers.push(setTimeout(() => finish("hard timeout"), 40000) as unknown as NodeJS.Timeout);

    const store = new TaskStore();
    const workers = new Workers(store, new Attention());
    const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(config.realtimeModel)}`, {
      headers: { Authorization: `Bearer ${config.openaiKey}` },
    });
    R.model = config.realtimeModel;
    ws.on("open", () => ws.send(JSON.stringify(sessionUpdate(store, workers))));
    ws.on("message", (raw) => {
      const e = JSON.parse(String(raw));
      if (e.type === "session.updated" && R.readyMs === undefined) {
        R.readyMs = now();
        stream((b) => ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: b.toString("base64") })));
      }
      if (e.type === "input_audio_buffer.speech_started" && bargeAt !== null && R.bargeDetectMs === undefined) {
        // ion-ear cuts local playback on speech_started, so audio stops here.
        R.bargeDetectMs = now() - bargeAt;
        R.bargeStopMs = R.bargeDetectMs;
        playhead = now();
        lastVoiced = now();
      }
      if (e.type === "response.output_audio.delta") onAudio(e.delta);
      if (e.type === "conversation.item.input_audio_transcription.completed") R.userTx += e.transcript + " | ";
      if (e.type === "response.output_audio_transcript.delta") {
        if (toolAt !== null && R.answerTextMs === undefined) R.answerTextMs = now() - speechEnd;
      }
      if (e.type === "response.output_audio_transcript.done") {
        R.botTx += e.transcript + " | ";
        noteBotText();
      }
      if (e.type === "response.output_item.added" && e.item?.type === "function_call") pendingTool = true;
      if (e.type === "response.function_call_arguments.done") {
        const args = safeJson(e.arguments);
        R.tools.push({ name: e.name, args, atMs: now() - speechEnd, afterBarge: bargeAt !== null });
        ws.send(JSON.stringify({ type: "conversation.item.create", item: { type: "function_call_output", call_id: e.call_id, output: JSON.stringify(standIn(e.name, args)) } }));
      }
      if (e.type === "response.done") {
        if (e.response?.usage) R.usage.push(e.response.usage);
        if (e.response?.output?.some((o: any) => o.type === "function_call")) {
          ws.send(JSON.stringify({ type: "response.create" }));
          toolAt = now();
          R.toolOutMs = toolAt - speechEnd;
          pendingTool = false;
        }
      }
      if (e.type === "error") R.errors.push(e.error?.message);
    });
    ws.on("error", (err) => { R.errors.push(String(err)); finish("ws error"); });
    ws.on("unexpected-response", (_q, res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => { R.errors.push(`${res.statusCode} ${b.slice(0, 300)}`); finish(`http ${res.statusCode}`); });
    });
    ws.on("close", (c) => finish(`ws close ${c}`));
  });
}

const safeJson = (s: string) => { try { return JSON.parse(s || "{}"); } catch { return { raw: s }; } };

function isCorrect(key: string, called: string[]) {
  const expect = CASES[key].expect;
  return expect.length === 0 ? called.length === 0 : called.some((c) => expect.includes(c));
}

function cost(R: Result) {
  const p = PRICE.realtime;
  let usd = 0;
  for (const u of R.usage) {
    const i = u.input_token_details ?? {}, c = i.cached_tokens_details ?? {}, o = u.output_token_details ?? {};
    usd += ((i.text_tokens ?? 0) - (c.text_tokens ?? 0)) * p.text + (c.text_tokens ?? 0) * p.cachedText;
    usd += ((i.audio_tokens ?? 0) - (c.audio_tokens ?? 0)) * p.audio + (c.audio_tokens ?? 0) * p.cachedAudio;
    usd += (o.text_tokens ?? 0) * p.textOut + (o.audio_tokens ?? 0) * p.audioOut;
  }
  return usd / 1e6 + (R.totalMs / 60000) * PRICE.transcribePerMin;
}

// ---------- Summary ----------

const median = (xs: number[]) => {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : undefined;
};
const fmt = (ms?: number) => (ms === undefined ? "–" : `${(ms / 1000).toFixed(2)} s`);

export function summarize(rows: Result[]) {
  const out: string[] = [];
  {
    // Older result files also hold GPT-Live runs; only Realtime ones are summarised.
    const rs = rows.filter((r) => (r.backend ?? "realtime") === "realtime" && !r.barge);
    const bs = rows.filter((r) => (r.backend ?? "realtime") === "realtime" && r.barge);
    out.push(`\n## realtime (${rs[0]?.model ?? bs[0]?.model})`);
    out.push(`requests: ${rs.length}, failed connections: ${rs.filter((r) => r.errors.some((e: string) => /^\d{3} |ws error/.test(e))).length}`);
    out.push(`right tool: ${rs.filter((r) => r.correct).length}/${rs.length}`);
    for (const key of Object.keys(CASES)) {
      const k = rs.filter((r) => r.key === key);
      if (!k.length) continue;
      const tools = k.map((r) => r.tools.map((t: any) => t.name).join("+") || "none").join(", ");
      out.push(`  ${key.padEnd(9)} ${k.filter((r) => r.correct).length}/${k.length}  tools: ${tools}  first sound ${fmt(median(k.map((r) => r.firstSoundMs)))}`);
    }
    out.push(`end of speech → first voiced audio: ${fmt(median(rs.map((r) => r.firstSoundMs)))}`);
    out.push(`end of speech → tool call: ${fmt(median(rs.map((r) => r.tools[0]?.atMs)))}`);
    out.push(`tool result → answer audio: ${fmt(median(rs.filter((r) => r.toolOutMs !== undefined).map((r) => r.answerSoundMs - r.toolOutMs)))}`);
    out.push(`extra tool calls (more than one per request): ${rs.filter((r) => r.tools.length > 1).length}`);
    out.push(`words per reply: ${median(rs.map((r) => r.botTx.replace(/\|/g, " ").split(/\s+/).filter(Boolean).length))}`);
    out.push(`session wall clock: ${fmt(median(rs.map((r) => r.totalMs)))}, cost per request: $${(median(rs.map((r) => r.costUsd)) ?? 0).toFixed(4)} (total $${rs.reduce((a, r) => a + (r.costUsd ?? 0), 0).toFixed(3)})`);
    if (bs.length) {
      out.push(`barge-in runs: ${bs.length}`);
      out.push(`  speech detected / playback stopped: ${fmt(median(bs.map((r) => r.bargeDetectMs ?? r.bargeStopMs)))}`);
      out.push(`  answered the new question: ${bs.filter((r) => r.bargeAnsweredMs !== undefined).length}/${bs.length} (median ${fmt(median(bs.map((r) => r.bargeAnsweredMs)))})`);
      out.push(`  kept or finished the first request's tool: ${bs.map((r) => r.tools.map((t: any) => t.name + (t.afterBarge ? "*" : "")).join("+") || "none").join(", ")}  (* = after barge-in)`);
      out.push(`  replies: ${bs.map((r) => JSON.stringify(r.botTx.slice(0, 140))).join(" / ")}`);
    }
  }
  return out.join("\n");
}

// ---------- Main ----------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (values.summary) {
    const rows = readFileSync(values.summary, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    console.log(summarize(rows));
    process.exit(0);
  }
  if (!config.openaiKey) throw new Error("OPENAI_API_KEY is not set in ion-core/.env");
  await ensureAudio();
  mkdirSync(benchDir, { recursive: true });
  const out = values.out ?? join(benchDir, `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.jsonl`);
  const jobs: [string, string | undefined][] = [];
  if (values.all) {
    for (let r = 0; r < Number(values.runs); r++) for (const key of Object.keys(CASES)) jobs.push([key, undefined]);
    for (let r = 0; r < Number(values.runs); r++) jobs.push(["lookup", "chit"]);
  } else {
    if (!values.case) throw new Error("pass --case, or --all");
    jobs.push([values.case, values.barge]);
  }
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const [k, barge] = jobs[next++];
      const r = await runOne(k, barge);
      appendFileSync(out, JSON.stringify(r) + "\n");
      console.error(`${k}${barge ? "+" + barge : ""}: ${r.tools.map((t: any) => t.name).join("+") || "no tool"} | ${r.botTx.slice(0, 90)} | ${r.end}`);
    }
  };
  await Promise.all(Array.from({ length: Number(values.parallel) }, worker));
  console.log(summarize(readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l))));
  console.log(`\nraw results: ${out}`);
  process.exit(0);
}
