import { config } from "./config.js";

export function localNow(now = new Date(), timeZone = config.timezone) {
  const date = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
  return { date, time, timezone: timeZone };
}

export function describeNow(now = new Date()) {
  const { date, time, timezone } = localNow(now);
  return `It is ${date}, ${time} (${timezone}).`;
}
