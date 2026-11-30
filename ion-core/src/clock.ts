/** The user's local date and time, in words Ion can say. Time zone: ION_TIMEZONE, else the Mac's. */
export function localNow(now = new Date(), timeZone = process.env.ION_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const date = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
  return { date, time, timezone: timeZone };
}

/** One line for instructions and prompts. */
export function describeNow(now = new Date()) {
  const { date, time, timezone } = localNow(now);
  return `It is ${date}, ${time} (${timezone}).`;
}
