export function boardTarget(env: NodeJS.ProcessEnv = process.env) {
  const remote = env.ION_BOARD_URL?.trim().replace(/\/+$/, "") || undefined;
  const url = remote ?? `http://127.0.0.1:${Number(env.ION_BOARD_PORT ?? 4100)}`;
  return { url, localServe: !remote, bind: "127.0.0.1" as const, open: `${url}/c/ion`, api: `${url}/api/board` };
}
