import type { PlacesBridge } from '../agent/continue-on-tools.js';
import type { Session } from '../core/session.js';
import { installedVersion } from '../core/version.js';
import type { FactoryView, RunsWith } from '../shared/factory.js';
import { continueThere } from './continue-there.js';
import type { MoveCaller } from './move-plan.js';
import { ownDevicesPort } from './own-devices.js';
import { machinesOf } from './registry.js';
import type { RunThereResult } from '../factory/run-there.js';
import { runThereWords } from '../factory/run-there-here.js';

/**
 * continue_on for a chat's own agent (BLG-1536): "move this to build-box and keep working there".
 * The move starts now and waits for this turn to end, as the chip's does; its outcome is said in
 * the chat. To a factory it goes Open (or Private when asked), with your default Runs With there.
 */

const WS = 'ws:';

/** What new work on a factory runs with by default: your own sign-in there, else its own first runner. */
export function defaultRunsWithOn(factory: Pick<FactoryView, 'you' | 'runners'> | undefined): RunsWith | undefined {
  if (!factory) return undefined;
  const mine = factory.you.signIns[0];
  if (mine) return { kind: 'mine', agent: mine };
  const own = factory.runners.find((r) => r.kind !== 'github');
  if (!own) return undefined;
  return own.kind === 'local' ? { kind: 'local', endpoint: own.endpoint, model: own.model } : { kind: 'factory', id: own.id };
}

/** This daemon, called the way a screen calls it (its own checks and handlers). */
export function localCaller(session: Session): MoveCaller {
  return {
    call: async (method, ...args) => {
      const { dispatchCall } = await import('../daemon/dispatch.js');
      const out = await dispatchCall(session, 'agent-continue-on', method, args);
      if (!out.ok) throw new Error(out.error);
      return out.value;
    },
  };
}

export function placesBridge(session: Session, channel?: string): PlacesBridge {
  return {
    runThere: async (computer, command, opts) => {
      const at = channel ?? session.host.currentChannel;
      if (!at.startsWith(WS)) throw new Error('run_there runs a worktree’s command: this chat has no worktree.');
      const factories = session.store.getState().factories ?? [];
      const wanted = computer.trim().toLowerCase();
      const factory = factories.find((f) => f.name.toLowerCase() === wanted) ?? factories.find((f) => f.name.toLowerCase().startsWith(wanted));
      if (!factory) throw new Error(`You aren’t in a factory called ${computer}.${factories.length ? ` Yours: ${factories.map((f) => f.name).join(', ')}.` : ''} run_there runs on a factory; run_on runs one command on your own computers.`);
      const reply = (await localCaller(session).call('factory.runThere', factory.id, at.slice(WS.length), command, { ...(opts.keep ? { keep: true } : {}), ...(opts.timeoutSec ? { timeoutSec: opts.timeoutSec } : {}) })) as RunThereResult;
      return runThereWords(factory.name, command, reply);
    },
    continueOn: (computer, opts) => {
      const at = channel ?? session.host.currentChannel;
      if (!at.startsWith(WS)) throw new Error('Only a worktree’s chat continues on another computer. Start a worktree for this work first.');
      const machines = machinesOf(session);
      if (!machines) throw new Error('Moving to another computer needs the Beluga app.');
      const port = ownDevicesPort(machines, { version: installedVersion() });
      const devices = port.list();
      const wanted = computer.trim().toLowerCase();
      const device = devices.find((d) => d.name.toLowerCase() === wanted) ?? devices.find((d) => d.name.toLowerCase().startsWith(wanted));
      if (!device) throw new Error(`None of your computers is called ${computer}.${devices.length ? ` Yours: ${devices.map((d) => d.name).join(', ')}.` : ' Add one in Settings › Your Computers.'}`);
      if (device.cannot) throw new Error(device.cannot);
      const factory = session.store.getState().factories?.find((f) => f.id.startsWith(device.id));
      const runsWith = defaultRunsWithOn(factory);
      const arrive = factory ? { access: opts.private ? ('private' as const) : ('open' as const), ...(runsWith ? { runsWith } : {}) } : undefined;
      const say = (text: string, level: 'info' | 'warn'): void => session.store.dispatch({ type: 'system', text, channel: at, level });
      const from = machines.hereName?.() ?? 'this computer';
      void port
        .link!(device.id, (remote) => continueThere({ local: localCaller(session), remote, workspaceId: at.slice(WS.length), fromName: from, toName: device.name, ...(arrive ? { arrive } : {}) }))
        .then(
          () => say(`Continued on ${device.name}, with its branch, changes not committed and this conversation.`, 'info'),
          (err: unknown) => say(`Couldn’t continue on ${device.name}: ${err instanceof Error ? err.message : String(err)}. It stays here as it was.`, 'warn'),
        );
      const where = factory ? ` It arrives ${opts.private ? 'Private (only your user and whom they let in)' : 'Open to everyone on the factory'}, as your user’s.` : '';
      return `It moves to ${device.name} when this turn ends, with its branch, changes not committed and this conversation.${where} Finish your reply now; the conversation goes on there.`;
    },
  };
}
