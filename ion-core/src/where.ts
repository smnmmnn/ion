export type Where = "mac" | "phone" | "nowhere";

export interface Surfaces {
  phoneInCall: boolean;
  macHeadset: boolean;
  earConnected: boolean;
}

export function whereIonIs(s: Surfaces): Where {
  if (s.phoneInCall) return "phone";
  if (s.macHeadset && s.earConnected) return "mac";
  return "nowhere";
}

export function routeFor(msgType: string, where: Where): "phone" | "mac" | "queue" {
  if (where === "phone") return "phone";
  if (msgType === "announce") return where === "mac" ? "mac" : "queue";
  return "mac";
}

export function isArrival(from: Where, to: Where): boolean {
  return from === "nowhere" && to !== "nowhere";
}
