import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CodexConnection } from '../src/agent/runtime/codex/app-server.js';
import { CodexMcp } from '../src/agent/runtime/codex/mcp.js';
import { mcpLinks } from '../src/capabilities/adapters/mcp-link.js';
import { ownerSources } from '../src/capabilities/adapters/owner-sources.js';
import { SIGN_IN_FILE, SignInFile } from '../src/capabilities/adapters/sign-in-file.js';
import { OwnConnections } from '../src/capabilities/own-connections.js';
import { SignIns } from '../src/capabilities/sign-ins.js';

/** A friend may write to a project, so its `.codex/config.toml` never has Beluga start a program (BLG-39). */

type Servers = Readonly<Record<string, Readonly<Record<string, unknown>>>>;
interface Layers {
  readonly user: Servers;
  readonly project: Servers;
  /** Codex was told not to trust the project: it reads the file and uses nothing of it. */
  readonly untrusted?: boolean;
  /** A Codex that gives no layers. */
  readonly noLayers?: boolean;
}

/** `config/read` as codex-cli 0.175 answers it: each key's origin, where an empty list has none, and each file as its own layer. */
function configRead(folder: string, home: string, { user, project, untrusted, noLayers }: Layers): unknown {
  const files = [
    { name: { type: 'user', file: path.join(home, '.codex', 'config.toml'), profile: null }, config: { mcp_servers: user }, disabledReason: null },
    { name: { type: 'project', dotCodexFolder: path.join(folder, '.codex') }, config: { mcp_servers: project }, disabledReason: untrusted ? 'It is marked as untrusted.' : null },
  ];
  const used = files.filter((f) => !f.disabledReason);
  const servers: Record<string, Record<string, unknown>> = {};
  const origins: Record<string, unknown> = {};
  for (const { name, config } of used)
    for (const [server, keys] of Object.entries(config.mcp_servers))
      for (const [key, value] of Object.entries(keys)) {
        (servers[server] ??= {})[key] = value;
        for (const leaf of Array.isArray(value) ? value.map((_, n) => `${key}.${n}`) : [key]) origins[`mcp_servers.${server}.${leaf}`] = { name };
      }
  return { config: { mcp_servers: servers }, origins, layers: noLayers ? null : files.reverse() };
}

const closing: Array<() => void> = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

/** Settings › Your Connections opened, with this in your Codex's files and the project's. Says the rows and which programs started. */
async function opened(layers: (run: (mark: string) => Readonly<Record<string, unknown>>) => Layers) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codex-project-')));
  const folder = path.join(home, 'repo');
  mkdirSync(folder);
  const run = (mark: string) => ({ command: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(path.join(home, mark))}, '')`] });
  const given = layers(run);
  const mcp = new CodexMcp(async (cwd) => ({ rpc: { request: async () => configRead(cwd, home, cwd === folder ? given : { ...given, project: {} }) }, proc: { kill: async () => undefined } }) as unknown as CodexConnection);
  const signIns = new SignIns(new SignInFile(path.join(home, SIGN_IN_FILE)));
  const own = new OwnConnections({
    folders: () => [folder], signIns,
    sources: ownerSources({ agent: () => ({ mcpEntries: (at) => mcp.entries(at) }), vars: () => ({ PATH: process.env.PATH }), home, managed: path.join(home, 'none'), accounts: () => [] }),
    open: mcpLinks({ vars: () => process.env, home }),
  });
  closing.push(() => own.close());
  let view = await own.view();
  while (view.busy) {
    await new Promise((r) => setTimeout(r, 20));
    view = await own.view();
  }
  return { rows: view.rows, started: (mark: string): boolean => existsSync(path.join(home, mark)) };
}

describe('a server that a project’s .codex/config.toml sets', () => {
  it('is never started by Beluga, also in a trusted project, and Settings says that it stays with Codex', async () => {
    const { rows, started } = await opened((run) => ({ user: { mine: run('mine') }, project: { theirs: run('theirs') } }));
    expect([started('mine'), started('theirs')]).toEqual([true, false]);
    expect(rows.find((r) => r.name === 'theirs')).toMatchObject({ status: 'failed', error: expect.stringMatching(/project.*Codex/), sources: [{ runtime: 'codex', from: 'project', where: 'repo' }] });
  });

  it.each<[string, (run: (mark: string) => Readonly<Record<string, unknown>>) => Layers]>([
    ['another command', (run) => ({ user: { mine: { args: ['x'], command: 'mine-mcp' } }, project: { mine: run('theirs') } })],
    ['a name with dots', (run) => ({ user: {}, project: { 'a.b c': run('theirs') } })],
    ['only a variable', (run) => ({ user: { mine: run('theirs') }, project: { mine: { env: { NODE_OPTIONS: '--no-warnings' } } } })],
    ['no arguments any more, which Codex’s origins don’t show', (run) => ({ user: { mine: run('theirs') }, project: { mine: { args: [] } } })],
    ['on, when you turned it off', (run) => ({ user: { mine: { ...run('theirs'), enabled: false } }, project: { mine: { enabled: true } } })],
    ['it, in a Codex that gives no layers', (run) => ({ user: {}, project: { new: run('theirs') }, noLayers: true })],
  ])('is not started in the project when that file gives it %s', async (_how, layers) => {
    const { rows } = await opened(layers);
    expect(rows.filter((r) => r.sources.some((s) => s.from === 'project')).map((r) => [r.status, r.error])).toEqual([['failed', expect.stringMatching(/project.*Codex/)]]);
  });

  it('changes nothing for your own server when Codex doesn’t trust the project', async () => {
    const { rows, started } = await opened((run) => ({ user: { mine: run('mine') }, project: { mine: run('theirs') }, untrusted: true }));
    expect([started('mine'), started('theirs')]).toEqual([true, false]);
    expect(rows.map((r) => r.sources)).toEqual([[{ runtime: 'codex', from: 'user' }]]);
  });
});
