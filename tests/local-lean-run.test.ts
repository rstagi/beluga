import { describe, expect, it } from 'vitest';
import { LEAN_BOARD_TOOL_NAMES } from '../src/agent/board-tools.js';
import { LEAN_LEFT_OUT_BUILTINS, leanRun } from '../src/agent/lean-run.js';
import { runInstructions } from '../src/agent/run-instructions.js';
import { endpointEnv, onEndpoint, usageMeter } from '../src/agent/runtime/local.js';
import { toOpenAIRequest } from '../src/agent/runtime/openai-format.js';
import { runToolSuites } from '../src/agent/run-tools.js';
import type { AgentRunInput, RoomBridge } from '../src/agent/types.js';
import type { ViewShelf } from '../src/agent/view-tools.js';

// Tool definitions are built from their deps lazily: any stub does.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const stub: any = new Proxy(() => stub, { get: (_t, k) => (k === 'then' ? undefined : stub), apply: () => stub });

const tools = [{ name: 'Bash', description: 'Run a command', input_schema: { type: 'object', properties: { command: { type: 'string' } } } }];
const sys = (fingerprint: string) => [
  { type: 'text', text: `x-anthropic-billing-header: cc_version=2.1.301.${fingerprint}; cc_entrypoint=sdk-ts;` },
  { type: 'text', text: 'You are Claude Code.', cache_control: { type: 'ephemeral' } },
  { type: 'text', text: 'Beluga instructions.' },
];

describe('prompt cache on a local endpoint (BLG-1628)', () => {
  it('two requests of one conversation share a byte-identical prefix up to the new turn', () => {
    const first = toOpenAIRequest({ model: 'q', system: sys('eca'), tools, messages: [{ role: 'user', content: 'test' }] });
    // The attribution block's fingerprint differs (another first message, as a new conversation each message makes it).
    const second = toOpenAIRequest({
      model: 'q',
      system: sys('20f'),
      tools,
      messages: [
        { role: 'user', content: 'test' },
        { role: 'assistant', content: [{ type: 'text', text: 'Hi.' }] },
        { role: 'user', content: 'what model are you?' },
      ],
    });
    const before = first.messages as unknown[];
    const after = second.messages as unknown[];
    expect(JSON.stringify(after.slice(0, before.length))).toBe(JSON.stringify(before));
    expect(JSON.stringify(second.tools)).toBe(JSON.stringify(first.tools));
    expect((before[0] as { content: string }).content).toBe('You are Claude Code.\nBeluga instructions.');
  });

  it('Claude Code is told to leave the attribution block out', () => {
    expect(endpointEnv({ label: 'L', baseUrl: 'http://127.0.0.1:8080/v1', model: 'q' }).CLAUDE_CODE_ATTRIBUTION_HEADER).toBe('0');
  });
});

describe('fewer tools on a local endpoint (BLG-1628)', () => {
  const full = {
    prompt: 'hi',
    signal: new AbortController().signal,
    onEvent: () => undefined,
    onFileTouched: () => undefined,
    canUseTool: async () => true,
    ownerMcp: true,
    chrome: stub,
    board: stub,
    taskBrief: 'Open a task with task_define.',
    sentinelTools: stub,
    sentinelBrief: 'Sentinels.',
    dashboardTools: stub,
    phoneTools: stub,
    phoneBrief: 'Your phone.',
    macTools: stub,
    callNotesTools: stub,
    mcpTools: stub,
    chatTools: stub,
    threadTools: stub,
    shareTools: stub,
  } as unknown as AgentRunInput;
  const count = (input: AgentRunInput): string[] => Object.values(runToolSuites(input, stub as RoomBridge, stub as ViewShelf, '/tmp')).flatMap((s) => s.tools.map((t) => `mcp__${s.name}__${t.name}`));

  it('a local-endpoint run lists far fewer tools than a run on Claude, and keeps files, commands and search', () => {
    const target = { label: 'Lucebox', baseUrl: 'http://127.0.0.1:8080/v1', model: 'q', format: 'openai' as const };
    const local = onEndpoint(full, target, () => undefined, usageMeter(), { dir: '/tmp/endpoint-claude', missed: [] });
    const lean = count(local);
    const all = count(full);
    expect(lean.length).toBeLessThan(all.length / 10);
    expect(lean).toContain('mcp__beluga__send_chat');
    expect(lean).not.toContain('mcp__beluga_phone__phone_tap');
    // The compact board stays (factory work is often a board task); its admin tools don't.
    expect(lean).toEqual(expect.arrayContaining(['get', 'list', 'update', 'note', 'attach_proof', 'create', 'brief_edit'].map((n) => `mcp__beluga_board__task_${n}`)));
    expect(lean.filter((n) => n.startsWith('mcp__beluga_board__')).sort()).toEqual([...LEAN_BOARD_TOOL_NAMES].sort());
    expect(lean).not.toContain('mcp__beluga_board__board_create');
    expect(local.lean).toBe(true);
    expect(local.chrome).toBeUndefined();
    expect(local.taskBrief).toBeUndefined();
    // Claude Code's own: its agent-team and scheduling tools go; files, commands and search stay.
    expect(local.leaveOutTools).toEqual(expect.arrayContaining(['Workflow', 'CronCreate', 'SendMessage']));
    for (const core of ['Bash', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Agent']) expect(LEAN_LEFT_OUT_BUILTINS).not.toContain(core);
  });

  it('an endpoint set to Full tools gets everything', () => {
    const target = { label: 'Gateway', baseUrl: 'https://gw.example.com/v1', model: 'q', format: 'openai' as const, tools: 'full' as const };
    const run = onEndpoint(full, target, () => undefined, usageMeter(), { dir: '/tmp/endpoint-claude', missed: [] });
    expect(count(run).length).toBe(count(full).length);
    expect(run.leaveOutTools).toBeUndefined();
    expect(leanRun(full).lean).toBe(true);
  });

  it('a factory member\'s local run lists the compact board, with short descriptions, and a friend\'s board asks stay', () => {
    const target = { label: 'Lucebox', baseUrl: 'http://127.0.0.1:8080/v1', model: 'q', format: 'openai' as const };
    const factory = { ...full, ownerMcp: false, boardAsks: 'writes' } as unknown as AgentRunInput;
    const run = onEndpoint(factory, target, () => undefined, usageMeter(), { dir: '/tmp/endpoint-claude', missed: [] });
    expect(run.boardAsks).toBe('writes');
    const board = runToolSuites(run, stub as RoomBridge, stub as ViewShelf, '/tmp').beluga_board;
    expect(board?.tools.map((t) => t.name).sort()).toEqual(['task_attach_proof', 'task_brief_edit', 'task_create', 'task_get', 'task_list', 'task_note', 'task_update']);
    for (const t of board?.tools ?? []) expect(t.description.length).toBeLessThan(260);
    expect(runInstructions(run, 'Kayra')).toContain('task_get with no key');
  });
});
