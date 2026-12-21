import { currentAsker } from '../../core/client-context.js';
import { computerName } from '../../core/computer-name.js';
import { machinesOf } from '../registry.js';
import type { Desktop } from './desktop.js';
import type { DesktopBridge } from '../desktop-bridge.js';
import { DemoDesktops } from './demo.js';
import type { DesktopPerson, DesktopStatus } from './model.js';

/**
 * machines.desktop.* (BLG-1534): for another computer of yours, the call goes to it over your
 * device link; for this one (its own id, or one it doesn't know as another), it runs here.
 * Only Linux computers start a desktop here.
 */

type Method = 'machines.desktop.start' | 'machines.desktop.stop' | 'machines.desktop.status' | 'machines.desktop.control';

export interface DesktopCallDeps {
  readonly desktop: () => Desktop;
  /** This screen's bridge to a computer's VNC port (BLG-1535), per session. */
  readonly bridge?: (session: object) => DesktopBridge;
  readonly platform?: NodeJS.Platform;
  /** The demo's computers (machines/demo.ts): their desktops are the demo's own. */
  readonly demo?: { readonly is: (id: string) => boolean; readonly desktops: () => DemoDesktops };
}

/** A demo computer's desktop, as the demo shows it. */
async function inDemo(deps: DesktopCallDeps, id: string, act: (d: Desktop, you: DesktopPerson) => DesktopStatus | Promise<DesktopStatus>): Promise<DesktopStatus | undefined> {
  if (!deps.demo?.is(id)) return undefined;
  const desktops = deps.demo.desktops();
  return desktops.viewed(id, await act(desktops.of(id), DemoDesktops.you));
}

/** Who is asking: the device or member over the link, or this computer's own screen. */
function asker(selfId: string): DesktopPerson {
  const by = currentAsker();
  return by ? { kind: by.kind, id: by.id, name: by.name } : { kind: 'device', id: selfId, name: computerName() };
}

/** Another computer of yours to send the call to, or undefined: it's this one. */
function elsewhere(session: object, id: string): { call: (method: Method, args: readonly unknown[]) => Promise<unknown> } | undefined {
  const machines = machinesOf(session);
  if (!machines || id === machines.here().id || !machines.book.get(id)) return undefined;
  return { call: (method, args) => machines.door.call(id, method, args) };
}

/** A computer's status, with a viewer URL on this screen when its desktop is on. */
async function viewed(deps: DesktopCallDeps, session: object, id: string, status: DesktopStatus): Promise<DesktopStatus> {
  if (status.state !== 'on' || !status.port || !deps.bridge) return status;
  return { ...status, url: await deps.bridge(session).url(id, status.port) };
}

function selfIdOf(session: object): string {
  return machinesOf(session)?.here().id ?? 'here';
}

function local(deps: DesktopCallDeps): Desktop {
  if ((deps.platform ?? process.platform) !== 'linux') throw new Error('Start Desktop works on a Linux computer: this one has its own screen');
  return deps.desktop();
}

export function desktopHandlers(deps: DesktopCallDeps) {
  return {
    'machines.desktop.start': async (s: object, id: string): Promise<DesktopStatus> => {
      const demo = await inDemo(deps, id, (d, you) => d.start(you));
      if (demo) return demo;
      const there = elsewhere(s, id);
      if (there) return viewed(deps, s, id, (await there.call('machines.desktop.start', [id])) as DesktopStatus);
      return local(deps).start(asker(selfIdOf(s)));
    },
    'machines.desktop.stop': async (s: object, id: string): Promise<DesktopStatus> => {
      const demo = await inDemo(deps, id, (d) => d.stop());
      if (demo) return demo;
      const there = elsewhere(s, id);
      if (there) return (await there.call('machines.desktop.stop', [id])) as DesktopStatus;
      return local(deps).stop();
    },
    'machines.desktop.status': async (s: object, id: string): Promise<DesktopStatus> => {
      const demo = await inDemo(deps, id, (d, you) => d.status(you));
      if (demo) return demo;
      const there = elsewhere(s, id);
      if (there) return viewed(deps, s, id, (await there.call('machines.desktop.status', [id])) as DesktopStatus);
      if ((deps.platform ?? process.platform) !== 'linux') return { state: 'off', error: 'Start Desktop works on a Linux computer' };
      const desktop = deps.desktop();
      desktop.touch();
      return desktop.status(asker(selfIdOf(s)));
    },
    'machines.desktop.control': async (s: object, id: string, take: boolean): Promise<DesktopStatus> => {
      const demo = await inDemo(deps, id, (d, you) => d.control(you, take));
      if (demo) return demo;
      const there = elsewhere(s, id);
      if (there) return viewed(deps, s, id, (await there.call('machines.desktop.control', [id, take])) as DesktopStatus);
      return local(deps).control(asker(selfIdOf(s)), take);
    },
  } as const;
}
