export type Where = "mac" | "phone" | "nowhere";

export interface Surfaces {
  phoneInCall: boolean;
  macHeadset: boolean;
  earConnected: boolean;
}

export function whereIonIs(s: Surfaces): Where {
  if (s.macHeadset && s.earConnected) return "mac";
  if (s.phoneInCall) return "phone";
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

export function handoff(from: Where, to: Where): { standby: boolean; endPhoneCall: boolean } {
  return { standby: to === "phone", endPhoneCall: from === "phone" && to === "mac" };
}
