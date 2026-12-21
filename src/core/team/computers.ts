import type { DeviceRepos, RepoRec } from './account.js';
import type { TeamMesh } from './service-types.js';

/**
 * Your other computers as team-ups see them (BLG-1484): which are yours now (the signed device
 * list: a forgotten one isn't), which are linked, and which have a repository (what each said in
 * the `team` store, account.ts). Who speaks for your account on a repository is worked out here
 * the same way on every computer of yours: the first with it, by address.
 */
export class TeamComputers {
  constructor(
    private readonly mesh: TeamMesh,
    /** Each computer's repositories, by address (account.ts). */
    private readonly devices: ReadonlyMap<string, DeviceRepos>,
  ) {}

  /** Your other computers now. */
  others(): ReadonlyArray<{ readonly address: string; readonly linked: boolean }> {
    return (this.mesh.ownDevices?.() ?? []).filter((d) => !d.self);
  }

  /** Your other computers that have a repository (`linked`: only those linked now), by address. */
  holders(repo: string, linked: boolean): string[] {
    return this.others()
      .filter((d) => (!linked || d.linked) && this.devices.get(d.address)?.repos.some((r) => r.key === repo))
      .map((d) => d.address)
      .sort();
  }

  /** This computer (which has the repository) comes first of your computers with it (`linked`: of those linked now). */
  first(repo: string, linked: boolean): boolean {
    const me = this.mesh.deviceAddress;
    if (!me) return true;
    const other = this.holders(repo, linked)[0];
    return other === undefined || me < other;
  }

  isOwn(address: string): boolean {
    return this.mesh.ownDevices?.().some((d) => d.address === address) ?? true;
  }

  linked(address: string): boolean {
    return this.others().some((d) => d.linked && d.address === address);
  }

  /** Every repository of your account's: this computer's (`here`), and what your other computers said. Key → name. */
  repos(here: Iterable<RepoRec>): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of here) out.set(r.key, r.label);
    const known = new Set(this.others().map((d) => d.address));
    for (const [address, d] of this.devices) {
      if (address === this.mesh.deviceAddress || (this.mesh.ownDevices && !known.has(address))) continue;
      for (const r of d.repos) if (!out.has(r.key)) out.set(r.key, r.label);
    }
    return out;
  }
}
