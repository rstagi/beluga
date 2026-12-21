import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setUpSsh, sshDepsOf } from '../../src/machines/ssh-access.js';
import { ROOT, paired, runCleanup, startTestnet, stopTestnet } from './real-pair.js';

/**
 * Real ssh through Beluga (BLG-1531): a headless Beluga paired with the real CLI, its sshd listening
 * on 127.0.0.1 only, and `ssh linux-box.beluga` and `scp` from here through `beluga ssh-proxy`.
 * linux-box.beluga resolves nowhere: the only way there is Beluga's link. It needs a running sshd
 * and writes the computer's ~/.ssh, so it runs in Docker only (scripts/linux-test.sh --ssh), with SSH_REAL_TEST=1.
 */

// Not BELUGA_*: tests/setup.ts drops those.
const real = process.env.SSH_REAL_TEST === '1';

beforeAll(async () => {
  if (real) await startTestnet();
}, 30_000);
afterAll(stopTestnet);
afterEach(runCleanup);

describe.skipIf(!real)('ssh through Beluga, for real', () => {
  it('ssh linux-box.beluga opens a shell there and scp copies a file, with sshd on 127.0.0.1 only', async () => {
    rmSync(path.join(os.homedir(), '.ssh'), { recursive: true, force: true });
    const { mac, added } = await paired('linux-box');

    // Settings › Your Computers › linux-box › ••• › Let ssh Use Beluga's Hosts (no screen of it open).
    const access = await setUpSsh({ ...sshDepsOf(mac.session as never), proxy: { argv: [process.execPath, '--import', 'tsx', path.join(ROOT, 'src/cli.ts')], platform: process.platform } }, added.id, true);
    expect(access).toMatchObject({ host: 'linux-box.beluga', user: os.userInfo().username, sshd: true, included: true, command: 'ssh linux-box.beluga' });
    expect(readFileSync(path.join(os.homedir(), '.ssh', 'beluga', 'known_hosts'), 'utf8')).toMatch(/^linux-box\.beluga ssh-ed25519 /m);
    // The host name resolves nowhere: only the ProxyCommand reaches it.
    expect(spawnSync('getent', ['hosts', 'linux-box.beluga']).status).not.toBe(0);

    const env = { ...process.env, BELUGA_HOME: mac.dir, FORCE_COLOR: '0' };
    // ssh reads the passwd home's config, not $HOME's (tests/setup.ts moved it): name this one, which now includes Beluga's.
    const config = path.join(os.homedir(), '.ssh', 'config');
    expect(readFileSync(config, 'utf8')).toMatch(/^Include ".*beluga\/config"$/m);
    // Not spawnSync: the app's daemon runs in this process and must answer the proxy meanwhile.
    const exec = (cmd: string, args: string[]): Promise<{ code: number | null; out: string; err: string }> =>
      new Promise((resolve) => {
        const p = spawn(cmd, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        p.stdout.on('data', (d: Buffer) => void (out += d.toString()));
        p.stderr.on('data', (d: Buffer) => void (err += d.toString()));
        p.once('exit', (code) => resolve({ code, out, err }));
      });
    const ssh = (args: string[]) => exec('ssh', ['-F', config, '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', ...args]);
    const shell = await ssh(['linux-box.beluga', 'echo through-beluga-$((40+2)); whoami']);
    expect(shell.err).not.toMatch(/Host key verification failed|Are you sure you want to continue/);
    expect({ code: shell.code, err: shell.err }).toEqual({ code: 0, err: '' });
    expect(shell.out).toContain('through-beluga-42');
    expect(shell.out).toContain(os.userInfo().username);

    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'scp-')), 'hello.txt');
    writeFileSync(file, 'copied through beluga\n');
    const there = `/tmp/scp-there-${process.pid}.txt`;
    const scp = await exec('scp', ['-F', config, '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', file, `linux-box.beluga:${there}`]);
    expect({ code: scp.code, err: scp.err }).toEqual({ code: 0, err: '' });
    expect((await ssh(['linux-box.beluga', `cat ${there}`])).out).toBe('copied through beluga\n');

    // Something that isn't one of your computers: said on stderr.
    const nope = await ssh(['-o', `ProxyCommand=${process.execPath} --import tsx ${path.join(ROOT, 'src/cli.ts')} ssh-proxy nowhere.beluga`, 'nowhere.beluga', 'true']);
    expect(nope.code).not.toBe(0);
    expect(nope.err).toMatch(/nowhere\.beluga isn’t one of your computers/);
  }, 240_000);
});
