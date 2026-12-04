export function whereText({ where, waiting = 0, airpodsOnMac = false } = {}) {
  if (where === "phone") return "Ion is on this phone.";
  if (airpodsOnMac) return "Your AirPods are on your Mac: say \"Hey Ion\" there. To talk here, switch them to this iPhone in Control Center first.";
  if (where === "mac") return "Ion is on your Mac: updates go to your AirPods there.";
  if (where === "nowhere" && waiting) return `${waiting} update${waiting === 1 ? "" : "s"} waiting for you. Tap Talk to hear ${waiting === 1 ? "it" : "them"}.`;
  return "";
}
