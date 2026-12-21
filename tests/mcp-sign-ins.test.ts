import { mkdtempSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type RunProgram, type StoreDoc, keychainService, shareMcpSignIns, withMainMcp } from '../src/agent/runtime/claude/mcp-sign-ins.js';

const LOGIN = { accessToken: 'login-a', refreshToken: 'login-r', expiresAt: 5 };
const server = (token: string, expiresAt: number) => ({ serverName: 'linear', serverUrl: 'https://mcp.example/sse', accessToken: token, refreshToken: `${token}-r`, expiresAt });

describe('withMainMcp', () => {
  it('adds the servers the added subscription has no sign-in for, and leaves its own login as it is', () => {
    const main: StoreDoc = { claudeAiOauth: { accessToken: 'main-login' }, mcpOAuth: { 'linear|1': server('main', 10) }, mcpOAuthClientConfig: { 'linear|1': { clientSecret: 'c' } } };
    const sub: StoreDoc = { claudeAiOauth: LOGIN };
    expect(withMainMcp(sub, main)).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'linear|1': server('main', 10) }, mcpOAuthClientConfig: { 'linear|1': { clientSecret: 'c' } } });
  });

  it('replaces an older sign-in, keeps one the added subscription refreshed itself', () => {
    const main: StoreDoc = { mcpOAuth: { 'a|1': server('main-a', 20), 'b|2': server('main-b', 20) } };
    const sub: StoreDoc = { claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('sub-a', 10), 'b|2': server('sub-b', 30) } };
    expect(withMainMcp(sub, main)).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('main-a', 20), 'b|2': server('sub-b', 30) } });
  });

  it('fills a stub with no tokens, never copies one, and keeps a client registration it has', () => {
    const main: StoreDoc = { mcpOAuth: { 'a|1': server('main-a', 1), 'b|2': { serverName: 'b', discoveryState: {} } }, mcpOAuthClientConfig: { 'a|1': { clientSecret: 'main' } } };
    const sub: StoreDoc = { mcpOAuth: { 'a|1': { serverName: 'a', discoveryState: {} } }, mcpOAuthClientConfig: { 'a|1': { clientSecret: 'sub' } } };
    expect(withMainMcp(sub, main)).toEqual({ mcpOAuth: { 'a|1': server('main-a', 1) }, mcpOAuthClientConfig: { 'a|1': { clientSecret: 'sub' } } });
  });

  it('is the same object when nothing changes', () => {
    const sub: StoreDoc = { claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('sub', 9) } };
    expect(withMainMcp(sub, { mcpOAuth: { 'a|1': server('main', 9) } })).toBe(sub);
    expect(withMainMcp(sub, { claudeAiOauth: { accessToken: 'x' } })).toBe(sub);
  });
});

describe('keychainService', () => {
  it('names the item as Claude Code does: none for ~/.claude, a hash of the folder for another', () => {
    expect(keychainService()).toBe('Claude Code-credentials');
    const dir = '/Users/me/.beluga/subscriptions/claude/sub-aaaaaaaa';
    expect(keychainService(dir)).toBe(`Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`);
  });
});

/** A Keychain in memory, through the `security` commands Claude Code runs. */
function keychain(items: Record<string, StoreDoc>) {
  const calls: string[][] = [];
  const run: RunProgram = async (_file, args, input) => {
    const argv = input ? input.trim().match(/"[^"]*"|\S+/g)!.map((w) => w.replace(/^"|"$/g, '')) : [...args];
    calls.push(argv);
    const at = (flag: string): string => argv[argv.indexOf(flag) + 1]!;
    if (argv[0] === 'find-generic-password') {
      const doc = items[at('-s')];
      return doc ? { code: 0, stdout: `${JSON.stringify(doc)}\n` } : { code: 44, stdout: '' };
    }
    if (argv[0] === 'add-generic-password') {
      items[at('-s')] = JSON.parse(Buffer.from(at('-X'), 'hex').toString('utf8')) as StoreDoc;
      return { code: 0, stdout: '' };
    }
    return { code: 1, stdout: '' };
  };
  return { items, calls, run };
}

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-mcp-sign-ins-'));
const env = { USER: 'me' } as NodeJS.ProcessEnv;

describe('shareMcpSignIns on a Mac', () => {
  it('copies Main’s MCP sign-ins into the added subscription’s item, and never writes Main’s', async () => {
    const dir = tmp();
    const main = { claudeAiOauth: { accessToken: 'main-login' }, mcpOAuth: { 'a|1': server('main', 10) } };
    const kc = keychain({ [keychainService()]: main, [keychainService(dir)]: { claudeAiOauth: LOGIN } });
    expect(await shareMcpSignIns(dir, { platform: 'darwin', run: kc.run, env, mainDir: tmp() })).toBe('copied');
    expect(kc.items[keychainService(dir)]).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('main', 10) } });
    expect(kc.items[keychainService()]).toBe(main);
    const writes = kc.calls.filter((c) => c[0] === 'add-generic-password');
    expect(writes.map((c) => c[c.indexOf('-s') + 1])).toEqual([keychainService(dir)]);
    expect(writes[0]![writes[0]!.indexOf('-a') + 1]).toBe('me');
    expect(existsSync(path.join(dir, '.storage-write.lock'))).toBe(false);
  });

  it('writes nothing when there is nothing new, or the added one isn’t signed in yet', async () => {
    const dir = tmp();
    const kc = keychain({ [keychainService()]: { mcpOAuth: { 'a|1': server('main', 10) } } });
    expect(await shareMcpSignIns(dir, { platform: 'darwin', run: kc.run, env, mainDir: tmp() })).toBe('skipped');
    kc.items[keychainService(dir)] = { claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('sub', 10) } };
    expect(await shareMcpSignIns(dir, { platform: 'darwin', run: kc.run, env, mainDir: tmp() })).toBe('same');
    expect(kc.calls.some((c) => c[0] === 'add-generic-password')).toBe(false);
  });

  it('reads Main from its file when the Keychain has no item, as Claude Code does', async () => {
    const dir = tmp();
    const mainDir = tmp();
    writeFileSync(path.join(mainDir, '.credentials.json'), JSON.stringify({ mcpOAuth: { 'a|1': server('file', 3) } }));
    const kc = keychain({ [keychainService(dir)]: { claudeAiOauth: LOGIN } });
    expect(await shareMcpSignIns(dir, { platform: 'darwin', run: kc.run, env, mainDir })).toBe('copied');
    expect(kc.items[keychainService(dir)]).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('file', 3) } });
  });

  it('waits for Claude Code’s lock, and takes one left behind', async () => {
    const dir = tmp();
    const kc = keychain({ [keychainService()]: { mcpOAuth: { 'a|1': server('main', 10) } }, [keychainService(dir)]: { claudeAiOauth: LOGIN } });
    const lock = path.join(dir, '.storage-write.lock');
    mkdirSync(lock);
    const waits: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms);
      if (waits.length === 2) await import('node:fs/promises').then((f) => f.rmdir(lock));
    };
    expect(await shareMcpSignIns(dir, { platform: 'darwin', run: kc.run, env, mainDir: tmp(), sleep })).toBe('copied');
    expect(waits).toHaveLength(2);

    mkdirSync(lock);
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    kc.items[keychainService()] = { mcpOAuth: { 'a|1': server('main', 20) } };
    expect(await shareMcpSignIns(dir, { platform: 'darwin', run: kc.run, env, mainDir: tmp(), sleep: async () => undefined })).toBe('copied');
    expect(existsSync(lock)).toBe(false);
  });

  it('gives up, writing nothing, while the lock stays held', async () => {
    const dir = tmp();
    const kc = keychain({ [keychainService()]: { mcpOAuth: { 'a|1': server('main', 10) } }, [keychainService(dir)]: { claudeAiOauth: LOGIN } });
    mkdirSync(path.join(dir, '.storage-write.lock'));
    expect(await shareMcpSignIns(dir, { platform: 'darwin', run: kc.run, env, mainDir: tmp(), sleep: async () => undefined })).toBe('skipped');
    expect(kc.items[keychainService(dir)]).toEqual({ claudeAiOauth: LOGIN });
  });
});

describe('shareMcpSignIns elsewhere', () => {
  it('on Linux, writes the added folder’s own file, readable by you alone', async () => {
    const dir = tmp();
    const mainDir = tmp();
    writeFileSync(path.join(mainDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'main-login' }, mcpOAuth: { 'a|1': server('main', 10) } }));
    writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: LOGIN }), { mode: 0o600 });
    expect(await shareMcpSignIns(dir, { platform: 'linux', mainDir })).toBe('copied');
    expect(JSON.parse(readFileSync(path.join(dir, '.credentials.json'), 'utf8'))).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('main', 10) } });
    // Windows has no file modes (a file reads as 0666 there): the mode is checked where it exists.
    if (process.platform !== 'win32') expect(statSync(path.join(dir, '.credentials.json')).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path.join(mainDir, '.credentials.json'), 'utf8')).claudeAiOauth).toEqual({ accessToken: 'main-login' });
  });

  it('does nothing on Windows', async () => {
    expect(await shareMcpSignIns(tmp(), { platform: 'win32', mainDir: tmp() })).toBe('skipped');
  });
});
