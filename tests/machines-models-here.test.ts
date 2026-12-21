import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ModelsHere, type ModelsHereDeps } from '../src/machines/models-here.js';

const BOX = '0123456789abcdef';

describe('a computer’s models on this Mac (BLG-1532)', () => {
  const cleanup: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
  });

  async function setup() {
    // "Ollama" on the computer: lists its models, and says what headers reached it.
    const seen: http.IncomingHttpHeaders[] = [];
    const ollama = http.createServer((req, res) => {
      seen.push(req.headers);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url === '/v1/models' ? { data: [{ id: 'qwen3:0.6b' }] } : { ok: true }));
    });
    await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
    cleanup.push(() => new Promise<void>((r) => ollama.close(() => r())));
    const ollamaPort = (ollama.address() as net.AddressInfo).port;
    const dir = mkdtempSync(path.join(os.tmpdir(), 'models-here-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const endpoints = new Map<string, { id: string; label: string; baseUrl: string; key?: string }>();
    let online = true;
    const opened: number[] = [];
    const deps: ModelsHereDeps = {
      file: path.join(dir, 'models-here.json'),
      computer: (id) => (id === BOX ? { name: 'build-box' } : undefined),
      openPort: async (_id, port) => {
        if (!online) throw new Error('build-box isn’t connected right now');
        opened.push(port);
        return net.connect(ollamaPort, '127.0.0.1');
      },
      saveEndpoint: (c) => {
        const id = c.id ?? 'build-box-s-mode';
        endpoints.set(id, { id, label: c.label, baseUrl: c.baseUrl, ...(c.key ? { key: c.key } : {}) });
        return id;
      },
      removeEndpoint: (id) => void endpoints.delete(id),
      endpoint: (id) => endpoints.get(id),
      look: async () => undefined,
    };
    return { deps, endpoints, seen, opened, offline: () => (online = false) };
  }

  const get = (url: string, key?: string): Promise<{ status: number; body: string }> =>
    fetch(url, key ? { headers: { authorization: `Bearer ${key}` } } : {}).then(async (r) => ({ status: r.status, body: await r.text() }));

  it('adds an endpoint named after the computer, asks for its key, and carries requests to its Ollama without the key', async () => {
    const { deps, endpoints, seen, opened } = await setup();
    const models = new ModelsHere(deps);
    cleanup.push(() => models.closeAll());
    const view = await models.useHere(BOX);
    expect(view).toMatchObject({ machineId: BOX, name: 'build-box', remote: 'ollama' });
    const endpoint = endpoints.get(view.endpointId)!;
    expect(endpoint).toMatchObject({ label: 'build-box’s models', baseUrl: view.address });
    expect(endpoint.key).toMatch(/^[0-9a-f]{48}$/);
    expect(models.key(BOX)).toBe(endpoint.key);

    expect((await get(`${view.address}/v1/models`)).status).toBe(401);
    expect((await get(`${view.address}/v1/models`, 'wrong')).status).toBe(401);
    expect(seen).toHaveLength(0);
    const ok = await get(`${view.address}/v1/models`, endpoint.key);
    expect(ok).toEqual({ status: 200, body: JSON.stringify({ data: [{ id: 'qwen3:0.6b' }] }) });
    expect(opened).toEqual([11434]);
    expect(seen[0]?.authorization).toBeUndefined();
    expect(seen[0]?.['x-api-key']).toBeUndefined();
  });

  it('keeps its port across a restart, and turning it off removes the endpoint and closes the port', async () => {
    const { deps, endpoints } = await setup();
    const first = new ModelsHere(deps);
    const view = await first.useHere(BOX);
    await first.closeAll();

    const again = new ModelsHere(deps);
    cleanup.push(() => again.closeAll());
    await again.start();
    expect(again.list()).toEqual([view]);
    const key = endpoints.get(view.endpointId)!.key!;
    expect((await get(`${view.address}/v1/models`, key)).status).toBe(200);

    await again.stop(BOX);
    expect(endpoints.size).toBe(0);
    expect(again.list()).toEqual([]);
    await expect(get(`${view.address}/v1/models`, key)).rejects.toThrow();
  });

  it('says the computer can’t be reached while it’s offline', async () => {
    const { deps, endpoints, offline } = await setup();
    const models = new ModelsHere(deps);
    cleanup.push(() => models.closeAll());
    const view = await models.useHere(BOX);
    offline();
    const r = await get(`${view.address}/v1/models`, endpoints.get(view.endpointId)!.key);
    expect(r.status).toBe(502);
    expect(r.body).toMatch(/build-box can’t be reached/);
  });
});

describe('a factory’s local models on this Mac (BLG-1626)', () => {
  const FACTORY = 'fedcba9876543210';
  const cleanup: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
  });

  async function setup() {
    // A llama.cpp-style server on the factory: OpenAI's list under /v1.
    const paths: string[] = [];
    const llama = http.createServer((req, res) => {
      paths.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'qwen3.8-flash-next' }] }));
    });
    await new Promise<void>((r) => llama.listen(0, '127.0.0.1', () => r()));
    cleanup.push(() => new Promise<void>((r) => llama.close(() => r())));
    const dir = mkdtempSync(path.join(os.tmpdir(), 'models-here-f-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const endpoints = new Map<string, { id: string; label: string; baseUrl: string; key?: string; models?: readonly string[]; format?: string }>();
    const opened: number[] = [];
    let n = 0;
    let runners = [{ id: 'local-1', kind: 'local' as const, endpoint: 'http://127.0.0.1:8080/v1', model: 'qwen3.8-flash-next', label: 'qwen3.8-flash-next on this factory' }];
    const deps: ModelsHereDeps = {
      file: path.join(dir, 'models-here.json'),
      computer: (id) => (id === FACTORY ? { name: 'lucebox' } : undefined),
      openPort: async (_id, port) => {
        opened.push(port);
        return net.connect((llama.address() as net.AddressInfo).port, '127.0.0.1');
      },
      saveEndpoint: (c) => {
        const id = c.id ?? `ep-${++n}`;
        const before = endpoints.get(id);
        endpoints.set(id, { id, label: c.label, baseUrl: c.baseUrl, ...((c.key ?? before?.key) ? { key: c.key ?? before?.key } : {}), models: c.models ?? before?.models ?? [], ...(c.format ? { format: c.format } : {}) });
        return id;
      },
      removeEndpoint: (id) => void endpoints.delete(id),
      endpoint: (id) => endpoints.get(id),
      look: async () => undefined,
      factories: () => [{ id: FACTORY, name: 'lucebox', runners }],
    };
    return { deps, endpoints, opened, paths, setRunners: (r: typeof runners) => (runners = r) };
  }

  it('adds an OpenAI endpoint named for the factory with its model, and carries requests to the runner’s port with its path', async () => {
    const { deps, endpoints, opened, paths } = await setup();
    const models = new ModelsHere(deps);
    cleanup.push(() => models.closeAll());
    await models.syncFactories();
    const [view] = models.list();
    expect(view).toMatchObject({ machineId: FACTORY, remote: 'port:8080', name: 'lucebox' });
    const endpoint = endpoints.get(view!.endpointId)!;
    expect(endpoint).toMatchObject({ label: 'lucebox’s models', models: ['qwen3.8-flash-next'], format: 'openai' });
    expect(endpoint.baseUrl).toBe(`http://127.0.0.1:${view!.port}/v1`);
    expect(view!.address).toBe(endpoint.baseUrl);
    const r = await fetch(`${endpoint.baseUrl}/models`, { headers: { authorization: `Bearer ${endpoint.key}` } });
    expect(r.status).toBe(200);
    expect(opened).toEqual([8080]);
    expect(paths).toEqual(['/v1/models']);
    // Again (every refresh): nothing new.
    await models.syncFactories();
    expect(endpoints.size).toBe(1);
  });

  it('stays off once turned off, comes back on, and goes when the runner does', async () => {
    const { deps, endpoints, setRunners } = await setup();
    const models = new ModelsHere(deps);
    cleanup.push(() => models.closeAll());
    await models.syncFactories();
    expect(endpoints.size).toBe(1);
    await models.stop(FACTORY);
    expect(endpoints.size).toBe(0);
    const again = new ModelsHere(deps);
    cleanup.push(() => again.closeAll());
    await again.start();
    expect(again.list()).toEqual([]);
    const view = await again.useHere(FACTORY, 'factory');
    expect(view.remote).toBe('port:8080');
    expect(endpoints.size).toBe(1);
    setRunners([]);
    await again.syncFactories();
    expect(endpoints.size).toBe(0);
    expect(again.list()).toEqual([]);
  });
});

describe('models here at daemon start (crash loop on factory members)', () => {
  it('never throws when it runs before your computers are attached, and says why in the log', async () => {
    const { startModelsHere } = await import('../src/machines/models-here.js');
    const { writeFileSync } = await import('node:fs');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'models-here-start-'));
    try {
      writeFileSync(path.join(dir, 'models-here.json'), JSON.stringify({ entries: [] }));
      const lines: string[] = [];
      const session = {} as Parameters<typeof startModelsHere>[0];
      expect(() => startModelsHere(session, dir, (l) => lines.push(l))).not.toThrow();
      expect(lines.join('\n')).toMatch(/models-here: Your computers aren't running here yet/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does nothing without a models-here file', async () => {
    const { startModelsHere } = await import('../src/machines/models-here.js');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'models-here-start-'));
    try {
      const lines: string[] = [];
      startModelsHere({} as Parameters<typeof startModelsHere>[0], dir, (l) => lines.push(l));
      expect(lines).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
