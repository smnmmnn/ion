const NOTES = [
  { hz: 880, at: 0 },
  { hz: 1320, at: 0.12 },
];
const LENGTH = 0.35;
const VOLUME = 0.2;

let context;

export function unlockChime(AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext) {
  if (!AudioContextClass) return undefined;
  context ??= new AudioContextClass();
  if (context.state !== "running" && context.state !== "closed") context.resume().catch(() => {});
  return context;
}

export function chimeBlockedBy() {
  if (!context) return "no tap yet";
  return context.state === "running" ? undefined : context.state;
}

export function playChime() {
  const ctx = context;
  if (!ctx || ctx.state !== "running") return false;
  const start = ctx.currentTime;
  for (const note of NOTES) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = note.hz;
    gain.gain.setValueAtTime(VOLUME, start + note.at);
    gain.gain.exponentialRampToValueAtTime(0.001, start + note.at + LENGTH);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start + note.at);
    osc.stop(start + note.at + LENGTH);
  }
  return true;
}
