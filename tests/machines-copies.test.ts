import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileCopies, copyPathOf, type Call } from '../src/machines/copies.js';
import { readPieceHere, UPLOAD_PIECE } from '../src/machines/uploads.js';

/**
 * A file of a chat on another computer, used here (BLG-1417): fetched when it's used into a local
 * copy that exists, under its worktree's scratch folder; used again while unchanged there (no bytes
 * cross), fetched again when it changed, the kept one when the computer is offline, and words, not
 * a dead path, when it's offline with nothing kept. Nothing else of the scratch folder comes.
 */

const made: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-copies-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The computer there: its door answers machines.download.piece from its own disk, counting the bytes sent. */
function computer(): { call: Call; sent: () => number; calls: () => number; offline: (v: boolean) => void } {
  let bytes = 0;
  let n = 0;
  let down = false;
  const call: Call = async (method, args) => {
    if (down) throw new Error('Studio PC isn’t connected right now');
    expect(method).toBe('machines.download.piece');
    n++;
    const piece = await readPieceHere(args[0] as string, args[1] as number);
    bytes += Buffer.from(piece.b64, 'base64').length;
    return piece;
  };
  return { call, sent: () => bytes, calls: () => n, offline: (v) => void (down = v) };
}

describe('local copies of another computer’s files', () => {
  it('fetches a file on use into its worktree’s scratch folder here, and only that file', async () => {
    const there = temp();
    const scratch = path.join(there, 'wt-login', '.beluga', 'scratch');
    mkdirSync(scratch, { recursive: true });
    const shot = path.join(scratch, '01-login.png');
    const big = Buffer.alloc(UPLOAD_PIECE * 2 + 17, 7);
    writeFileSync(shot, big);
    writeFileSync(path.join(scratch, 'other.log'), 'not asked for');
    const dir = temp();
    const pc = computer();
    const copies = new FileCopies({ dir });

    const copy = await copies.fetch('pc-1', 'Studio PC', shot, pc.call);

    expect(copy.path).toBe(copyPathOf(dir, 'pc-1', shot));
    expect(copy.path.split(path.sep).slice(-4)).toEqual(['wt-login', '.beluga', 'scratch', '01-login.png']);
    expect(existsSync(copy.path)).toBe(true);
    expect(readFileSync(copy.path).equals(big)).toBe(true);
    expect(existsSync(path.join(path.dirname(copy.path), 'other.log'))).toBe(false);
  });

  it('uses an unchanged copy without its bytes, and fetches a changed one again', async () => {
    const there = temp();
    const file = path.join(there, 'wt', '.beluga', 'scratch', 'notes.md');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'first');
    let now = 1_000_000;
    const pc = computer();
    const copies = new FileCopies({ dir: temp(), now: () => now });

    const one = await copies.fetch('pc-1', 'Studio PC', file, pc.call);
    const sent = pc.sent();
    now += 60_000;
    const two = await copies.fetch('pc-1', 'Studio PC', file, pc.call);
    expect(two.path).toBe(one.path);
    expect(pc.sent()).toBe(sent);

    writeFileSync(file, 'second, longer');
    utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    now += 60_000;
    await copies.fetch('pc-1', 'Studio PC', file, pc.call);
    expect(readFileSync(one.path, 'utf8')).toBe('second, longer');
  });

  it('offline: the kept copy, else a clear message and no path', async () => {
    const there = temp();
    const file = path.join(there, 'wt', '.beluga', 'scratch', 'report.md');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'kept');
    let now = 0;
    const pc = computer();
    const copies = new FileCopies({ dir: temp(), now: () => now });
    const kept = await copies.fetch('pc-1', 'Studio PC', file, pc.call);

    pc.offline(true);
    now += 60_000;
    const again = await copies.fetch('pc-1', 'Studio PC', file, pc.call);
    expect(again).toEqual({ path: kept.path, offline: true });
    expect(statSync(again.path).isFile()).toBe(true);

    await expect(copies.fetch('pc-1', 'Studio PC', path.join(there, 'wt', '.beluga', 'scratch', 'never.png'), pc.call)).rejects.toThrow(
      'Can’t get never.png: Studio PC can’t be reached right now, and no copy of it is kept on this computer',
    );
  });

  it('never fetches a secret, nor more than asked for on its own', async () => {
    const there = temp();
    const pc = computer();
    const copies = new FileCopies({ dir: temp() });
    await expect(copies.fetch('pc-1', 'Studio PC', path.join(there, 'app', '.env'), pc.call)).rejects.toThrow('holds secrets');
    const big = path.join(there, 'wt', '.beluga', 'scratch', 'run.mp4');
    mkdirSync(path.dirname(big), { recursive: true });
    writeFileSync(big, Buffer.alloc(4096));
    await expect(copies.fetch('pc-1', 'Studio PC', big, pc.call, { maxBytes: 1024 })).rejects.toThrow('too big');
    expect(pc.calls()).toBe(1);
  });

  it('keeps a Windows path by its parts, and refuses one that climbs out', () => {
    const dir = path.join(os.tmpdir(), 'copies');
    const win = copyPathOf(dir, 'pc', 'C:\\Users\\kay\\app\\.beluga\\scratch\\shot.png')!;
    expect(win.split(path.sep).slice(-4)).toEqual(['app', '.beluga', 'scratch', 'shot.png']);
    expect(copyPathOf(dir, 'pc', 'C:\\Users\\kay\\notes.txt')!.split(path.sep).slice(-5)).toEqual(['files', 'C_', 'Users', 'kay', 'notes.txt']);
    expect(copyPathOf(dir, 'pc', '/srv/../etc/passwd')).toBeUndefined();
    expect(copyPathOf(dir, 'pc', 'relative/file.txt')).toBeUndefined();
  });

  it('a computer forgotten takes its copies with it', async () => {
    const there = temp();
    const file = path.join(there, 'a.txt');
    writeFileSync(file, 'x');
    const copies = new FileCopies({ dir: temp() });
    const copy = await copies.fetch('pc-1', 'Studio PC', file, computer().call);
    await copies.clear('pc-1');
    expect(existsSync(copy.path)).toBe(false);
  });
});
