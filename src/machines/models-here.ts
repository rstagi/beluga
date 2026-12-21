import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { Session } from '../core/session.js';
import { belugaHome } from '../core/home.js';
import { needForwarder } from './forward.js';
import { needMachines } from './registry.js';
import { deviceId } from '../companion/devices.js';
import type { Runner } from '../shared/factory.js';
import { runnerPorts } from '../shared/factory-models.js';

/**
 * A computer's local models on this Mac (BLG-1532): Use Its Models Here listens on a free
 * 127.0.0.1 port here and carries each request to the computer's Ollama (its own 127.0.0.1:11434)
 * over Beluga's link (forward.ts openPort), so no tunnel or port is opened there. It adds a local
 * endpoint named after the computer ("build-box's models") pointing at that port: its models show
 * in the picker like any endpoint's, greyed while the computer is offline.
 *
 * A factory you're in offers its own local runners the same way (BLG-1626), on by default: one
 * endpoint per runner port on its loopback (`/v1` kept, format OpenAI), named after the factory.
 * The factory opens only those ports for a member (machines.ts, serveMemberModels). Turning it off
 * keeps the factory in `off`, so it stays off.
 *
 * The port asks for a key of its own, made here and kept as the endpoint's key in ~/.beluga/env.json
 * (0600), so another program or user here can't use it unasked. The key is taken off each request
 * before it goes on. The port stays the same across restarts when it's free.
 */

/** What a computer serves that can be used here, and its port there. */
export const REMOTE_MODELS: Readonly<Record<string, { readonly port: number; readonly label: string }>> = {
  ollama: { port: 11434, label: 'Ollama' },
};

export interface ModelsHereEntry {
  readonly machineId: string;
  /** Which of REMOTE_MODELS, or a factory's runner port (`port:8080`). */
  readonly remote: string;
  /** The local endpoint it added (env.json). */
  readonly endpointId: string;
  /** Its port here. */
  readonly port: number;
  /** A factory's runner (BLG-1626): its port there, its path ('/v1'), the endpoint's label and models. */
  readonly there?: number;
  readonly prefix?: string;
  readonly label?: string;
  readonly models?: readonly string[];
}

/** A factory you're in, as it last showed itself: its id in your devices, its name and its runners. */
export interface FactoryModels {
  readonly id: string;
  readonly name: string;
  readonly runners: readonly Runner[];
}

/** What Settings and the computer's page show (never the key). */
export interface ModelsHereView extends ModelsHereEntry {
  readonly name: string;
  readonly address: string;
}

export interface ModelsHereDeps {
  /** ~/.beluga/models-here.json */
  readonly file: string;
  /** A computer you drive: its name. */
  readonly computer: (id: string) => { readonly name: string } | undefined;
  readonly openPort: (machineId: string, port: number) => Promise<Duplex>;
  /** env.json's endpoints (EnvVars). */
  readonly saveEndpoint: (change: { readonly id?: string; readonly label: string; readonly baseUrl: string; readonly key?: string; readonly models?: readonly string[]; readonly format?: 'openai' }) => string;
  readonly removeEndpoint: (id: string) => void;
  readonly endpoint: (id: string) => { readonly key?: string } | undefined;
  /** Look at the endpoints again (the picker updates). */
  readonly look: () => Promise<void>;
  /** The factories you're in (BLG-1626): their local runners are used here unless turned off. */
  readonly factories?: () => readonly FactoryModels[];
  readonly log?: (line: string) => void;
}

const address = (port: number): string => `http://127.0.0.1:${port}`;

const validEntry = (e: unknown): e is ModelsHereEntry => {
  if (!e || typeof e !== 'object') return false;
  const x = e as ModelsHereEntry;
  const base = typeof x.machineId === 'string' && typeof x.endpointId === 'string' && Number.isInteger(x.port) && typeof x.remote === 'string';
  if (!base) return false;
  if (x.there === undefined) return Boolean(REMOTE_MODELS[x.remote]);
  return Number.isInteger(x.there) && x.there > 0 && x.there < 65536 && x.remote === factoryRemote(x.there);
};

function readFile(file: string): { entries: ModelsHereEntry[]; off: string[] } {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { entries?: unknown; off?: unknown };
    return {
      entries: Array.isArray(raw.entries) ? raw.entries.filter(validEntry) : [],
      off: Array.isArray(raw.off) ? raw.off.filter((x): x is string => typeof x === 'string') : [],
    };
  } catch {
    return { entries: [], off: [] };
  }
}

/** A factory runner's `remote`: its port there. */
const factoryRemote = (there: number): string => `port:${there}`;
const entryKey = (e: Pick<ModelsHereEntry, 'machineId' | 'remote'>): string => `${e.machineId}|${e.remote}`;
const thereOf = (e: Pick<ModelsHereEntry, 'remote' | 'there'>): number => e.there ?? REMOTE_MODELS[e.remote]?.port ?? 0;
const sameList = (a: readonly string[] | undefined, b: readonly string[]): boolean => (a ?? []).length === b.length && b.every((x, i) => a?.[i] === x);

/** What a factory's runners should add here: one endpoint per port on its loopback. */
interface Wanted {
  readonly machineId: string;
  readonly remote: string;
  readonly there: number;
  readonly prefix: string;
  readonly label: string;
  readonly models: readonly string[];
}

/** The key a request carries: x-api-key, or Authorization: Bearer. */
function keyOf(req: http.IncomingMessage): string {
  const x = req.headers['x-api-key'];
  if (typeof x === 'string' && x) return x;
  const auth = req.headers.authorization ?? '';
  return auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
}

const sameKey = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Headers that belong to one hop, or to this port's key: never passed on. */
const HOP = new Set(['authorization', 'x-api-key', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'host']);

export class ModelsHere {
  /** Each entry's port here, by entryKey. */
  private readonly servers = new Map<string, http.Server>();
  private entries: ModelsHereEntry[];
  /** Factories whose models you turned off here. */
  private off: string[];
  private syncing: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ModelsHereDeps) {
    const kept = readFile(deps.file);
    this.entries = kept.entries;
    this.off = kept.off;
  }

  /** Listen again for what was used here before (the same ports when free). Gone endpoints are dropped. Then the factories' runners. */
  async start(): Promise<void> {
    for (const e of [...this.entries]) {
      if (!this.deps.endpoint(e.endpointId) || !this.deps.computer(e.machineId)) {
        this.drop(e);
        continue;
      }
      await this.listen(e).catch((err: unknown) => this.deps.log?.(`models-here: couldn't listen for ${e.machineId}: ${err instanceof Error ? err.message : String(err)}`));
    }
    await this.syncFactories();
  }

  list(): ModelsHereView[] {
    return this.entries.filter((e) => this.deps.endpoint(e.endpointId)).map((e) => ({ ...e, name: this.deps.computer(e.machineId)?.name ?? 'Your computer', address: `${address(e.port)}${e.prefix ?? ''}` }));
  }

  /**
   * The factories' local runners here, as they say now (BLG-1626): an endpoint for each runner port
   * of each factory not turned off, the ones gone removed. Safe to call on every refresh.
   */
  syncFactories(): Promise<void> {
    const run = this.syncing.then(() => this.syncNow());
    // Never rejects: a failed sync is logged, and the next refresh tries again.
    this.syncing = run.catch((err: unknown) => this.deps.log?.(`models-here: ${err instanceof Error ? err.message : String(err)}`));
    return this.syncing;
  }

  private isFactory(machineId: string): boolean {
    return Boolean(this.deps.factories?.().some((f) => f.id === machineId));
  }

  private wanted(): Map<string, Wanted> {
    const want = new Map<string, Wanted>();
    for (const f of this.deps.factories?.() ?? []) {
      if (this.off.includes(f.id)) continue;
      const ports = runnerPorts(f.runners);
      const name = `${f.name.slice(0, 30)}’s models`;
      for (const p of ports) {
        const w: Wanted = { machineId: f.id, remote: factoryRemote(p.port), there: p.port, prefix: p.prefix, label: ports.length > 1 ? `${name} · ${p.models[0]}`.slice(0, 60) : name, models: p.models };
        want.set(entryKey(w), w);
      }
    }
    return want;
  }

  private async syncNow(): Promise<void> {
    if (!this.deps.factories) return;
    const want = this.wanted();
    let changed = false;
    for (const e of [...this.entries]) {
      if (e.there === undefined || want.has(entryKey(e))) continue;
      await this.close(entryKey(e));
      if (this.deps.endpoint(e.endpointId)) this.deps.removeEndpoint(e.endpointId);
      this.drop(e);
      changed = true;
    }
    for (const w of want.values()) {
      const had = this.entries.find((e) => entryKey(e) === entryKey(w));
      const kept = had && this.deps.endpoint(had.endpointId);
      if (had && kept) {
        await this.listen(had).catch((err: unknown) => this.deps.log?.(`models-here: couldn't listen for ${w.machineId}: ${err instanceof Error ? err.message : String(err)}`));
        const now = this.entries.find((e) => entryKey(e) === entryKey(w))!;
        if (now.label === w.label && now.prefix === w.prefix && sameList(now.models, w.models)) continue;
        this.deps.saveEndpoint({ id: now.endpointId, label: w.label, baseUrl: `${address(now.port)}${w.prefix}`, models: w.models, format: 'openai' });
        this.keep(this.entries.map((e) => (e === now ? { ...now, prefix: w.prefix, label: w.label, models: w.models } : e)));
        changed = true;
        continue;
      }
      const key = randomBytes(24).toString('hex');
      const server = await this.serve({ machineId: w.machineId, remote: w.remote, there: w.there }, had?.port ?? 0);
      const port = (server.address() as net.AddressInfo).port;
      const endpointId = this.deps.saveEndpoint({ label: w.label, baseUrl: `${address(port)}${w.prefix}`, key, models: w.models, format: 'openai' });
      this.keep([...this.entries.filter((e) => entryKey(e) !== entryKey(w)), { machineId: w.machineId, remote: w.remote, endpointId, port, there: w.there, prefix: w.prefix, label: w.label, models: w.models }]);
      changed = true;
    }
    if (changed) await this.deps.look();
  }

  /** The port's key, for Copy Key. */
  key(machineId: string): string {
    const e = this.entries.find((x) => x.machineId === machineId);
    const key = e && this.deps.endpoint(e.endpointId)?.key;
    if (!key) throw new Error('Its models aren’t used here');
    return key;
  }

  /** Use computer `machineId`'s models here (`remote`: which server there, Ollama; a factory: its own runners). → what it added. */
  async useHere(machineId: string, remote = 'ollama'): Promise<ModelsHereView> {
    if (this.isFactory(machineId)) {
      if (this.off.includes(machineId)) this.keep(this.entries, this.off.filter((id) => id !== machineId));
      await this.syncFactories();
      const view = this.list().find((v) => v.machineId === machineId);
      if (!view) throw new Error('That factory has no local model of its own to use here');
      return view;
    }
    const computer = this.deps.computer(machineId);
    if (!computer) throw new Error('That isn’t one of your computers');
    if (!REMOTE_MODELS[remote]) throw new Error(`Beluga can use ${Object.values(REMOTE_MODELS).map((r) => r.label).join(', ')} from a computer for now`);
    const id = { machineId, remote };
    const had = this.entries.find((e) => entryKey(e) === entryKey(id));
    if (had && this.deps.endpoint(had.endpointId) && this.servers.has(entryKey(id))) return this.list().find((v) => entryKey(v) === entryKey(id))!;
    await this.close(entryKey(id));
    const key = randomBytes(24).toString('hex');
    const label = `${computer.name.slice(0, 30)}’s models`;
    // A free port (the one it had, when it had one).
    const server = await this.serve({ machineId, remote }, had?.port ?? 0);
    const port = (server.address() as net.AddressInfo).port;
    const endpointId = this.deps.saveEndpoint({ ...(had && this.deps.endpoint(had.endpointId) ? { id: had.endpointId } : {}), label, baseUrl: address(port), key, models: [] });
    this.keep([...this.entries.filter((e) => entryKey(e) !== entryKey(id)), { machineId, remote, endpointId, port }]);
    await this.deps.look();
    return this.list().find((v) => entryKey(v) === entryKey(id))!;
  }

  /** Stop using its models here: its endpoints go and their ports close (a factory stays off). */
  async stop(machineId: string): Promise<void> {
    if (this.isFactory(machineId) && !this.off.includes(machineId)) this.keep(this.entries, [...this.off, machineId]);
    const gone = this.entries.filter((x) => x.machineId === machineId);
    for (const e of gone) {
      await this.close(entryKey(e));
      if (this.deps.endpoint(e.endpointId)) this.deps.removeEndpoint(e.endpointId);
      this.drop(e);
    }
    if (gone.length) await this.deps.look();
  }

  /** Close every port (the daemon stops); what's used stays for next time. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.servers.keys()].map((id) => this.close(id)));
  }

  private async listen(e: ModelsHereEntry): Promise<void> {
    if (this.servers.has(entryKey(e))) return;
    const server = await this.serve(e, e.port);
    const port = (server.address() as net.AddressInfo).port;
    if (port === e.port) return;
    // Its port was taken: the endpoint follows the new one.
    const endpoint = this.deps.endpoint(e.endpointId);
    this.deps.saveEndpoint({ id: e.endpointId, label: e.label ?? `${this.deps.computer(e.machineId)?.name.slice(0, 30) ?? 'Computer'}’s models`, baseUrl: `${address(port)}${e.prefix ?? ''}`, ...(endpoint?.key ? { key: endpoint.key } : {}) });
    this.keep(this.entries.map((x) => (entryKey(x) === entryKey(e) ? { ...x, port } : x)));
  }

  private async close(key: string): Promise<void> {
    const server = this.servers.get(key);
    this.servers.delete(key);
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private drop(e: ModelsHereEntry): void {
    this.keep(this.entries.filter((x) => entryKey(x) !== entryKey(e)));
  }

  private keep(entries: ModelsHereEntry[], off: string[] = this.off): void {
    this.entries = entries;
    this.off = off;
    mkdirSync(path.dirname(this.deps.file), { recursive: true });
    const tmp = `${this.deps.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(off.length ? { entries, off } : { entries }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.deps.file);
  }

  /** The port here: a request with the key goes to the computer's server, without the key. */
  private async serve(target: Pick<ModelsHereEntry, 'machineId' | 'remote' | 'there'>, port: number): Promise<http.Server> {
    const key = entryKey(target);
    const there = thereOf(target);
    const server = http.createServer((req, res) => void this.carry(key, target.machineId, there, req, res));
    const tryOn = (p: number): Promise<void> =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host: '127.0.0.1', port: p, exclusive: true }, () => {
          server.off('error', reject);
          resolve();
        });
      });
    await tryOn(port).catch((err: NodeJS.ErrnoException) => {
      if (port && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) return tryOn(0);
      throw err;
    });
    this.servers.set(key, server);
    return server;
  }

  private async carry(entry: string, machineId: string, there: number, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const fail = (status: number, message: string): void => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: status === 401 ? 'authentication_error' : 'api_error', message } }));
    };
    const e = this.entries.find((x) => entryKey(x) === entry);
    const want = e && this.deps.endpoint(e.endpointId)?.key;
    if (!want || !sameKey(keyOf(req), want)) return fail(401, 'This port asks for its key (Copy Key in Beluga)');
    const name = this.deps.computer(machineId)?.name ?? 'That computer';
    let stream: Duplex;
    try {
      stream = await this.deps.openPort(machineId, there);
    } catch (err) {
      return fail(502, `${name} can’t be reached: ${err instanceof Error ? err.message : String(err)}`);
    }
    const headers: http.OutgoingHttpHeaders = { host: `127.0.0.1:${there}` };
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && v !== undefined) headers[k] = v;
    // One agent for this one stream (agent: false would make its own, which dials TCP itself).
    const agent = new http.Agent({ keepAlive: false });
    agent.createConnection = () => stream as net.Socket;
    const up = http.request({ method: req.method, path: req.url, headers, agent });
    up.on('response', (answer) => {
      const back: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(answer.headers)) if (!HOP.has(k) && v !== undefined) back[k] = v;
      res.writeHead(answer.statusCode ?? 502, back);
      answer.pipe(res);
    });
    up.on('error', (err) => { this.deps.log?.(`models-here: ${err.message}`); fail(502, `Nothing answers on ${name}’s port ${there}. Is ${REMOTE_MODELS[e.remote]?.label ?? 'its local model'} running there?`); });
    res.on('close', () => {
      up.destroy();
      stream.destroy();
    });
    req.pipe(up);
  }
}

/** One ModelsHere per daemon session (BLG-1532), made when first used. */
const all = new WeakMap<object, ModelsHere>();
export function modelsHere(s: Session): ModelsHere {
  let it = all.get(s);
  if (!it) {
    const machines = needMachines(s);
    it = new ModelsHere({
      file: modelsHereFile(belugaHome()),
      computer: (id) => machines.book.get(id),
      openPort: (id, port) => needForwarder(s).openPort(id, port),
      saveEndpoint: (change) => s.env.saveEndpoint(change),
      removeEndpoint: (id) => s.env.removeEndpoint(id),
      endpoint: (id) => s.env.endpoints().find((e) => e.id === id),
      look: () => s.local.look(),
      // The factories you're in (BLG-1626): their ids in your devices, as each last showed itself.
      factories: () => (s.store.getState().factories ?? []).map((f) => ({ id: deviceId({ device: f.id }), name: f.name, runners: f.runners })),
    });
    all.set(s, it);
  }
  return it;
}

export const modelsHereFile = (belugaDir: string): string => path.join(belugaDir, 'models-here.json');
export const hasModelsHere = (belugaDir: string): boolean => existsSync(modelsHereFile(belugaDir));

/**
 * At daemon start, after your computers are attached: listen again for the models used here before.
 * Never throws and never rejects: a problem here is logged, and the daemon stays up.
 */
export function startModelsHere(s: Session, belugaDir: string, log?: (line: string) => void): void {
  const say = (err: unknown): void => log?.(`models-here: ${err instanceof Error ? err.message : String(err)}`);
  try {
    if (!hasModelsHere(belugaDir)) return;
    modelsHere(s).start().catch(say);
  } catch (err) {
    say(err);
  }
}
