import { config } from "./config.js";
import type { Task } from "./store.js";

/** What Ion has cost: Claude Code workers (recorded per task) and, with an admin key, OpenAI. */

export const COST_PERIODS = ["today", "week", "month", "all"] as const;
export type CostPeriod = (typeof COST_PERIODS)[number];

/** Start of the period in local time: today since midnight, week and month as the last 7 and 30 days. */
export function periodStart(period: CostPeriod, now = new Date()): Date | undefined {
  if (period === "all") return undefined;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (period === "week") start.setDate(start.getDate() - 6);
  if (period === "month") start.setDate(start.getDate() - 29);
  return start;
}

const round = (usd: number) => Math.round(usd * 100) / 100;

/** Claude Code worker spend for tasks created since `since`. */
export function workerCosts(tasks: Task[], since?: Date) {
  const inPeriod = tasks.filter((t) => !since || new Date(t.createdAt) >= since);
  const costed = inPeriod.filter((t) => typeof t.costUsd === "number");
  const top = [...costed].sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0)).slice(0, 3);
  return {
    usd: round(costed.reduce((sum, t) => sum + (t.costUsd ?? 0), 0)),
    tasks: costed.length,
    priciest: top.map((t) => ({ id: t.id, title: t.title, usd: round(t.costUsd ?? 0) })),
  };
}

interface CostsPage {
  data?: { results?: { amount?: { value?: number } }[] }[];
  has_more?: boolean;
  next_page?: string;
}

/**
 * The OpenAI organization's spend since `since`, from the Costs API. It needs an admin key
 * (OPENAI_ADMIN_KEY); the normal API key can't read billing. Covers the whole organization,
 * so it includes anything else using the same OpenAI account.
 */
export async function openaiCosts(since: Date, fetcher: typeof fetch = fetch, adminKey = config.openaiAdminKey) {
  if (!adminKey) return { unavailable: "Set OPENAI_ADMIN_KEY in ion-core/.env to include OpenAI voice and dictation costs." };
  let usd = 0;
  let page: string | undefined;
  for (let i = 0; i < 10; i++) {
    const url = new URL("https://api.openai.com/v1/organization/costs");
    url.searchParams.set("start_time", String(Math.floor(since.getTime() / 1000)));
    url.searchParams.set("bucket_width", "1d");
    url.searchParams.set("limit", "180");
    if (page) url.searchParams.set("page", page);
    const res = await fetcher(url, { headers: { Authorization: `Bearer ${adminKey}` } });
    if (!res.ok) return { unavailable: `OpenAI costs request failed: ${res.status}` };
    const body = (await res.json()) as CostsPage;
    for (const bucket of body.data ?? []) for (const r of bucket.results ?? []) usd += Number(r.amount?.value ?? 0);
    if (!body.has_more || !body.next_page) break;
    page = body.next_page;
  }
  return { usd: round(usd) };
}

/** OpenAI's Costs API goes back as far as asked; "all" asks for the last year. */
export async function spending(tasks: Task[], period: CostPeriod, fetcher: typeof fetch = fetch, adminKey = config.openaiAdminKey, now = new Date()) {
  const since = periodStart(period, now);
  const claude = workerCosts(tasks, since);
  const openai = await openaiCosts(since ?? new Date(now.getTime() - 365 * 86400_000), fetcher, adminKey).catch((err) => ({
    unavailable: `OpenAI costs request failed: ${err instanceof Error ? err.message : String(err)}`,
  }));
  const total = "usd" in openai ? round(claude.usd + (openai.usd ?? 0)) : undefined;
  return {
    period,
    currency: "USD",
    claude_workers: claude,
    openai,
    ...(total !== undefined ? { total_usd: total } : {}),
    note: "Claude covers tasks Ion ran; quick lookups and self-reviews aren't counted. OpenAI is the whole OpenAI account, if available.",
  };
}
