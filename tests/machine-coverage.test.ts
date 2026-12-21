import { describe, expect, it } from 'vitest';
import { WEB_ADMIN } from '../src/daemon/server.js';
import { ClientRegistry } from '../src/daemon/clients.js';
import { METHODS } from '../src/ipc/api.js';
import { COMPUTER_CAPS, webUrl } from '../src/ipc/protocol.js';
import { MACHINE, machineRefuses } from '../src/machines/coverage.js';

/** What a driving app may do on a computer (BLG-776): the table, the caps, who is told. */

describe('the table of what your app may do on a computer', () => {
  it('names every API method, and nothing else', () => {
    expect(Object.keys(MACHINE).sort()).toEqual([...METHODS].sort());
  });

  it('refuses managing who gets in, and only that', () => {
    const refused = METHODS.filter((m) => MACHINE[m] === 'refuse').sort();
    expect(refused).toEqual(
      [
        ...WEB_ADMIN,
        'web.ways',
        'web.sessions.list',
        'account.status',
        'account.save',
        'account.signOut',
        'account.signIn',
        'account.switch',
        'account.forget',
        'account.startNew',
        'account.startToJoin',
        'companion.pair.start',
        'companion.pair.approve',
        'companion.pair.cancel',
        'companion.phone.pairAdb',
        'companion.phone.pairCable',
        'companion.devices.remove',
        'machines.pair.start',
        'machines.pair.status',
        'machines.pair.cancel',
        'machines.pair.allow',
        'machines.pair.decline',
        'machines.nearby.list',
        'machines.nearby.add',
        'machines.join.start',
        'machines.join.approve',
        'machines.join.cancel',
        'machines.ssh.hosts',
        'machines.ssh.pair',
        'machines.ssh.factorySetup',
        // Setting up ssh to a computer, and its proxy, are this Mac's own (BLG-1531): they let keys in and open streams.
        'machines.ssh.setUp',
        'machines.ssh.proxy',
        'machines.forget',
        'machines.update',
        'machines.appUpdate.report',
        'machines.leftBehind',
        'machines.look',
        'machines.here',
        // Whether a computer keeps running when its app quits is that computer's own Settings (BLG-1329).
        'machines.keepRunning',
        // What waits for a computer is kept on your app (BLG-1333).
        'machines.outbox',
        'machines.outbox.add',
        'machines.outbox.cancel',
        // A copy held offline chooses on itself what it becomes (BLG-1328).
        'machines.copy',
        'machines.copy.keepHere',
        'machines.copy.makeMine',
        'machines.copy.startFresh',
        'machines.keepRunning.set',
        // The .env asks and Always for This Project are your app's own (BLG-800).
        'machines.forwards',
        'machines.invite.cancel',
        'machines.invite.start',
        'machines.invite.status',
        'machines.invite.use',
        'machines.share',
        'machines.unshare',
        'machines.env.decide',
        // Sending this Mac's files to a computer is your app's own (BLG-793).
        'machines.upload.send',
        'machines.upload.check',
        'machines.upload.walk',
        'machines.upload.folder',
        'machines.download.copy',
        'machines.download.preview',
        'machines.download.fetch',
        'machines.editor',
        'machines.env.always',
        'machines.env.forget',
        // Who gets your secrets is said from your app's own Settings (BLG-805).
        'machines.secrets',
        // Who may hold your identity is said only from your app's own Settings (BLG-1440).
        'machines.standIn',
        // Take Over Here is the computer's own: the device that asked keeps it as it is (BLG-1340).
        'workspaces.takeOver',
        // An external agent is let in from the computer itself.
        'external.pairingCode',
        'external.localToken',
        'external.setEnabled',
        'external.setRoute',
        // Your subscriptions are their computer's own, and not even their names reach yours.
        ...METHODS.filter((m) => m.startsWith('subscriptions.')),
        'session.quit',
        'daemon.stop',
      ].sort(),
    );
  });

  it('lets everything a user does through', () => {
    for (const m of ['session.submit', 'workspaces.create', 'agent.stop', 'terminals.open', 'git.commit', 'board.create', 'sentinel.run', 'machines.list', 'machines.devices', 'network.friends.invite'] as const) {
      if (m in MACHINE) expect(machineRefuses(m)).toBe(false);
    }
    expect(machineRefuses('no.such.method')).toBe(false);
  });
});

describe('what a computer may ask of your app', () => {
  it('notify, copy, raise, a pasted image, and web pages only', () => {
    expect([...COMPUTER_CAPS].sort()).toEqual(['copyText', 'notify', 'openExternal', 'raise', 'readClipboardImage']);
    expect(webUrl('https://github.com/kayraucklnc/beluga/pull/1')).toBe(true);
    expect(webUrl('http://localhost:5173/')).toBe(true);
    for (const bad of ['file:///etc/hosts', 'vscode://file/x', 'javascript:alert(1)', 'smb://nas/share', '/etc/hosts', 'notaurl', 42, undefined]) expect(webUrl(bad)).toBe(false);
  });

  it('a computer’s notices go to your Mac app first, else your app driving it', () => {
    const reg = new ClientRegistry();
    const send = (): void => undefined;
    reg.add({ kind: 'web', version: '1', caps: ['notify'], send });
    const machine = reg.add({ kind: 'machine', version: '1', caps: ['notify'], send });
    expect(reg.pickNotifier()?.id).toBe(machine.id);
    const mac = reg.add({ kind: 'mac', version: '1', caps: ['notify'], send });
    expect(reg.pickNotifier()?.id).toBe(mac.id);
  });
});
