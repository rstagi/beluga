import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenGateway } from '../src/agent/mcp-gateway.js';
import { findCodex } from '../src/agent/runtime/codex/app-server.js';
import { createClaudeBackend } from '../src/agent/runtime/claude/runner.js';
import { createCodexBackend } from '../src/agent/runtime/codex/runner.js';
import { ToolHost } from '../src/agent/tool-host.js';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { claudeServers } from '../src/capabilities/adapters/claude-servers.js';
import { codexServers } from '../src/capabilities/adapters/codex-servers.js';
import { type McpLinkOptions, mcpLinks, wayTo } from '../src/capabilities/adapters/mcp-link.js';
import { Relay } from '../src/capabilities/adapters/relay.js';
import { SIGN_IN_FILE, SignInFile } from '../src/capabilities/adapters/sign-in-file.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import { McpGateway } from '../src/capabilities/gateway.js';
import { SignIns } from '../src/capabilities/sign-ins.js';
import { claudeModel, codexModel, type FakeModel, type ScriptedCall } from './fake-models.js';
import { waitFor } from './helpers.js';
import { type HttpFixture, httpFixture } from './mcp-http-fixture.js';
import { room } from './runtime-conformance.js';

/**
 * The gateway against the real Claude Code and the real Codex, each with a model that makes the same
 * calls twice: with the agent's own copies of your servers, and through Beluga. What the model is
 * given, what it gets back and what you are asked have to be the same.
 */

const FIXTURE = path.resolve('tests/fixtures/mcp-server.mjs');
const CLI = { command: process.execPath, args: [path.resolve('node_modules/tsx/dist/cli.mjs'), path.resolve('src/cli.ts')] };
const closing: Array<() => unknown> = [];
let home: string;
let web: HttpFixture;

beforeEach(async () => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gateway-')));
  for (const dir of ['claude', 'codex', 'w', 'beluga']) mkdirSync(path.join(home, dir));
  web = await httpFixture();
  closing.push(web.close);
  // None of your own settings, sign-ins or keys: this computer's Claude Code and Codex start on empty homes.
  vi.stubEnv('HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'claude'));
  vi.stubEnv('CODEX_HOME', path.join(home, 'codex'));
  vi.stubEnv('BELUGA_HOME', path.join(home, 'beluga'));
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-fake');
  vi.stubEnv('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1');
});
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

/** The gateway as the daemon makes it, for a home with no projects. */
function gatewayFor(backend: AgentBackend): { gateway: McpGateway; connections: ServerConnections; signIns: SignIns } {
  const signIns = new SignIns(new SignInFile(path.join(home, 'beluga', SIGN_IN_FILE)));
  const links: McpLinkOptions = { vars: () => process.env, home, fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) };
  const connections = new ServerConnections(mcpLinks(links));
  const relay = new Relay({ wayTo: (s, lost) => wayTo(s, links, lost), serve: CLI, keys: path.join(home, 'beluga', 'run-keys'), failed: (s, p) => connections.found(s, p) });
  const gateway = new McpGateway({
    connections: () => connections,
    accounts: (url) => signIns.accounts(url),
    copiesFor: async (run) => (run.runtime === 'claude' ? claudeServers(run.cwd, { vars: run.vars, home, managed: path.join(home, 'none') }) : codexServers(run.entries ?? [], run.vars, home)),
    ownTools: async (_runtime, folder, names) => backend.mcpCopiedTools!(folder, names),
    relay,
    home,
  });
  closing.push(() => signIns.close(), () => connections.closeAll(), () => relay.kill());
  return { gateway, connections, signIns };
}

interface Seen {
  readonly tools: unknown;
  readonly answers: unknown;
  readonly asked: ReadonlyArray<readonly [string, unknown]>;
  readonly requests: FakeModel['requests'];
}

async function turn(backend: AgentBackend, model: FakeModel, open: OpenGateway | undefined, read: (model: FakeModel) => Pick<Seen, 'tools' | 'answers'>, more: Partial<AgentRunInput> = {}): Promise<Seen> {
  const asked: Array<[string, unknown]> = [];
  const cwd = path.join(home, 'w');
  const input: AgentRunInput = {
    prompt: 'go', requesterName: 'kay', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal,
    onEvent: () => undefined, onFileTouched: () => undefined, ownerMcp: true,
    canUseTool: async (name, args) => (asked.push([name, args]), !name.endsWith('__fail')),
    place: { cwd, additionalDirectories: [], autoEdit: true, onSession: () => undefined },
    ...(open ? { mcpGateway: open } : {}),
    ...more,
  };
  expect(await backend.run(input)).toContain('done');
  return { ...read(model), asked, requests: model.requests };
}

/** The first run is on the agent's own copies while they are compared. The next one is served. */
async function served(gateway: McpGateway, run: Parameters<OpenGateway>[0], names: readonly string[]): Promise<void> {
  const mounted = await gateway.open(run, undefined as never);
  expect(mounted).toBeUndefined();
  await waitFor(() => !gateway.busy, 25_000);
  const again = await gateway.open(run, undefined as never);
  expect(Object.keys(again?.servers ?? {}).sort()).toEqual([...names].sort());
  again?.close();
}

const CALLS = (local: string): ScriptedCall[] => [
  { server: local, tool: 'echo', args: { say: 'hi' } },
  { server: local, tool: 'echo', args: { wrong: 1 } },
  { server: local, tool: 'where', args: {} },
  { server: local, tool: 'fail', args: {} },
  { server: 'web', tool: 'whoami', args: {} },
  { server: 'web', tool: 'grow', args: {} },
];

describe('the same calls, natively and through the gateway', () => {
  it('Claude Code: the same tools, instructions, answers and questions', { timeout: 60_000 }, async () => {
    writeFileSync(path.join(home, 'claude', '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { 'my.local': { command: process.execPath, args: [FIXTURE], env: { API_KEY: '${MINE}' } }, web: { type: 'http', url: web.url } } }));
    const plugin = path.join(home, 'tools-plugin');
    mkdirSync(path.join(home, 'claude', 'plugins'));
    mkdirSync(path.join(plugin, '.claude-plugin'), { recursive: true });
    writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'tools', version: '1.0.0' }));
    writeFileSync(path.join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { files: { command: process.execPath, args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs'] } } }));
    writeFileSync(path.join(plugin, 'server.mjs'), `await import(${JSON.stringify(pathToFileURL(FIXTURE).href)});`);
    writeFileSync(path.join(home, 'claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'tools@mine': [{ scope: 'user', installPath: plugin, version: '1.0.0', installedAt: '2026-01-01T00:00:00.000Z', lastUpdated: '2026-01-01T00:00:00.000Z' }] } }));
    writeFileSync(path.join(home, 'claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'tools@mine': true }, permissions: { deny: ['mcp__my_local__stall'], allow: ['mcp__web__whoami'] } }));
    vi.stubEnv('MINE', 'from-env');
    vi.stubEnv('ENABLE_TOOL_SEARCH', 'false');
    const read = ({ requests }: FakeModel): Pick<Seen, 'tools' | 'answers'> => ({
      tools: (requests[0]!.tools as Array<{ name: string }>).filter((t) => /^mcp__(my_local|web|plugin_tools_files)__/.test(t.name)),
      answers: (requests.at(-1)!.messages as Array<{ role: string; content: unknown }>).flatMap((m) => (m.role === 'user' && Array.isArray(m.content) ? m.content.filter((b: { type: string }) => b.type === 'tool_result') : [])).map(({ cache_control: _c, ...b }: Record<string, unknown>) => b),
    });
    const backend = createClaudeBackend({ cwd: home, autoEdit: false, additionalDirectories: [], bridge: room });
    const run = async (open?: OpenGateway): Promise<Seen> => {
      const model = await claudeModel([...CALLS('my.local'), { server: 'plugin:tools:files', tool: 'where', args: {} }, { server: '', tool: 'ReadMcpResourceTool', args: { server: 'my.local', uri: 'note://1' } }, { server: 'my.local', tool: 'die', args: {} }, { server: 'my.local', tool: 'echo', args: { say: 'again' } }]);
      closing.push(model.close);
      vi.stubEnv('ANTHROPIC_BASE_URL', model.url);
      return turn(backend, model, open, read);
    };
    const native = await run();
    const before = web.seen.length;
    const { gateway } = gatewayFor(backend);
    await served(gateway, { runtime: 'claude', cwd: path.join(home, 'w'), vars: process.env, env: process.env }, ['my.local', 'plugin:tools:files', 'web']);
    const through = await run(gateway.open);
    expect(web.seen.length).toBeGreaterThan(before);
    expect(through.tools).toEqual(native.tools);
    expect((native.tools as unknown[]).length).toBe(13);
    expect(through.answers).toEqual(native.answers);
    expect((native.answers as unknown[]).length).toBe(10);
    expect(JSON.stringify((native.answers as unknown[]).at(-1))).toContain('again');
    expect(JSON.stringify(native.answers)).toContain('A note.');
    expect(through.asked).toEqual(native.asked);
    expect(native.asked.length).toBeGreaterThan(3);
    for (const seen of [native, through]) expect(JSON.stringify(seen.requests[0])).toContain('Say echo first.');
  });

  it.skipIf(!findCodex())('Codex: the same tools, answers and questions, for an address and for a program', { timeout: 60_000 }, async () => {
    const read = ({ requests }: FakeModel): Pick<Seen, 'tools' | 'answers'> => ({
      tools: (requests[0]!.tools as Array<{ name?: string }>).filter((t) => /^mcp__(local|web)$/.test(t.name ?? '')),
      answers: (requests.at(-1)!.input as Array<{ type: string; output?: unknown }>).filter((i) => i.type === 'function_call_output').map((i) => JSON.parse(JSON.stringify(i.output).replace(/Wall time: [\d.]+ seconds/g, 'Wall time'))),
    });
    const host = new ToolHost(CLI);
    closing.push(() => host.close());
    const backend = createCodexBackend({ cwd: home, autoEdit: true, additionalDirectories: [], bridge: room, toolHost: host });
    const run = async (open?: OpenGateway): Promise<Seen> => {
      const model = await codexModel([...CALLS('local'), { server: '', tool: 'read_mcp_resource', args: { server: 'local', uri: 'note://1' } }, { server: 'local', tool: 'die', args: {} }, { server: 'local', tool: 'echo', args: { say: 'again' } }]);
      closing.push(model.close);
      writeFileSync(path.join(home, 'codex', 'config.toml'), `model = "gpt-5"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${model.url}/v1"\nwire_api = "responses"\nsupports_websockets = false\n[mcp_servers.web]\nurl = "${web.url}"\nbearer_token_env_var = "MINE"\n[mcp_servers.web.http_headers]\nX-Mine = "yes"\n[mcp_servers.local]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(FIXTURE)}]\ndisabled_tools = ["stall"]\n[mcp_servers.local.env]\nAPI_KEY = "k"\n[mcp_servers.local.tools.where]\napproval_mode = "approve"\n`);
      // A model it doesn't know gets its tools whole, not by name.
      return turn(backend, model, open, read, { model: 'gpt-5' });
    };
    vi.stubEnv('MINE', 'from-env');
    const native = await run();
    const { gateway } = gatewayFor(backend);
    const entries = await backend.mcpEntries!(path.join(home, 'w'));
    await served(gateway, { runtime: 'codex', cwd: path.join(home, 'w'), vars: process.env, env: process.env, entries }, ['local', 'web']);
    const through = await run(gateway.open);
    expect(through.tools).toEqual(native.tools);
    expect((native.tools as Array<{ tools: unknown[] }>).map((t) => t.tools.length)).toEqual([5, 2]);
    expect(through.answers).toEqual(native.answers);
    expect((native.answers as unknown[]).length).toBe(9);
    expect(JSON.stringify(native.answers)).toContain('A note.');
    expect(through.asked).toEqual(native.asked);
    expect(native.asked.length).toBeGreaterThan(2);
  });
});
