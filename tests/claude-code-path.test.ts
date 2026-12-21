import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyClaudeFromPath, findClaudeOnPath } from '../src/agent/claude-code-path.js';
import { claudeCodeDir, claudeCodeFromPath, claudeExecutable, useClaudeCodeFromPath } from '../src/agent/claude-code.js';

/**
 * Claude Code from PATH (#891): the claude you installed runs instead of Beluga's ~300 MB copy,
 * once it starts with Beluga's SDK; the managed copies go then. Else the managed one runs.
 */

afterEach(() => useClaudeCodeFromPath(undefined));

const home = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-ccpath-'));

describe('finding claude on PATH', () => {
  it('takes the first one, in PATH order', () => {
    const have = new Set(['/opt/b/claude', '/usr/local/bin/claude']);
    expect(findClaudeOnPath({ PATH: '/opt/a:/opt/b:/usr/local/bin' }, 'darwin', (f) => have.has(f))).toBe('/opt/b/claude');
    expect(findClaudeOnPath({ PATH: '/opt/a' }, 'linux', (f) => have.has(f))).toBeUndefined();
  });

  it('on Windows, only claude.exe: npm’s claude.cmd can’t be started directly', () => {
    const have = new Set(['C:\\npm\\claude.cmd', 'C:\\Users\\me\\.local\\bin\\claude.exe']);
    expect(findClaudeOnPath({ Path: 'C:\\npm;"C:\\Users\\me\\.local\\bin"' }, 'win32', (f) => have.has(f))).toBe('C:\\Users\\me\\.local\\bin\\claude.exe');
    expect(findClaudeOnPath({ Path: 'C:\\npm' }, 'win32', (f) => have.has(f))).toBeUndefined();
  });
});

describe('using it', () => {
  it('runs PATH’s once it checks out, and removes the managed copies', async () => {
    const h = home();
    const managed = path.join(claudeCodeDir(h), '0.3.301');
    mkdirSync(managed, { recursive: true });
    writeFileSync(path.join(claudeCodeDir(h), 'current.json'), '{}');
    const ready = vi.fn(async () => undefined);
    const outcome = await applyClaudeFromPath(true, { home: h, find: () => '/no/such/claude', works: async () => true, ready });
    expect(outcome).toEqual({ bin: '/no/such/claude' });
    expect(claudeCodeFromPath()).toBe('/no/such/claude');
    expect(claudeExecutable()).toEqual({ pathToClaudeCodeExecutable: '/no/such/claude' });
    expect(existsSync(managed)).toBe(false);
    expect(existsSync(path.join(claudeCodeDir(h), 'current.json'))).toBe(true);
    expect(ready).not.toHaveBeenCalled();
  });

  it('keeps the managed one, and says why, when PATH’s is missing or doesn’t start', async () => {
    const h = home();
    const ready = vi.fn(async () => undefined);
    const none = await applyClaudeFromPath(true, { home: h, find: () => undefined, works: async () => true, ready });
    expect(none).toMatchObject({ why: expect.stringContaining('No Claude Code on PATH') });
    const broken = await applyClaudeFromPath(true, { home: h, find: () => '/old/claude', works: async () => false, ready });
    expect(broken).toMatchObject({ why: expect.stringContaining('didn’t start') });
    expect(claudeCodeFromPath()).toBeUndefined();
    expect(ready).toHaveBeenCalledTimes(2);
  });

  it('turned off, goes back to the managed one', async () => {
    const h = home();
    const ready = vi.fn(async () => undefined);
    await applyClaudeFromPath(true, { home: h, find: () => '/no/such/claude', works: async () => true, ready });
    expect(await applyClaudeFromPath(false, { home: h, works: async () => true, ready })).toBeUndefined();
    expect(claudeCodeFromPath()).toBeUndefined();
    expect(ready).toHaveBeenCalledTimes(1);
  });
});
