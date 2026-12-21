import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { HOLDER_FILE, type StaleDeps, olderVersion, runningIn, stopStaleDaemons } from '../src/core/stale-daemons.js';

/**
 * After an update, the Beluga of the version before stops when the new one starts (BLG-1503): two
 * Belugas in one home are one computer on the network twice, and messages wait for minutes.
 */

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const NEW = '0.6.2+mac.3.14.16';
const OLD = '0.6.2+mac.3.14.1';

/** Processes on a pretend computer: each stops on SIGTERM unless it hangs, and always on SIGKILL. */
function computer(procs: Record<number, { command: string; hangs?: boolean }>, version = NEW): StaleDeps & { readonly signals: string[]; readonly lines: string[] } {
  const live = new Set(Object.keys(procs).map(Number));
  const signals: string[] = [];
  const lines: string[] = [];
  return {
    pid: 1000,
    version,
    alive: (pid) => pid === 1000 || live.has(pid),
    command: (pid) => procs[pid]?.command,
    signal: (pid, sig) => {
      signals.push(`${sig} ${pid}`);
      if (sig === 'SIGKILL' || !procs[pid]?.hangs) live.delete(pid);
    },
    sleep: () => Promise.resolve(),
    log: (line) => lines.push(line),
    signals,
    lines,
  };
}

const SERVICE = '/Applications/Beluga.app/Contents/MacOS/node /Applications/Beluga.app/Contents/Resources/daemon/dist/cli.js up --foreground';
const APP = '/Applications/Beluga.app/Contents/MacOS/node /Applications/Beluga.app/Contents/Resources/daemon/dist/cli.js daemon --keep-alive';

describe('one Beluga per computer after an update (BLG-1503)', () => {
  it('finds the old one through network.lock even when daemon.json names another', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'stale-'));
    dirs.push(home);
    writeFileSync(path.join(home, 'daemon.json'), JSON.stringify({ pid: 7, version: NEW }));
    writeFileSync(path.join(home, 'network.lock'), '42\n');
    // A holder file of another process says nothing about this one.
    writeFileSync(path.join(home, HOLDER_FILE), JSON.stringify({ pid: 9, version: NEW }));
    expect(runningIn(home)).toEqual([
      { pid: 7, named: true, version: NEW },
      { pid: 42, named: false },
    ]);
  });

  it('stops the older one holding the network, killing it when it hangs; leaves the rest alone', async () => {
    const pc = computer({ 42: { command: SERVICE, hangs: true }, 43: { command: '/usr/bin/vim notes.txt' }, 44: { command: APP } });
    const stopped = await stopStaleDaemons(
      [
        { pid: 42, named: false },
        { pid: 43, named: false },
        { pid: 44, named: true, version: NEW },
        { pid: 1000, named: false },
      ],
      pc,
    );
    expect(stopped).toEqual([42]);
    expect(pc.signals).toEqual(['SIGTERM 42', 'SIGKILL 42']);
  });

  it('stops an older or left-behind one of the same version, never a newer one', async () => {
    const pc = computer({ 50: { command: APP }, 51: { command: SERVICE }, 52: { command: APP } });
    const stopped = await stopStaleDaemons(
      [
        { pid: 50, named: true, version: OLD },
        { pid: 51, named: false, version: NEW },
        { pid: 52, named: false, version: '0.6.2+mac.3.15.0' },
      ],
      pc,
    );
    expect(stopped).toEqual([50, 51]);
  });

  it('a development run never stops anything', async () => {
    const pc = computer({ 42: { command: SERVICE } }, '0.6.2');
    expect(await stopStaleDaemons([{ pid: 42, named: false }], pc)).toEqual([]);
    expect(pc.signals).toEqual([]);
  });

  it('compares the engine first, then the app', () => {
    expect(olderVersion(OLD, NEW)).toBe(true);
    expect(olderVersion(NEW, OLD)).toBe(false);
    expect(olderVersion('0.6.1+mac.9.9.9', '0.6.2+mac.1.0.0')).toBe(true);
    expect(olderVersion('0.6.2', NEW)).toBe(false);
  });
});
