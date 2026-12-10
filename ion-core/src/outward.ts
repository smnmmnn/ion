const PROTECTED = /\.claude\/settings|(^|[\s"'=:/~])\.ion\/|\.config\/board|LaunchAgents|(^|[\s"'=:/~])\.env(?![\w.-]*example)\b/i;

const SHELL = [
  /\bgit\b[^|;&\n]*\s(push|send-email|send-pack)\b/i,
  /\bgit\b[^|;&\n]*\s(reset\s+--hard|clean\s+-\w*f|branch\s+-\w*D|filter-branch|filter-repo)\b/,
  /\$\w+\s+push\b/,
  /\bgh\s+api\b[^|;&\n]*(-X\s*|--method[\s=]*)(POST|PUT|PATCH|DELETE)\b/i,
  /\bgh\s+api\b[^|;&\n]*\s(-f|-F|--field|--raw-field|--input)\b/,
  /\bgh\s+(pr|issue|release|repo|gist|secret|variable|workflow|run|label|ruleset|cache)\s+(create|merge|close|comment|delete|edit|review|reopen|upload|set|fork|rename|archive|transfer|run|cancel|rerun|sync|lock|ready)\b/,
  /(^|[\s;&|(`])(curl|wget|http|https|xh)(?=\s)[^|;&\n]*(\s(-d|--data[\w-]*|-F|--form[\w-]*|-T|--upload-file|--json|--post-data|--post-file|--body-data|--body-file)\b|(-X\s*|--request[\s=]*|--method[\s=]*)(POST|PUT|PATCH|DELETE)\b|\s(POST|PUT|PATCH|DELETE)\s)/i,
  /(^|[\s;&|(`])(scp|sftp|ssh|rsync|nc|ncat|ftp|telnet)\s/,
  /(^|[\s;&|(`])(rm|rmdir|unlink|shred|trash|srm)\s/,
  /\bfind\b[^|;&\n]*\s(-delete|-exec\s+rm)\b/,
  /\b(npm|pnpm|yarn|bun)\s+(publish|unpublish|deprecate)\b|\b(cargo|gem|twine|poetry|uv)\s+(publish|push|upload)\b|\bdocker\s+push\b/,
  /\b(vercel|netlify|wrangler|firebase|fly|flyctl|heroku|railway|amplify|surge)\b[^|;&\n]*(\b(deploy|publish|promote|rm|remove|delete|destroy)\b|--prod\b)/,
  /\bsudo\b/,
  /\bosascript\b[\s\S]*\b(send|delete|keystroke|key code|click|make new)\b/i,
  /\bdrive\.py\b[^|;&\n]*\s(send|press)\b/,
  /\bion-ax\b[^|;&\n]*\s(press|key|setvalue)\b/,
];

const READ = new Set("get list search read query find fetch resolve whoami explain describe view lookup guide healthz usage credits autocomplete enrich identify check screenshot metadata context download suggest render preview simulate summary runs catalog draft drafts snapshot inspect status export tabs".split(" "));
const SAFE_SERVERS = /^mcp__(ion|claude_ai_Claude_Docs|claude_ai_tldraw|claude_ai_Figma)__/;
const TYPING = new Set(["type", "left_click_drag"]);

export function leavesTheRoom(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName === "Bash") {
    const command = String(input.command ?? "");
    return PROTECTED.test(command) || SHELL.some((rule) => rule.test(command));
  }
  if (toolName === "Write" || toolName === "Edit" || toolName === "MultiEdit" || toolName === "NotebookEdit") return PROTECTED.test(String(input.file_path ?? input.notebook_path ?? ""));
  if (!toolName.startsWith("mcp__") || SAFE_SERVERS.test(toolName)) return false;
  const raw = toolName.slice(toolName.lastIndexOf("__") + 2);
  const action = raw.toLowerCase();
  if (action === "computer") return TYPING.has(String(input.action ?? ""));
  if (/^(form_input|javascript_tool|file_upload|upload_image)$/.test(action)) return true;
  if (/^(navigate|read_page|find|get_page_text|tabs_context_mcp|tabs_create_mcp|tabs_close_mcp|read_console_messages|read_network_requests|resize_window|gif_creator|list_connected_browsers|select_browser|switch_browser)$/.test(action)) return false;
  const words = raw.split(/[_-]+|(?<=[a-z])(?=[A-Z])/).map((w) => w.toLowerCase());
  if (words.some((w) => /^(send|reply|forward|post|publish|schedule|delete|trash|remove|pay|purchase|book|invite|respond|share|upload|transfer|submit|approve|cancel|purge|terminate|stop)$/.test(w))) return true;
  return !words.some((w) => READ.has(w));
}
