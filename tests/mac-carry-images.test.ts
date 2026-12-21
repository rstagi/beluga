import { describe, expect, it } from 'vitest';
import type { SocketClient } from '../src/ipc/socket-client.js';
import { carryImages } from '../packages/mac/src/machines/carry-images.js';

const ME = 'me123';

/** A computer's client: your id, and the calls it was asked. */
function computer(files: Record<string, string> = {}) {
  const calls: unknown[][] = [];
  let n = 0;
  const client = {
    store: { getState: () => ({ selfId: ME }) },
    call: async (method: string, ...args: unknown[]) => {
      calls.push([method, ...args]);
      if (method === 'attachments.read') {
        const data = files[args[1] as string];
        if (!data) throw new Error('That image is gone from this computer');
        return { mime: 'image/png', size: 3, data };
      }
      if (method === 'attachments.add') return { n: ++n, chip: `[image ${n}]`, file: `copy-${n}.${args[0] as string}` };
      throw new Error(`unexpected ${method}`);
    },
  } as unknown as SocketClient;
  return { client, calls };
}

const link = (file: string, n = 1, owner = ME): string => `[📎 image ${n} (png, 43K)](klaud-attachment:${owner}/${file})`;

/** Pictures pasted on this Mac go with the words to the computer the work starts on. */
describe('carryImages', () => {
  it('copies each of your pictures there and points its link at the copy', async () => {
    const mac = computer({ 'shot.png': 'AAA', 'b.jpg': 'BBB' });
    const pc = computer();
    const text = `${link('shot.png')} look at this ${link('b.jpg', 2)} and ${link('shot.png')}`;
    const out = await carryImages(mac.client, pc.client, text);
    expect(out).toBe(`${link('copy-1.png')} look at this ${link('copy-2.jpg', 2)} and ${link('copy-1.png')}`);
    expect(pc.calls).toEqual([
      ['attachments.add', 'png', 'AAA'],
      ['attachments.add', 'jpg', 'BBB'],
    ]);
  });

  it('leaves words without your pictures (or sent to the same computer) as they are', async () => {
    const mac = computer();
    const pc = computer();
    expect(await carryImages(mac.client, pc.client, 'no pictures')).toBe('no pictures');
    const friends = link('x.png', 1, 'friend');
    expect(await carryImages(mac.client, pc.client, friends)).toBe(friends);
    expect(await carryImages(mac.client, mac.client, link('shot.png'))).toBe(link('shot.png'));
    expect(pc.calls).toEqual([]);
  });

  it('fails when a picture is gone, instead of sending a link to nothing', async () => {
    await expect(carryImages(computer().client, computer().client, link('gone.png'))).rejects.toThrow(/gone/);
  });
});
