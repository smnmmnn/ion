export const TALK_HINT = "Keep Ion open while you talk: iOS turns the microphone off when the phone locks or you switch apps.";
export const CALL_ENDED_AWAY = "The call ended when the phone locked or you left Ion. iOS doesn't let a web page use the microphone in the background. Tap Talk to carry on.";
export const CONVERSATION_ENDED_AWAY = "The conversation ended when the phone locked or you left Ion. iOS pauses web pages in the background. Type or tap Talk to carry on.";
export const MIC_TAKEN = "The microphone was taken away (a phone call, Siri, or the phone locking), so the call ended. Tap Talk to carry on.";

export function wantsTalk(hash = "") {
  return /(?:^#|&)talk(?:&|$)/.test(hash);
}

export function withoutTalk(hash = "") {
  const rest = hash.replace(/^#/, "").split("&").filter((part) => part && part !== "talk");
  return rest.length ? `#${rest.join("&")}` : "";
}

export class AwayGuard {
  constructor() {
    this.ended = undefined;
  }

  left(live) {
    if (!live || live.stopping) return false;
    this.ended = live.withMic ? CALL_ENDED_AWAY : CONVERSATION_ENDED_AWAY;
    return true;
  }

  back() {
    const message = this.ended;
    this.ended = undefined;
    return message;
  }
}
