import { ATTACHMENT_SCHEME } from '@beluga/core/attachment-share.js';
import { imageLinksIn } from '@beluga/shared/attachment-links.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';

/**
 * Pictures you pasted, taken along to the computer the words go to. The box saved them on the
 * computer whose page you typed on (`from`), and a message names each by its file there
 * ("klaud-attachment:<you>/<file>"). Your devices share one id, so the computer the words go to
 * (`to`) takes that link as its own and looks only on its own disk: its agent never saw the
 * picture. Each one is copied there first (attachments.add), and its link names the copy.
 */

/** The formats attachments.add takes. */
const ADDS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

const extOf = (file: string): string => /\.(\w+)$/.exec(file)?.[1]?.toLowerCase() ?? '';

/**
 * `text` with the images it links on `from` copied to `to`, and their links pointed at the copies.
 * The same text when it links none of `from`'s (or `from` is `to`). A picture that can't be copied
 * throws, so the words aren't sent with a link to a picture that isn't there.
 */
export async function carryImages(from: SocketClient, to: SocketClient, text: string): Promise<string> {
  if (from === to || !text.includes(ATTACHMENT_SCHEME)) return text;
  const fromId = from.store.getState().selfId;
  const toId = to.store.getState().selfId || fromId;
  const links = imageLinksIn(text).filter((l) => l.owner === fromId && ADDS.has(extOf(l.file)));
  if (!links.length) return text;
  const copies = new Map<string, string>();
  for (const link of links) {
    if (copies.has(link.href)) continue;
    const read = (await from.call('attachments.read', fromId, link.file)) as { data: string };
    const added = (await to.call('attachments.add', extOf(link.file) as never, read.data)) as { file?: string };
    if (!added.file) throw new Error(`Couldn’t copy ${link.label} there`);
    copies.set(link.href, `${ATTACHMENT_SCHEME}${toId}/${added.file}`);
  }
  let out = '';
  let at = 0;
  for (const link of imageLinksIn(text)) {
    const copy = copies.get(link.href);
    if (!copy) continue;
    // Only the link's target changes: "[📎 image 1 (png, 43K)](…)" keeps its words.
    const whole = text.slice(link.start, link.end);
    out += text.slice(at, link.start) + whole.replace(link.href, copy);
    at = link.end;
  }
  return out + text.slice(at);
}
