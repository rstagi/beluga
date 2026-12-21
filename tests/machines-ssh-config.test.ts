import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type SshHost, hasInclude, hostFor, renderConfig, renderKnownHosts, sshPaths, withInclude, writeSshFiles } from '../src/machines/ssh-config.js';

const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq0dKlXHn3sWq3nZ8m9C0V5S2iVYb8x2C3Q0bKXbW2X';
const box: SshHost = { id: '0123456789abcdef', host: 'build-box.beluga', name: 'Build Box', user: 'kayra', hostKeys: [`${KEY} root@build-box`] };

const MINE = ['# my own', 'Host github.com', '  IdentityFile ~/.ssh/gh', '', 'Host *', '  AddKeysToAgent yes', ''].join('\n');

describe('ssh config writer (BLG-1531)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('names hosts after the computer, never two the same', () => {
    expect(hostFor('a', 'Build Box', [])).toBe('build-box.beluga');
    expect(hostFor('b', 'Build Box', [box])).toBe('build-box-2.beluga');
    expect(hostFor(box.id, 'Renamed', [box])).toBe('build-box.beluga');
    expect(hostFor('c', '🙂', [])).toBe('computer.beluga');
  });

  it('macOS: keeps every line of your config, adds Include at the top once, and a second run changes nothing', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'ssh-cfg-'));
    dirs.push(home);
    const paths = sshPaths(home, path.posix);
    const proxy = { argv: ['/Applications/Beluga.app/Contents/Resources/node', '/Applications/Beluga.app/Contents/Resources/engine/cli.js'], platform: 'darwin' as const };
    // Your config first, as it was.
    writeSshFiles([], { paths, proxy });
    writeFileSync(paths.userConfig, MINE);

    const first = writeSshFiles([box], { paths, proxy, include: true });
    expect(first).toContain(paths.userConfig);
    const user = readFileSync(paths.userConfig, 'utf8');
    expect(user.split('\n')[1]).toBe(`Include "${paths.config}"`);
    expect(user.endsWith(MINE)).toBe(true);

    const config = readFileSync(paths.config, 'utf8');
    expect(config).toContain('Host build-box.beluga');
    expect(config).toContain('  User kayra');
    expect(config).toContain('  ProxyCommand /Applications/Beluga.app/Contents/Resources/node /Applications/Beluga.app/Contents/Resources/engine/cli.js ssh-proxy build-box.beluga');
    expect(config).toContain(`  UserKnownHostsFile "${paths.knownHosts}"`);
    expect(readFileSync(paths.knownHosts, 'utf8')).toBe(`build-box.beluga ${KEY}\n`);
    // Windows has no POSIX file modes: 0600 is checked where it applies.
    if (process.platform !== 'win32') expect(statSync(paths.config).mode & 0o777).toBe(0o600);

    const mtimes = [paths.userConfig, paths.config, paths.knownHosts, paths.hostsFile].map((f) => statSync(f).mtimeMs);
    expect(writeSshFiles([box], { paths, proxy, include: true })).toEqual([]);
    expect([paths.userConfig, paths.config, paths.knownHosts, paths.hostsFile].map((f) => statSync(f).mtimeMs)).toEqual(mtimes);
    expect(readFileSync(paths.userConfig, 'utf8')).toBe(user);

    // Forgotten: its block and keys go; your config stays.
    expect(writeSshFiles([], { paths, proxy, include: true })).not.toContain(paths.userConfig);
    expect(readFileSync(paths.config, 'utf8')).not.toContain('build-box');
    expect(readFileSync(paths.knownHosts, 'utf8')).toBe('');
  });

  it('never touches your config without a yes', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'ssh-cfg-'));
    dirs.push(home);
    const paths = sshPaths(home, path.posix);
    writeSshFiles([], { paths, proxy: { argv: ['/x/beluga'], platform: 'darwin' } });
    writeFileSync(paths.userConfig, MINE);
    writeSshFiles([box], { paths, proxy: { argv: ['/x/beluga'], platform: 'darwin' } });
    expect(readFileSync(paths.userConfig, 'utf8')).toBe(MINE);
  });

  it('Windows paths: quoted beluga.cmd, forward-slash files, CRLF kept, idempotent', () => {
    const paths = sshPaths('C:\\Users\\Kay Ra', path.win32);
    expect(paths.config).toBe('C:\\Users\\Kay Ra\\.ssh\\beluga\\config');
    const proxy = { argv: ['C:\\Program Files\\Beluga\\bin\\beluga.cmd'], platform: 'win32' as const };
    const config = renderConfig([box], proxy, paths);
    expect(config).toContain('  ProxyCommand "C:\\Program Files\\Beluga\\bin\\beluga.cmd" ssh-proxy build-box.beluga');
    expect(config).toContain('  UserKnownHostsFile "C:/Users/Kay Ra/.ssh/beluga/known_hosts"');

    const mine = MINE.replace(/\n/g, '\r\n');
    const once = withInclude(mine, paths, 'win32');
    expect(once.split('\r\n')[1]).toBe('Include "C:/Users/Kay Ra/.ssh/beluga/config"');
    expect(once.endsWith(mine)).toBe(true);
    expect(once.replace(/\r\n/g, '').includes('\n')).toBe(false);
    expect(withInclude(once, paths, 'win32')).toBe(once);
    expect(hasInclude(once)).toBe(true);
    expect(withInclude('', paths, 'win32')).toMatch(/\r\n$/);
  });

  it('keeps one line per host key and drops what is not one', () => {
    expect(renderKnownHosts([{ ...box, hostKeys: ['ssh-ed25519 AAAA\nevil.beluga ssh-rsa BBBB', 'nonsense'] }])).toBe('build-box.beluga ssh-ed25519 AAAA\n');
  });
});
