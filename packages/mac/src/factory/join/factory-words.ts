import type { FactoryView, Role } from '@beluga/shared/factory.js';

/**
 * The words the app says about a factory (BLG-1527). Pure and browser-safe, so the root's tests read it.
 */

/** A factory invite link anywhere in a message (beluga://factory#<key>.<token>), as typed. */
const LINK_IN_TEXT = /beluga:\/\/factory#[0-9a-f]{64}\.[A-Za-z0-9_-]{16,128}/;

/** The first factory invite link in a message, or none. */
export const factoryInviteIn = (text: string): string | undefined => LINK_IN_TEXT.exec(text)?.[0];

/** The factory a link opens (its id), or none. */
export const factoryIdOfLink = (link: string): string | undefined => /^beluga:\/\/factory#([0-9a-f]{64})\./.exec(link)?.[1];

export const roleWord = (role: Role): string => (role === 'admin' ? 'Admin' : 'Member');

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** A factory's line: "Ubuntu 24.04 · 3 people · 4 in the queue", or that it's offline. */
export function factoryLine(view: Pick<FactoryView, 'kind' | 'members' | 'queue' | 'online'>): string {
  if (!view.online) return `${view.kind} · offline`;
  const waiting = view.queue.filter((q) => q.state === 'queued' || q.state === 'running').length;
  return [view.kind, count(view.members.length, 'person', 'people'), waiting ? `${waiting} in the queue` : 'nothing in the queue'].join(' · ');
}
