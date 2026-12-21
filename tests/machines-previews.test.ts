import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import { FileCopies, type Call } from '../src/machines/copies.js';
import { PREVIEW_PX, type Preview, previewHere } from '../src/machines/previews.js';
import { readPieceHere, type DownPiece } from '../src/machines/uploads.js';
import { decodeImage } from '../src/image/decode.js';

/**
 * A picture a chat on another computer shows (BLG-1424): the chat draws it from a small preview that
 * computer makes, so the whole file does not move; the whole file moves only when it's opened. The
 * preview is kept here: an unchanged picture is never sent again, and it shows offline.
 */

const made: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-previews-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A screenshot-sized PNG with enough detail to weigh what a real one does (a few hundred KB). */
function screenshot(file: string, seed = 1): void {
  const png = new PNG({ width: 2400, height: 1500 });
  let x = seed;
  for (let i = 0; i < png.data.length; i += 4) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    const v = (i / 4) % 2400 < 1200 ? 240 : x & 0xff;
    png.data[i] = v;
    png.data[i + 1] = (v + seed) & 0xff;
    png.data[i + 2] = 200;
    png.data[i + 3] = 255;
  }
  writeFileSync(file, PNG.sync.write(png));
}

/** The computer there: answers previews and pieces from its own disk, counting the bytes it sends. */
function computer(): { call: Call; sent: () => number; offline: (v: boolean) => void } {
  let bytes = 0;
  let down = false;
  const call: Call = async (method, args) => {
    if (down) throw new Error('Studio PC isn’t connected right now');
    if (method === 'machines.download.thumb') {
      const got: Preview = await previewHere(args[0] as string, args[1] as number, args[2] as never);
      if (!got.same) bytes += Buffer.from(got.b64, 'base64').length;
      return got;
    }
    expect(method).toBe('machines.download.piece');
    const piece: DownPiece = await readPieceHere(args[0] as string, args[1] as number);
    bytes += Buffer.from(piece.b64, 'base64').length;
    return piece;
  };
  return { call, sent: () => bytes, offline: (v) => void (down = v) };
}

describe('pictures from another computer (BLG-1424)', () => {
  it('shows a small preview first, and moves the whole file only when it is opened', async () => {
    const there = temp();
    const shot = path.join(there, 'wt', '.beluga', 'scratch', '01-login.png');
    mkdirSync(path.dirname(shot), { recursive: true });
    screenshot(shot);
    const full = statSync(shot).size;
    const pc = computer();
    let clock = 1_000_000;
    const copies = new FileCopies({ dir: temp(), now: () => clock });

    // In the chat: a preview, a small part of the file, no bigger than the chat draws it.
    const preview = await copies.preview('pc', 'Studio PC', shot, PREVIEW_PX, pc.call);
    const small = pc.sent();
    expect(small).toBeLessThan(full / 4);
    expect(small).toBeLessThan(120 * 1024);
    const drawn = decodeImage(readFileSync(preview.path), preview.path);
    expect(Math.max(drawn.width, drawn.height)).toBeLessThanOrEqual(PREVIEW_PX);

    // Scrolled back later: the computer is asked, but an unchanged picture comes with no bytes.
    clock += 60_000;
    const again = await copies.preview('pc', 'Studio PC', shot, PREVIEW_PX, pc.call);
    expect(again.path).toBe(preview.path);
    expect(pc.sent()).toBe(small);

    // Offline: the kept preview still shows.
    clock += 60_000;
    pc.offline(true);
    expect(await copies.preview('pc', 'Studio PC', shot, PREVIEW_PX, pc.call)).toEqual({ path: preview.path, offline: true });
    pc.offline(false);

    // Opened big (or Copy Path, Open, Show in Finder): now the whole file moves, a piece at a time.
    const copy = await copies.fetch('pc', 'Studio PC', shot, pc.call);
    expect(pc.sent()).toBe(small + full);
    expect(readFileSync(copy.path).equals(readFileSync(shot))).toBe(true);

    // Changed there: a new preview comes.
    screenshot(shot, 7);
    utimesSync(shot, new Date(), new Date(Date.now() + 5_000));
    clock += 60_000;
    const before = pc.sent();
    await copies.preview('pc', 'Studio PC', shot, PREVIEW_PX, pc.call);
    expect(pc.sent()).toBeGreaterThan(before);
  });

  it('never makes a preview of a secret or of a file that is not a picture', async () => {
    const there = temp();
    const notes = path.join(there, 'notes.txt');
    writeFileSync(notes, 'hello');
    await expect(previewHere(notes, PREVIEW_PX)).rejects.toThrow(/picture/);
    await expect(previewHere(path.join(there, '.env'), PREVIEW_PX)).rejects.toThrow(/private|picture/);
  });
});
