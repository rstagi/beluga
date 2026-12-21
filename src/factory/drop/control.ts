import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { type DropView, signedTakeBack } from '../../net/mesh/drop-pass.js';
import { DEFAULT_DROP_LIMITS, type DropCore, type DropLimits } from './core.js';

/**
 * How the factory's daemon talks to the drop (BLG-1565): JSON lines on the drop's stdin and stdout,
 * and nothing else. The daemon gives it the members' public keys and switches, the passes taken back
 * and its limits, and moves a member's own mail (`put`, `take`, `done`). The drop never calls into
 * the daemon: it only answers, and says when it is ready at which address.
 */

/** What the daemon tells the drop about members: whose box is on, with their identity key. */
export interface ViewMessage {
  readonly t: 'view';
  readonly on: boolean;
  readonly members: ReadonlyArray<readonly [string, string]>;
  /** Members' signed take-back lists (the drop checks each one's signature). */
  readonly takeBacks: readonly unknown[];
  readonly limits?: Partial<DropLimits>;
}

export type ControlCall =
  | { readonly op: 'put'; readonly member: string; readonly friend: string; readonly body: Record<string, unknown> }
  | { readonly op: 'take' | 'done'; readonly member: string; readonly body: Record<string, unknown> }
  | { readonly op: 'dropMember'; readonly member: string }
  | { readonly op: 'usage'; readonly member: string }
  | { readonly op: 'total' }
  | { readonly op: 'rekey' };

export type ToDrop = ViewMessage | ({ readonly t: 'call'; readonly n: number } & ControlCall);
export type FromDrop = { readonly t: 'ready'; readonly address: string } | { readonly t: 'res'; readonly n: number; readonly ok: boolean; readonly value?: unknown; readonly error?: string } | { readonly t: 'log'; readonly line: string };

const PEER = /^[\w-]{32}$/;

/** The view the drop checks passes against, from the daemon's message (anything malformed is left out). */
export function viewOf(msg: ViewMessage, address: string): DropView {
  const members = new Map<string, string>();
  for (const m of Array.isArray(msg.members) ? msg.members.slice(0, 5_000) : []) {
    if (Array.isArray(m) && typeof m[0] === 'string' && PEER.test(m[0]) && typeof m[1] === 'string' && m[1].length <= 200) members.set(m[0], m[1]);
  }
  const takenBack = new Set<string>();
  for (const raw of Array.isArray(msg.takeBacks) ? msg.takeBacks.slice(0, 5_000) : []) {
    const t = signedTakeBack(raw);
    if (t) for (const id of t.ids) takenBack.add(id);
  }
  return { on: msg.on === true, address, members, takenBack };
}

const limitsOf = (raw: Partial<DropLimits> | undefined): DropLimits => {
  const out: Record<string, number> = { ...DEFAULT_DROP_LIMITS };
  for (const [k, v] of Object.entries(raw ?? {})) if (Object.hasOwn(DEFAULT_DROP_LIMITS, k) && typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
  return out as unknown as DropLimits;
};

export interface ControlDeps {
  readonly core: DropCore;
  /** The drop's address now. */
  readonly address: () => string;
  /** A new key and address (an admin cut every outside friend off). */
  readonly rekey: () => Promise<string>;
}

/** The drop's side: answer the daemon's lines on `input`, write answers to `output`. */
export function serveControl(input: Readable, output: Writable, deps: ControlDeps): { readonly say: (msg: FromDrop) => void } {
  const say = (msg: FromDrop): void => void output.write(`${JSON.stringify(msg)}\n`);
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on('line', (line) => {
    let msg: ToDrop;
    try {
      msg = JSON.parse(line) as ToDrop;
    } catch {
      return;
    }
    if (msg?.t === 'view') {
      deps.core.view = viewOf(msg, deps.address());
      deps.core.limits = limitsOf(msg.limits);
      return;
    }
    if (msg?.t !== 'call' || typeof msg.n !== 'number') return;
    void answer(deps, msg).then(
      (value) => say({ t: 'res', n: msg.n, ok: true, value }),
      (err: unknown) => say({ t: 'res', n: msg.n, ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
  });
  return { say };
}

/** One call from the daemon, answered (the drop's process, or a drop run in-process in tests). */
export async function answer(deps: ControlDeps, call: ControlCall): Promise<unknown> {
  const { core } = deps;
  switch (call.op) {
    case 'put':
      return core.memberPut(call.member, call.friend, call.body);
    case 'take':
    case 'done':
      return core.memberTake(call.member, call.op, call.body);
    case 'dropMember':
      return void core.dropMember(call.member);
    case 'usage':
      return core.usage(call.member);
    case 'total':
      return core.total();
    case 'rekey': {
      const address = await deps.rekey();
      core.view = { ...core.view, address };
      return { address };
    }
    default:
      throw new Error('No such call');
  }
}
