import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Board } from "./board.js";
import { fileLedger } from "./ledger.js";
import { Light, statusFrame } from "./light.js";

const path = process.argv[2] ?? process.env.ION_LIGHT;
if (!path) {
  console.error("Usage: npm run light:demo -- /dev/cu.usbserial-XXXXXXXX or ion-light.local");
  process.exit(1);
}

const board = await Board.open(fileLedger(join(mkdtempSync(join(tmpdir(), "ion-light-")), "ledger.jsonl")));
let conversation = false;
const light = new Light(path, () => statusFrame(board, conversation));
const timer = setInterval(() => light.tick(), 1000);
const hold = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const scene = async (words: string, seconds = 8) => {
  console.log(words);
  light.tick();
  await hold(seconds);
};

await scene("Nothing going on: one dim green dot in the centre.");
const ours = await board.startThread("ours", "r", "/tmp");
await scene("Ion is working on a thread: top-left corner breathes blue.");
await board.startThread("peer", "r", "/tmp", undefined, "another-agent");
await scene("Another agent is working too: top-right corner breathes purple.");
await board.startThread("queued", "r", "/tmp", undefined, undefined, { assignee: "codex" });
await scene("A thread waits for an agent: dim blue corner.");
const asking = await board.startThread("asking", "r", "/tmp");
await board.add(asking.id, "question", "ok?");
await scene("A thread needs you: it jumps to the top-left corner and blinks orange.");
const result = await board.add(ours.id, "result", "done");
await scene("Ion's thread finished, not yet heard: a green corner.");
const failing = await board.startThread("failing", "r", "/tmp");
await board.add(failing.id, "failure", "broke");
await scene("A failure you haven't heard: red. Fifth thread lands on the middle cross.");
conversation = true;
await scene("A conversation is open: the centre breathes white.");
conversation = false;
await board.heard([result.id]);
for (let n = 0; n < 5; n++) await board.startThread(`more${n}`, "r", "/tmp");
await scene("Many threads: four corners, four dots on the cross.");
light.show(["....g", "...g.", "g.g..", ".g...", "....."], "steady", 5);
await scene("The voice draws a picture: a green tick for five seconds.", 6);
clearInterval(timer);
await scene("ion-core stops talking: after twelve seconds the centre blips red.", 16);
light.close();
console.log("Done.");
process.exit(0);
