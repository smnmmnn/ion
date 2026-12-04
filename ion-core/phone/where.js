export function whereText({ where, waiting = 0 } = {}) {
  if (where === "phone") return "Ion is on this phone.";
  if (where === "mac") return "Ion is on your Mac: updates go to your AirPods there.";
  if (where === "nowhere" && waiting) return `${waiting} update${waiting === 1 ? "" : "s"} waiting for you. Tap Talk to hear ${waiting === 1 ? "it" : "them"}.`;
  return "";
}
