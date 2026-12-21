import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Endpoint } from '../../src/core/env-vars.js';
import { LocalEndpoints } from '../../src/core/local-endpoints.js';
import { onLocalAgent } from '../../src/agent/runtime/local-any.js';
import type { AgentRunInput } from '../../src/agent/types.js';
import { ModelsHere } from '../../src/machines/models-here.js';
import { endpointIdFor, localAgentModels, localAgentValue } from '../../src/shared/local-endpoints.js';
import { cleanup, paired, runCleanup, startTestnet, stopTestnet } from './real-pair.js';
import { localSpeaker } from '../../src/shared/agent-label.js';

/**
 * Codex and OpenCode on a computer's Ollama, for real (BLG-1533): a paired computer's models used
 * here (BLG-1532), picked under Codex and OpenCode, and each tool, run with the flags and variables
 * Beluga gives that run, answering through the translator. Docker only (scripts/linux-test.sh
 * --models with LOCAL_AGENTS=1, which installs both), with LOCAL_AGENTS_REAL_TEST=1.
 */

const real = process.env.LOCAL_AGENTS_REAL_TEST === '1';
const MODEL = process.env.OLLAMA_TEST_MODEL ?? 'qwen2.5:0.5b';

beforeAll(async () => {
  if (real) await startTestnet();
}, 30_000);
afterAll(stopTestnet);
afterEach(runCleanup);

const exec = (cmd: string, args: string[], env: Record<string, string | undefined>, cwd: string): Promise<{ code: number | null; out: string; err: string }> =>
  new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: Buffer) => void (out += d.toString()));
    p.stderr.on('data', (d: Buffer) => void (err += d.toString()));
    p.once('exit', (code) => resolve({ code, out, err }));
  });

describe.skipIf(!real)('Codex and OpenCode on a computer’s Ollama, for real', () => {
  it('both answer from the model picked under them, through Beluga', async () => {
    const { mac, added } = await paired('linux-box');
    let list: Endpoint[] = [];
    const local = new LocalEndpoints({ endpoints: () => list, timeoutMs: 20_000 });
    const models = new ModelsHere({
      file: path.join(mkdtempSync(path.join(os.tmpdir(), 'models-here-')), 'models-here.json'),
      computer: (id) => mac.machines.book.get(id),
      openPort: (id, port) => mac.forwarder.openPort(id, port),
      saveEndpoint: (c) => {
        const id = c.id ?? endpointIdFor(c.label, list.map((e) => e.id));
        list = [...list.filter((e) => e.id !== id), { id, label: c.label, baseUrl: c.baseUrl, models: [], ...(c.key ? { key: c.key } : {}) }];
        return id;
      },
      removeEndpoint: (id) => void (list = list.filter((e) => e.id !== id)),
      endpoint: (id) => list.find((e) => e.id === id),
      look: () => local.look(),
    });
    cleanup.push(() => models.closeAll());
    const view = await models.useHere(added.id);
    const value = localAgentValue(view.endpointId, MODEL);
    // Under Codex and OpenCode, Local models: its Ollama speaks OpenAI's format, so it can be picked.
    expect(localAgentModels(local.choices()).find((r) => r.value === value)).toMatchObject({ label: localSpeaker('linux-box’s models', MODEL), description: 'Local models' });
    expect(localAgentModels(local.choices()).find((r) => r.value === value)?.why).toBeUndefined();

    const cwd = mkdtempSync(path.join(os.tmpdir(), 'local-agent-'));
    const ask = 'Reply with the single word: pong';
    const run = (runtime: string): Promise<AgentRunInput> => onLocalAgent(runtime, { prompt: ask, model: value, onEvent: () => undefined } as unknown as AgentRunInput, (v) => local.resolve(v));

    const codex = await run('codex');
    const c = await exec('codex', ['exec', ...(codex.launchArgs?.codex ?? []), '--skip-git-repo-check', '--sandbox', 'read-only', ask], { ...process.env, ...codex.env }, cwd);
    process.stdout.write(`Codex on ${value}: exit ${c.code}, answered ${JSON.stringify(c.out.trim().split('\n').at(-1))}\n${c.code === 0 ? '' : c.err.slice(-2000)}\n`);

    const opencode = await run('opencode');
    const o = await exec('opencode', ['run', '-m', opencode.model!, ask], { ...process.env, ...opencode.env }, cwd);
    process.stdout.write(`OpenCode on ${value}: exit ${o.code}, answered ${JSON.stringify(o.out.trim().split('\n').at(-1))}\n${o.code === 0 ? '' : o.err.slice(-2000)}\n`);

    expect({ codex: c.code, opencode: o.code }).toEqual({ codex: 0, opencode: 0 });
    expect(c.out.trim().length).toBeGreaterThan(0);
    expect(o.out.trim().length).toBeGreaterThan(0);
  }, 900_000);
});
