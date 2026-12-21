import type { KeyPair } from 'hyperdht';
import { z } from 'zod';
import type { Identity } from '../crypto.js';
import { type DeviceList, DeviceListSchema, deviceEntry, live, liveAddresses, mayReplace, mergeDevices, newer, sameDevices, signDeviceList, verifyDeviceList } from './devices.js';
import { readJson, writeJson } from './files.js';

/**
 * Who is on which computers (BLG-1482), as this Mac keeps it:
 *  - account-devices.json: your own account's list (devices.ts), with this computer in it, and whether this
 *    computer was forgotten (then it never signs itself back in: only pairing it again does);
 *  - device-lists.json: the newest list of each person you know (friends, people in your groups).
 */

const MineFile = z.object({ v: z.literal(1), list: DeviceListSchema.optional(), revoked: z.boolean().optional() });
const ListsFile = z.object({ v: z.literal(1), lists: z.record(z.string(), z.unknown()) });

/** Lists kept of other people at most (one each). */
const MAX_PEOPLE = 5_000;

export interface MineTaken {
  /** Your list here changed. */
  readonly changed: boolean;
  /** This computer was forgotten by another computer of yours. */
  readonly revoked: boolean;
  /** The sender's list lacks something this one has: send it this one. */
  readonly behind: boolean;
}

export class DeviceBook {
  private mineList: DeviceList | undefined;
  private revokedHere: boolean;
  private readonly lists = new Map<string, DeviceList>();

  constructor(
    private readonly dir: string,
    private readonly identity: Identity,
    private readonly keyPair: KeyPair,
    private readonly dev?: string,
    /** This computer's own box key (BLG-1483), put in its entry. */
    private readonly box?: string,
  ) {
    const mine = MineFile.safeParse(readJson(this.mineFile));
    const own = mine.success && mine.data.list ? verifyDeviceList(mine.data.list, { peerId: identity.peerId, key: identity.publicKey }) : undefined;
    this.mineList = own;
    this.revokedHere = mine.success && mine.data.revoked === true;
    const theirs = ListsFile.safeParse(readJson(this.listsFile));
    if (theirs.success) {
      for (const [peerId, raw] of Object.entries(theirs.data.lists)) {
        const list = verifyDeviceList(raw, { peerId });
        if (list) this.lists.set(peerId, list);
      }
    }
  }

  /** This computer's address on the network. */
  get address(): string {
    return this.keyPair.publicKey.toString('hex');
  }

  get revoked(): boolean {
    return this.revokedHere;
  }

  /** Your account's list as signed now (undefined until `ensureSelf`). */
  mine(): DeviceList | undefined {
    return this.mineList;
  }

  /** Another computer of yours' box key, when its entry has one (BLG-1483). */
  boxOf(addr: string): string | undefined {
    const list = this.mineList;
    const e = list?.devices.find((d) => d.addr === addr);
    return list && e && live(list, e) ? e.box : undefined;
  }

  /** Your other computers' addresses (live in your list, not this one). */
  siblings(): string[] {
    return this.mineList ? liveAddresses(this.mineList).filter((a) => a !== this.address) : [];
  }

  /**
   * Put this computer in your list (signing it again with the next `seq`) unless it's there; never
   * once it was forgotten. → whether the list changed.
   */
  ensureSelf(now = Date.now()): boolean {
    if (this.revokedHere) return false;
    const list = this.mineList;
    const entry = list?.devices.find((e) => e.addr === this.address);
    if (list && entry && live(list, entry) && (entry.dev ?? '') === (this.dev ?? entry.dev ?? '') && (entry.box ?? '') === (this.box ?? entry.box ?? '')) return false;
    // Forgotten in a list this computer signed itself (an old one on disk): only pairing again brings it back.
    if (list && entry && !live(list, entry)) {
      this.setRevoked();
      return false;
    }
    const at = Math.max(now, ...(list?.gone.filter((g) => g.addr === this.address).map((g) => g.at + 1) ?? []));
    const merged = mergeDevices(list ?? { devices: [], gone: [] }, { devices: [deviceEntry(this.identity.peerId, this.keyPair, at, this.dev, this.box)], gone: [] });
    this.saveMine(signDeviceList(this.identity, { seq: (list?.seq ?? 0) + 1, ...merged }));
    return true;
  }

  /**
   * A list of your own account from another computer of yours. Taken when genuine; merged with
   * yours and signed again when each has something the other hasn't.
   */
  takeMine(raw: unknown): MineTaken {
    const theirs = verifyDeviceList(raw, { peerId: this.identity.peerId, key: this.identity.publicKey });
    if (!theirs) return { changed: false, revoked: false, behind: false };
    const was = this.mineList;
    const entry = theirs.devices.find((e) => e.addr === this.address) ?? was?.devices.find((e) => e.addr === this.address);
    if (!this.revokedHere && theirs.gone.some((g) => g.addr === this.address && g.at >= (entry?.at ?? 0))) {
      this.mineList = theirs;
      this.setRevoked();
      return { changed: true, revoked: true, behind: false };
    }
    if (!was) {
      this.saveMine(theirs);
      return { changed: true, revoked: false, behind: false };
    }
    const merged = mergeDevices(was, theirs);
    const hasAll = sameDevices(merged, theirs);
    const hadAll = sameDevices(merged, was);
    if (hasAll && hadAll) {
      // The same computers: keep the one signed later, so both end on one list.
      if (newer(theirs, was)) this.saveMine(theirs);
      return { changed: false, revoked: false, behind: newer(was, theirs) && was.sig !== theirs.sig };
    }
    if (hasAll && theirs.seq > was.seq) {
      this.saveMine(theirs);
      return { changed: true, revoked: false, behind: false };
    }
    if (hadAll) return { changed: false, revoked: false, behind: true };
    this.saveMine(signDeviceList(this.identity, { seq: Math.max(was.seq, theirs.seq) + 1, ...merged }));
    return { changed: true, revoked: false, behind: true };
  }

  /** Forget one of your computers (its address): it gets nothing new from anyone who hears. → whether it was in the list. */
  forget(addr: string, now = Date.now()): boolean {
    const list = this.mineList;
    if (!list || addr === this.address || !list.devices.some((e) => e.addr === addr && live(list, e))) return false;
    const merged = mergeDevices(list, { devices: [], gone: [{ addr, at: Math.max(now, ...list.devices.filter((e) => e.addr === addr).map((e) => e.at)) }] });
    this.saveMine(signDeviceList(this.identity, { seq: list.seq + 1, ...merged }));
    return true;
  }

  /** Forget the computer with this device key (your device set forgot it). */
  forgetDevice(dev: string, now = Date.now()): boolean {
    const entry = this.mineList?.devices.find((e) => e.dev === dev);
    return entry ? this.forget(entry.addr, now) : false;
  }

  /** Someone else's list (from a link of theirs): kept when genuine, theirs (`key`), and newer. → whether it changed. */
  takeTheirs(peerId: string, key: string | undefined, raw: unknown): boolean {
    if (peerId === this.identity.peerId) return false;
    const list = verifyDeviceList(raw, { peerId, ...(key ? { key } : {}) });
    if (!list || !mayReplace(list, this.lists.get(peerId))) return false;
    const before = this.lists.get(peerId);
    this.lists.set(peerId, list);
    if (this.lists.size > MAX_PEOPLE) {
      const first = this.lists.keys().next().value;
      if (first !== undefined && first !== peerId) this.lists.delete(first);
    }
    this.saveLists();
    return !before || !sameDevices(before, list);
  }

  /** Someone's computers' addresses, when their Beluga said (undefined: an older Beluga, or not heard yet). */
  addressesOf(peerId: string): string[] | undefined {
    const list = this.lists.get(peerId);
    return list ? liveAddresses(list) : undefined;
  }

  /** Someone's list as kept here (to pass on to your other computers). */
  listOf(peerId: string): DeviceList | undefined {
    return this.lists.get(peerId);
  }

  /** Every list kept of other people. */
  all(): ReadonlyMap<string, DeviceList> {
    return this.lists;
  }

  /** Someone moved to another identity, or isn't known any more: their list goes. */
  drop(peerId: string): void {
    if (this.lists.delete(peerId)) this.saveLists();
  }

  private get mineFile(): string {
    // Not devices.json: that is the companion's list of your phones, in the same folder.
    return `${this.dir}/account-devices.json`;
  }

  private get listsFile(): string {
    return `${this.dir}/device-lists.json`;
  }

  private setRevoked(): void {
    this.revokedHere = true;
    writeJson(this.mineFile, { v: 1, ...(this.mineList ? { list: this.mineList } : {}), revoked: true });
  }

  private saveMine(list: DeviceList): void {
    this.mineList = list;
    writeJson(this.mineFile, { v: 1, list, ...(this.revokedHere ? { revoked: true } : {}) });
  }

  private saveLists(): void {
    writeJson(this.listsFile, { v: 1, lists: Object.fromEntries(this.lists) });
  }
}
