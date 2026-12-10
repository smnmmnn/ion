import { execFile } from "node:child_process";

const git = (root: string) =>
  new Promise<string | undefined>((resolve) => execFile("git", ["-C", root, "log", "-1", "--format=%H", "--", "ion-core"], (err, out) => resolve(err ? undefined : out.trim() || undefined)));

const typechecks = (core: string) => new Promise<boolean>((resolve) => execFile("npx", ["tsc", "--noEmit"], { cwd: core, timeout: 120_000 }, (err) => resolve(!err)));

export async function reloadWhenChanged(opts: { root: string; core: string; idle: () => boolean; restart: (from: string, to: string) => void; everyMs?: number }) {
  const started = await git(opts.root);
  if (!started) return;
  let checking = false;
  let broken: string | undefined;
  setInterval(async () => {
    if (checking || !opts.idle()) return;
    checking = true;
    try {
      const now = await git(opts.root);
      if (!now || now === started || now === broken) return;
      if (!(await typechecks(opts.core))) broken = now;
      else if (opts.idle()) opts.restart(started, now);
    } finally {
      checking = false;
    }
  }, opts.everyMs ?? 60_000).unref();
}
