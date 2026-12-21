import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readLocalImage } from '../src/core/local-image.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'local-image-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('a picture a chat names by its path, in one trip (BLG-1515)', () => {
  it('reads it, then answers only "same" while it has not changed', async () => {
    const file = path.join(dir, 'shot.png');
    writeFileSync(file, 'png');
    const first = await readLocalImage(file);
    expect(first.same).toBeFalsy();
    expect(first).toMatchObject({ mediaType: 'image/png', data: Buffer.from('png').toString('base64'), size: 3 });
    expect(await readLocalImage(file, { size: first.size, mtime: first.mtime })).toEqual({ same: true, size: first.size, mtime: first.mtime });
    writeFileSync(file, 'png2');
    expect((await readLocalImage(file, { size: first.size, mtime: first.mtime })).same).toBeFalsy();
  });

  it('refuses what is not a picture, a relative path, and a missing file', async () => {
    const notes = path.join(dir, 'notes.txt');
    writeFileSync(notes, 'hi');
    await expect(readLocalImage(notes)).rejects.toThrow('Not an image');
    await expect(readLocalImage('shot.png')).rejects.toThrow('whole path');
    await expect(readLocalImage(path.join(dir, 'gone.png'))).rejects.toThrow(/ENOENT/);
  });
});
