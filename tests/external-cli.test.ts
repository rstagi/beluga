import { REMOTE_FULL_WARNING } from '../src/shared/remote-full.js';
import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { phoneMay } from '../src/companion/coverage.js';
import { mayCall } from '../src/daemon/server.js';
import { METHODS } from '../src/ipc/api.js';
import { MCP_USAGE, runMcp } from '../src/cli/mcp.js';
import { COMMANDS, parseCommand } from '../src/cli/args.js';
import { externalConfigPath, readExternalConfig } from '../src/external/adapters/config-file.js';
import { grantFilePath } from '../src/external/adapters/grant-file.js';
import { clearDaemonInfo } from '../src/daemon/files.js';
import { parseConfig } from '../src/config.js';
import { type RunningDaemon, startDaemon } from '../src/daemon/main.js';
import { needExternal } from '../src/external/registry.js';

const running: RunningDaemon[] = [];
const output = async (...args: string[]): Promise<{ code: number; text: string }> => {
  let text = '';
  const code = await runMcp(args, (t) => void (text += t));
  return { code, text };
};
const daemon = async (): Promise<RunningDaemon> => {
  const d = await startDaemon(parseConfig(['--no-agent', '--tunnel', 'none', '--name', 'kay']), { version: '1.0.0', keepAlive: true });
  running.push(d);
  return d;
};

afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
  clearDaemonInfo();
  rmSync(externalConfigPath(), { force: true });
  rmSync(grantFilePath(), { force: true });
});

describe('beluga mcp, with Beluga not running', () => {
  it('remembers on and off for the next start', async () => {
    await output('on');
    expect(readExternalConfig().enabled).toBe(true);
    expect((await output('status')).text).toMatch(/not running.*on/);
    await output('off');
    expect(readExternalConfig().enabled).toBe(false);
  });

  it('answers --help with its own usage, and every wrong use says what to type (B2-87)', async () => {
    expect(parseCommand(['mcp', '--help'])).toMatchObject({ name: 'mcp', positionals: ['--help'] });
    expect(parseCommand(['chat', '--help'])).toMatchObject({ name: 'chat', positionals: ['--help'] });
    expect(await output('--help')).toEqual({ code: 0, text: MCP_USAGE });
    expect(await output('pair', '--help')).toEqual({ code: 0, text: MCP_USAGE });
    // Every sub-command the switch takes is in the usage, and the usage names no other.
    for (const command of ['on', 'off', 'status', 'url', 'pair', 'token', 'stdio', 'agents', 'revoke', 'resume', 'stop', 'pause', 'unpause', 'activity']) expect(MCP_USAGE).toMatch(new RegExp(`^  ${command}\\b`, 'm'));
    expect('ownHelp' in COMMANDS.mcp).toBe(true);
    const wrong = async (args: string[], says: RegExp): Promise<void> => void (await expect(runMcp(args, () => undefined)).rejects.toThrow(says));
    await wrong(['on', '--bogus'], /`beluga mcp on` has no --bogus\. See beluga mcp --help/);
    await wrong(['status', 'extra'], /takes no extra\. See beluga mcp --help/);
    await wrong(['pair', '--level'], /--level needs a value after it/);
    await wrong(['pair', '--level', 'blocked'], /--level takes ask, trusted or full: for example --level trusted/);
    await wrong(['token'], /beluga mcp token --name <agent>/);
    await wrong(['revoke'], /beluga mcp revoke <id>\. beluga mcp agents lists the ids/);
    await wrong(['stop', 'a', '--all'], /an agent id or --all, not both/);
    await wrong(['activity', '--kind', 'some'], /--kind takes allowed, asked or refused/);
    await wrong(['activity', '--limit', '0'], /--limit takes a number from 1 to 500/);
    await wrong(['agents'], /not running\. Open the app, or start it with `beluga up`/);
    expect(await output('nope')).toMatchObject({ code: 1, text: expect.stringMatching(/^There's no `beluga mcp nope`\.\nUsage: beluga mcp/) });
  });

  it('prints the URL and says how to use a wrong command', async () => {
    expect((await output('url')).text).toBe('http://127.0.0.1:7778/mcp\n');
    const wrong = await output('nope');
    expect(wrong.code).toBe(1);
  });
});

describe('beluga mcp, with Beluga running', () => {
  it('makes a pairing code in the daemon, lists an agent, and a revoke ends it with no restart', async () => {
    process.env.BELUGA_EXTERNAL_PORT = '0';
    try {
      const d = await daemon();
      const url = /(http:\S+)/.exec((await output('on')).text)![1]!;
      // The port Beluga listens on, not the 0 this terminal holds.
      expect((await output('url')).text).toBe(`${url}\n`);
      expect((await output('pair', '--level', 'trusted')).text).toMatch(/^Pairing code: [A-Z2-7-]{20,}\n/);
      await expect(runMcp(['pair', '--level', 'blocked'], () => undefined)).rejects.toThrow(/--level/);
      await expect(runMcp(['pair', '--remote', '--level', 'full'], () => undefined)).rejects.toThrow(/--allow-remote-full/);
      const remoteFull = await output('pair', '--remote', '--level', 'full', '--allow-remote-full');
      expect(remoteFull.text).toMatch(/^Pairing code: /);
      expect(remoteFull.text).toContain(`WARNING: ${REMOTE_FULL_WARNING}`);
      expect((await output('pair', '--remote', '--level', 'trusted')).text).not.toContain('WARNING');

      const { grant, token } = needExternal(d.core.session).grants.create({ name: 'GrokBot', clientId: 'c', redirectHost: '127.0.0.1', route: 'local', level: 'trusted', projects: [], expiresAt: Date.now() + 60_000 });
      const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
      expect((await fetch(url, { method: 'POST', headers, body })).status).toBe(200);
      expect((await output('agents')).text).toContain(`${grant.id}  GrokBot  trusted  local`);

      expect((await output('revoke', grant.id)).code).toBe(0);
      const after = await fetch(url, { method: 'POST', headers, body });
      expect(after.status).toBe(401);
      expect(after.headers.get('www-authenticate')).toContain('resource_metadata=');
      expect(await output('revoke', grant.id)).toEqual({ code: 1, text: `No agent ${grant.id}. beluga mcp agents lists the ids.\n` });
      expect((await output('agents')).text).toBe('No external agents.\n');
      await expect(runMcp(['pair', '--project', 'nope'], () => undefined)).rejects.toThrow(/No project called nope\. .*(try again in a minute|beluga project add|Your projects).*`chats` means your chats with no project/);
    } finally {
      delete process.env.BELUGA_EXTERNAL_PORT;
    }
  });

  it('stops, pauses and shows activity from the command line (B2-87)', async () => {
    process.env.BELUGA_EXTERNAL_PORT = '0';
    try {
      const d = await daemon();
      await output('on');
      const { grant } = needExternal(d.core.session).grants.create({ name: 'GrokBot', clientId: 'c', redirectHost: '127.0.0.1', route: 'local', level: 'trusted', projects: [], expiresAt: Date.now() + 60_000 });
      expect(await output('stop', grant.id)).toEqual({ code: 0, text: `${grant.id} had nothing going.\n` });
      expect(await output('stop', 'nope')).toEqual({ code: 1, text: 'No agent nope. beluga mcp agents lists the ids.\n' });
      expect((await output('stop', '--all')).text).toBe('No agent had anything going.\n');
      expect((await output('pause')).text).toContain('beluga mcp unpause lets them in');
      expect(readExternalConfig().paused).toBe(true);
      expect((await output('status')).text).toMatch(/^External agents: on, at .*\nPaused: every agent is refused/);
      expect((await output('unpause')).text).toBe('Agents may connect again.\n');
      expect(readExternalConfig().paused).toBe(false);
      // Your pause and unpause are in it, as a person's decisions.
      expect((await output('activity')).text).toMatch(/unpaused.*by person[\s\S]*paused.*by person/);
      expect(await output('activity', '--agent', grant.id)).toEqual({ code: 0, text: 'No activity.\n' });
    } finally {
      delete process.env.BELUGA_EXTERNAL_PORT;
    }
  });

  it('turns the daemon\'s listener on and off through it, and a daemon that stops closes it', async () => {
    process.env.BELUGA_EXTERNAL_PORT = '0';
    try {
      const d = await daemon();
      expect((await output('status')).text).toBe('External agents: off\n');
      const on = await output('on');
      expect(on.text).toMatch(/^External agents: on, at http:\/\/127\.0\.0\.1:\d+\/mcp\n$/);
      const url = /(http:\S+)/.exec(on.text)![1]!;
      expect((await fetch(url, { method: 'POST' })).status).toBe(401);
      await d.stop();
      await expect(fetch(url, { method: 'POST' })).rejects.toThrow();
      expect(readExternalConfig().enabled).toBe(true);
    } finally {
      delete process.env.BELUGA_EXTERNAL_PORT;
    }
  });
});

const PHONE_STOPS: readonly string[] = ['external.agents', 'external.revoke', 'external.stopAgent', 'external.stopAll', 'external.activity'];

describe('who may manage external agents', () => {
  it('is the Mac app and the command line: never a browser; the phone only stops and looks', () => {
    const managing = METHODS.filter((m) => m.startsWith('external.'));
    expect(managing.length).toBeGreaterThan(4);
    for (const method of managing) {
      expect(mayCall('web', method), method).toBe(false);
      expect(mayCall('mac', method), method).toBe(true);
      expect(mayCall('cli', method), method).toBe(true);
      // From the phone a person may see agents and stop them (BLG-122), never connect one or change how it listens.
      expect(phoneMay(method), method).toBe(PHONE_STOPS.includes(method));
    }
    expect(mayCall('web', 'session.submit')).toBe(true);
  });

  it('refuses a socket from a browser page at the door', async () => {
    const d = await daemon();
    const refused = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${d.port}`, { origin: 'https://evil.example' });
      ws.once('open', () => resolve(false));
      ws.once('error', () => resolve(true));
    });
    expect(refused).toBe(true);
  });
});
