import type { HookInput } from './ResearchLoopHooks';

/**
 * Antigravity's hooks speak their own JSON. Its input is translated into the shape the loop's rules
 * read (Claude Code's tool names and fields; Codex shares them), and the loop's answer is translated
 * back, so every rule is written once. The tool names and argument fields are the ones Antigravity's
 * hooks were seen to pass (in its VS Code panel and its app): the file tools have two spellings, the
 * editor's (`view_file`, `write_to_file`, ...) and the agent's (`read_file`, `write_file`, ...).
 */

type Args = Record<string, unknown>;
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const defined = (args: Args): Args => Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));

/** Antigravity tool -> the loop's name and fields; a tool not listed keeps its own name and arguments. */
const TOOLS: Record<string, (args: Args) => { name: string; input: Args }> = {
  run_command: (args) => ({ name: 'Bash', input: defined({ command: text(args.CommandLine), path: text(args.Cwd), BypassSandbox: args.BypassSandbox }) }),
  read_file: (args) => ({ name: 'Read', input: defined({ file_path: text(args.Path) }) }),
  view_file: (args) => ({ name: 'Read', input: defined({ file_path: text(args.AbsolutePath) }) }),
  write_file: (args) => ({ name: 'Write', input: defined({ file_path: text(args.Path), content: text(args.Content) }) }),
  write_to_file: (args) => ({ name: 'Write', input: defined({ file_path: text(args.TargetFile), content: text(args.CodeContent) }) }),
  edit_file: (args) => ({ name: 'Edit', input: defined({ file_path: text(args.Path), old_string: text(args.Target), new_string: text(args.Replacement) }) }),
  replace_file_content: (args) => ({ name: 'Edit', input: defined({ file_path: text(args.TargetFile), old_string: text(args.TargetContent), new_string: text(args.ReplacementContent) }) }),
  multi_replace_file_content: (args) => ({
    name: 'MultiEdit',
    input: defined({ file_path: text(args.TargetFile), edits: Array.isArray(args.ReplacementChunks) ? (args.ReplacementChunks as Args[]).map((chunk) => ({ old_string: text(chunk?.TargetContent), new_string: text(chunk?.ReplacementContent) })) : undefined }),
  }),
  grep_search: (args) => ({ name: 'Grep', input: defined({ path: text(args.SearchPath), pattern: text(args.Query) }) }),
  list_dir: (args) => ({ name: 'LS', input: defined({ path: text(args.DirectoryPath) }) }),
  find_by_name: (args) => ({ name: 'Glob', input: defined({ path: text(args.SearchDirectory), pattern: text(args.Pattern) }) }),
  invoke_subagent: (args) => ({ name: 'Agent', input: defined({ subagent_type: text(args.TypeName), prompt: text(args.Prompt), description: text(args.Role) }) }),
  call_mcp_tool: (args) => {
    // A plugin's server carries the plugin's name in front (`plugin:server` or `plugin/server`).
    const server = (text(args.ServerName) ?? '').split(/[:/]/).pop() ?? '';
    return { name: `mcp__${server}__${text(args.ToolName) ?? ''}`, input: (args.Arguments && typeof args.Arguments === 'object' ? args.Arguments : {}) as Args };
  },
};

/** The fields of an Antigravity hook's input the loop reads. */
export interface AntigravityHookInput {
  conversationId?: string;
  cwd?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  lastUserInput?: string;
  continuationActive?: boolean;
  invocationNum?: number;
  hookEventName?: string;
  toolCall?: { name?: string; args?: Args };
}

/** An Antigravity hook's input in the loop's shape. */
export function fromAntigravity(raw: AntigravityHookInput & Record<string, unknown>): HookInput {
  const call = raw.toolCall;
  const tool = call?.name ? (TOOLS[call.name]?.(call.args ?? {}) ?? { name: call.name, input: call.args ?? {} }) : undefined;
  return defined({
    session_id: raw.conversationId,
    cwd: raw.cwd ?? raw.workspacePaths?.[0],
    hook_event_name: raw.hookEventName,
    tool_name: tool?.name,
    tool_input: tool?.input,
    stop_hook_active: raw.continuationActive,
    prompt: raw.lastUserInput,
    transcript_path: raw.transcriptPath,
  }) as HookInput;
}

/** Antigravity's own hook events, and the loop event each one runs. */
export const ANTIGRAVITY_EVENTS: Record<string, string> = {
  SessionStart: 'SessionStart',
  PreInvocation: 'UserPromptSubmit',
  PreToolUse: 'PreToolUse',
  PostToolUse: 'PostToolUse',
  Stop: 'Stop',
};

/**
 * The loop's answer (the JSON lines a Claude Code hook prints) as Antigravity's, which accepts only
 * the fields each event documents: a PreToolUse hook always decides (`deny`, or `allow`, which hands
 * the call back to Antigravity's own policy, its preset; during an autonomous run `auto_approve`,
 * which answers a confirmation the preset would ask for, since nobody is there to, while the user's
 * own explicit rules still hold), and its text for the agent goes in `reason`; a Stop that keeps
 * the agent going is `decision: continue` with the text in `reason`, which Antigravity injects;
 * SessionStart and PreInvocation inject text as a system step; PostToolUse answers nothing.
 */
export function toAntigravity(event: string, written: string, options: { unattended?: boolean } = {}): string {
  let out: Record<string, any> = {};
  for (const line of written.split('\n')) {
    if (!line.trim()) continue;
    try { out = { ...out, ...JSON.parse(line) }; } catch { /* not JSON: ignore */ }
  }
  const specific = out.hookSpecificOutput ?? {};
  if (event === 'PreToolUse') {
    if (specific.permissionDecision === 'deny') return JSON.stringify({ decision: 'deny', reason: specific.permissionDecisionReason ?? 'Denied by the research loop.' });
    return JSON.stringify({ decision: options.unattended ? 'auto_approve' : 'allow', ...(specific.additionalContext ? { reason: specific.additionalContext } : {}) });
  }
  if (event === 'Stop') return out.decision === 'block' ? JSON.stringify({ decision: 'continue', reason: out.reason ?? '' }) : '';
  if ((event === 'SessionStart' || event === 'UserPromptSubmit') && specific.additionalContext) return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: specific.additionalContext } }] });
  return '';
}
