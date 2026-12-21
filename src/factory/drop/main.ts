import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type DHT from 'hyperdht';
import type { KeyPair, Server } from 'hyperdht';
import { deviceKeyPair } from '../../net/mesh/devices.js';
import { fromStream } from '../../net/transport.js';
import { DropCore } from './core.js';
import { serveControl } from './control.js';
import { DropDoor, REQUEST_MAX } from './door.js';

/**
 * The drop's process (BLG-1565): started and watched by the factory's daemon, its own entry
 * (`beluga factory drop <folder>`). It has its own key and address (made here, in its folder, never
 * the factory's), its folder of sealed mail and nothing else: it reads no other file, speaks no API
 * method and no door protocol, and hears the daemon only on stdin (control.ts).
 */

const KEY_FILE = 'drop-key.json';

/** The drop's seed: made once in its folder; `fresh` makes a new one (a new address). */
function seedOf(folder: string, fresh = false): Buffer {
  const file = path.join(folder, KEY_FILE);
  if (!fresh) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { seed?: unknown };
      if (typeof raw.seed === 'string' && /^[0-9a-f]{64}$/.test(raw.seed)) return Buffer.from(raw.seed, 'hex');
    } catch {
      // None yet.
    }
  }
  const seed = randomBytes(32);
  writeFileSync(file, `${JSON.stringify({ v: 1, seed: seed.toString('hex') })}\n`, { mode: 0o600 });
  return seed;
}

export interface DropProcess {
  readonly address: () => string;
  stop(): Promise<void>;
}

/** Run the drop in `folder`: listen at its address, answer the daemon on stdin/stdout. */
export async function runDrop(folder: string, opts: { readonly bootstrap?: ReadonlyArray<{ host: string; port: number }>; readonly host?: string } = {}): Promise<DropProcess> {
  const root = path.resolve(folder);
  mkdirSync(path.join(root, 'mail'), { recursive: true, mode: 0o700 });
  const DHTClass = (await import('hyperdht')).default;
  const node: DHT = new DHTClass({ ...(opts.bootstrap ? { bootstrap: [...opts.bootstrap] } : {}), ...(opts.host ? { host: opts.host } : {}) });
  let control: { say: (msg: import('./control.js').FromDrop) => void } | undefined;
  const core = new DropCore(path.join(root, 'mail'), { log: (line) => control?.say({ t: 'log', line }) });
  const door = new DropDoor(core);
  let keyPair: KeyPair = await deviceKeyPair(seedOf(root));
  let server: Server | undefined;
  const listen = async (): Promise<void> => {
    const s = node.createServer({ firewall: (remote: Buffer) => door.refuses(remote.toString('hex')) }, (stream) => {
      const socket = fromStream(stream, { maxBytes: REQUEST_MAX, open: true });
      socket.on('error', () => undefined);
      door.accept(socket, stream.remotePublicKey.toString('hex'));
    });
    await s.listen(keyPair);
    server = s;
  };
  await listen();
  const address = (): string => keyPair.publicKey.toString('hex');
  core.view = { ...core.view, address: address() };
  control = serveControl(process.stdin, process.stdout, {
    core,
    address,
    rekey: async () => {
      await server?.close().catch(() => undefined);
      keyPair = await deviceKeyPair(seedOf(root, true));
      await listen();
      control?.say({ t: 'ready', address: address() });
      return address();
    },
  });
  control.say({ t: 'ready', address: address() });
  // Nothing a caller sends may stop it: a failure is noted, and it goes on.
  process.on('unhandledRejection', () => control?.say({ t: 'log', line: 'drop: a request failed' }));
  process.on('uncaughtException', () => control?.say({ t: 'log', line: 'drop: a request failed' }));
  // Mail older than 7 days goes, even in a box nobody comes for.
  const sweep = setInterval(() => void core.sweep().catch(() => undefined), 3_600_000);
  sweep.unref();
  // The daemon went: so does the drop.
  process.stdin.once('end', () => void stop().then(() => process.exit(0)));
  const stop = async (): Promise<void> => {
    await server?.close().catch(() => undefined);
    await node.destroy().catch(() => undefined);
  };
  return { address, stop };
}
