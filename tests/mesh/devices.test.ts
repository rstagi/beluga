import { randomBytes } from 'node:crypto';
import { copyFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateIdentity } from '../../src/net/crypto.js';
import { deviceEntry, deviceKeyPair, mayReplace, mergeDevices, signDeviceList, verifyDeviceList } from '../../src/net/mesh/devices.js';
import { dmConversation } from '../../src/net/mesh/views.js';
import { type Crowd, type Person, befriend, crowd, settle } from './helpers.js';

/**
 * One person, many computers (BLG-1482): every computer of an account is a peer of its own on the
 * network, under a device list the account's key signs. A friend links to each one; nobody can add
 * a computer to someone else's account, replay an older list, or bring back a forgotten computer.
 */

describe('an account’s device list', () => {
  it('is refused when forged, claims an address that is not its own, or goes back', async () => {
    const theo = generateIdentity();
    const mallory = generateIdentity();
    const mac = await deviceKeyPair(randomBytes(32));
    const mini = await deviceKeyPair(randomBytes(32));
    const carols = await deviceKeyPair(randomBytes(32));
    const one = signDeviceList(theo, { seq: 1, devices: [deviceEntry(theo.peerId, mac, 1)], gone: [] });
    expect(verifyDeviceList(one, { peerId: theo.peerId, key: theo.publicKey })).toBeDefined();

    // Signed by someone else, or passed off as Theo's: refused.
    const forged = { ...signDeviceList(mallory, { seq: 2, devices: [deviceEntry(mallory.peerId, mini, 1)], gone: [] }), owner: theo.peerId, key: theo.publicKey };
    expect(verifyDeviceList(forged, { peerId: theo.peerId })).toBeUndefined();
    expect(verifyDeviceList(signDeviceList(mallory, { seq: 2, devices: [], gone: [] }), { peerId: theo.peerId })).toBeUndefined();
    // An account can't list another person's computer: the address never agreed to be its.
    const stolen = { ...deviceEntry(mallory.peerId, carols, 1) };
    expect(verifyDeviceList(signDeviceList(mallory, { seq: 1, devices: [stolen], gone: [] }))).toBeDefined();
    expect(verifyDeviceList(signDeviceList(theo, { seq: 3, devices: [stolen], gone: [] }))).toBeUndefined();
    // Changed after signing: refused.
    expect(verifyDeviceList({ ...one, seq: 9 })).toBeUndefined();

    // Forgetting the Mac mini: a later list may not bring it back without signing it in again, nor may an older one replace it.
    const two = signDeviceList(theo, { seq: 2, devices: [deviceEntry(theo.peerId, mac, 1), deviceEntry(theo.peerId, mini, 2)], gone: [] });
    const forgot = signDeviceList(theo, { seq: 3, ...mergeDevices(two, { devices: [], gone: [{ addr: mini.publicKey.toString('hex'), at: 5 }] }) });
    expect(forgot.devices.map((e) => e.addr)).toEqual([mac.publicKey.toString('hex')]);
    expect(mayReplace(two, forgot)).toBe(false);
    const sneaky = signDeviceList(theo, { seq: 4, devices: two.devices, gone: [] });
    expect(mayReplace(sneaky, forgot)).toBe(false);
    const paired = signDeviceList(theo, { seq: 4, ...mergeDevices(forgot, { devices: [deviceEntry(theo.peerId, mini, 6)], gone: [] }) });
    expect(mayReplace(paired, forgot)).toBe(true);
    expect(paired.devices).toHaveLength(2);
  });
});

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

/** A friend's Mac acting as a Beluga from before BLG-1482: it never says its computers, and ignores yours. */
function older(p: Person): void {
  const mesh = p.mesh as unknown as { devices: { mine: () => undefined; addressesOf: () => undefined }; takeTheirList: () => void; contactsChanged: () => void };
  mesh.devices.mine = () => undefined;
  mesh.devices.addressesOf = () => undefined;
  mesh.takeTheirList = () => undefined;
  mesh.contactsChanged();
}

describe('one person on two computers (BLG-1482)', () => {
  it('a friend on an older Beluga reaches the person through one computer, and both computers have the chat', async () => {
    const old = await net.add('old');
    older(old);
    const dan = await net.add('dan');
    const invite = await dan.mesh.createInvite();
    await old.mesh.accept(invite.link);
    const oldId = old.identity.peerId;
    const danId = dan.identity.peerId;
    await settle(() => old.friend(danId)?.online && dan.friend(oldId)?.online);
    const studio = await net.addDevice(dan, 'dan-studio');
    await settle(() => studio.mesh.isFriend(oldId) && studio.mesh.siblingLinks().length);
    await settle(() => dan.mesh.duties.holds('door') !== studio.mesh.duties.holds('door'));

    // The older Mac talks to whichever computer keeps the old address; both of Dan's have its message.
    const hi = old.mesh.sendDm(danId, 'still on the old version');
    await settle(() => [dan, studio].every((p) => p.mesh.dmHistory(oldId).some((m) => m.id === hi.id)));

    // Dan answers from the computer without the old address: it goes through the other one, once.
    const away = dan.mesh.duties.holds('door') ? studio : dan;
    const answer = away.mesh.sendDm(oldId, 'got it');
    await settle(() => old.mesh.dmHistory(danId).some((m) => m.id === answer.id));
    await settle(() => away.mesh.dmHistory(oldId).find((m) => m.id === answer.id)?.status === 'delivered');
    expect(old.mesh.dmHistory(danId).filter((m) => m.id === answer.id)).toHaveLength(1);
  }, 90_000);

  it('a friend links to both; both get the message; the old address stays open on one; a forgotten computer is cut off', async () => {
    const kayra = await net.add('kayra');
    const theo = await net.add('theo');
    await befriend(kayra, theo);
    const mini = await net.addDevice(theo, 'theo-mini');
    const branId = theo.identity.peerId;
    const kayraId = kayra.identity.peerId;

    // The Mac mini learns Theo's friends from his MacBook, and Kayra's Mac links to both of his computers.
    await settle(() => mini.mesh.isFriend(kayraId));
    await settle(() => kayra.mesh.linkedDevices(branId).length === 2);
    await settle(() => mini.mesh.linkedDevices(kayraId).length === 1);
    expect(new Set(kayra.mesh.linkedDevices(branId))).toEqual(new Set([theo.mesh.deviceAddress, mini.mesh.deviceAddress]));

    // Exactly one of his computers keeps his old address open, for friends on an older Beluga.
    await settle(() => theo.mesh.duties.holds('door') !== mini.mesh.duties.holds('door'));

    // A message to Theo reaches both his computers, once each.
    const sent = kayra.mesh.sendDm(branId, 'on both?');
    await settle(() => theo.mesh.conversation(dmConversation(kayraId)).some((m) => m.id === sent.id) && mini.mesh.conversation(dmConversation(kayraId)).some((m) => m.id === sent.id));
    expect(mini.mesh.conversation(dmConversation(kayraId)).filter((m) => m.id === sent.id)).toHaveLength(1);
    await settle(() => kayra.mesh.conversation(dmConversation(branId)).find((m) => m.id === sent.id)?.status === 'delivered');

    // The one that kept the old address goes to sleep: the other takes it over by itself.
    const [holder, other] = theo.mesh.duties.holds('door') ? [theo, mini] : [mini, theo];
    await holder.stop();
    await settle(() => other.mesh.duties.holds('door'));
    await holder.start();
    await settle(() => kayra.mesh.linkedDevices(branId).length === 2);
    await settle(() => theo.mesh.duties.holds('door') !== mini.mesh.duties.holds('door'));

    // Theo forgets the Mac mini on his MacBook (linked to it again): it hears, leaves, and Kayra's Mac stops talking to it.
    await settle(() => theo.mesh.siblingLinks().length && mini.mesh.siblingLinks().length);
    let revoked = false;
    mini.mesh.on('revoked', () => (revoked = true));
    expect(theo.mesh.forgetAddress(mini.mesh.deviceAddress)).toBe(true);
    await settle(() => revoked);
    await settle(() => kayra.mesh.linkedDevices(branId).length === 1);
    expect(kayra.mesh.linkedDevices(branId)).toEqual([theo.mesh.deviceAddress]);
  }, 90_000);

  it('a computer that leaves the old address to an older Beluga of its account still reaches a friend, and shows its own version (BLG-1490)', async () => {
    const kayra = await net.add('kayra2', { app: '0.6.2+mac.3.14.1' });
    const old = await net.add('aaaa', { app: '0.6.2+mac.3.14.0' });
    older(old);
    const invite = await kayra.mesh.createInvite();
    await old.mesh.accept(invite.link);
    const aaaaId = old.identity.peerId;
    await settle(() => kayra.friend(aaaaId)?.online && kayra.mesh.belugaOf(aaaaId)?.version === '0.6.2+mac.3.14.0');

    // Their updated Mac: the same account and friends, but it leaves the old address to the older Beluga
    // (BLG-1486), and Kayra's Mac has never heard of it.
    const mac = await net.addUnpaired(old, 'aaaa-mac', { app: '0.6.2+mac.3.14.1', door: false });
    await mac.stop();
    copyFileSync(path.join(old.dir, 'friends.json'), path.join(mac.dir, 'friends.json'));
    await mac.start();

    // It dials Kayra from its own key, proves whose it is, and Kayra's Mac links to it on its own address.
    await settle(() => kayra.mesh.linkedDevices(aaaaId).includes(mac.mesh.deviceAddress));
    await settle(() => kayra.mesh.belugaOf(aaaaId)?.version === '0.6.2+mac.3.14.1');
    expect(kayra.friend(aaaaId)?.online).toBe(true);
  }, 90_000);
});
