import { z } from 'zod';
import { readJson, writeJson } from '../files.js';

/**
 * The sending chains this computer made, per group (BLG-1483), in ~/.beluga/groups/chains.json.
 * Every computer of your account writes in your groups as you, and each one sends on a chain of
 * its own: a chain's message numbers count on from its own last one, so two computers on one
 * chain would use a number (and its key) twice. A chain another computer of yours made is read,
 * never sent on.
 *
 * Kept before this file existed: the chains of the groups already here were all this computer's
 * (one computer per account then), so they're taken in as its own the first time.
 */

/** Chains kept per group (a new one comes with every change to who's in it). */
const PER_GROUP = 64;
const MAX_GROUPS = 1_000;

const ChainsFile = z.object({ v: z.literal(1), groups: z.record(z.string(), z.array(z.string().regex(/^[0-9a-f]{32}$/))) });

export class OwnChains {
  private groups: Map<string, readonly string[]>;
  /** The file wasn't there: chains of the groups already here are this computer's (`adoptOld`). */
  readonly fresh: boolean;

  constructor(private readonly file: string) {
    const parsed = ChainsFile.safeParse(readJson(file));
    this.fresh = !parsed.success;
    this.groups = new Map(parsed.success ? Object.entries(parsed.data.groups) : []);
  }

  has(groupId: string, chain: string): boolean {
    return this.groups.get(groupId)?.includes(chain) === true;
  }

  add(groupId: string, chain: string): void {
    const list = this.groups.get(groupId) ?? [];
    if (list.includes(chain)) return;
    this.groups.delete(groupId);
    this.groups.set(groupId, [...list, chain].slice(-PER_GROUP));
    while (this.groups.size > MAX_GROUPS) {
      const first = this.groups.keys().next().value;
      if (first === undefined) break;
      this.groups.delete(first);
    }
    this.save();
  }

  /** Chains this computer made before the file was kept (see above). */
  adoptOld(groupId: string, chains: readonly string[]): void {
    if (!chains.length) return;
    const list = this.groups.get(groupId) ?? [];
    this.groups.set(groupId, [...new Set([...list, ...chains])].slice(-PER_GROUP));
  }

  /** Write the file now (after the old chains were taken in). */
  save(): void {
    writeJson(this.file, { v: 1, groups: Object.fromEntries(this.groups) });
  }

  forget(groupId: string): void {
    if (this.groups.delete(groupId)) this.save();
  }
}
