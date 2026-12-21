import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Endpoint } from '../../src/core/env-vars.js';
import { LocalEndpoints } from '../../src/core/local-endpoints.js';
import { claudeBinary } from '../../src/agent/runtime/claude/status.js';
import { endpointEnv } from '../../src/agent/runtime/local.js';
import { ModelsHere } from '../../src/machines/models-here.js';
import { endpointIdFor, localModelValue, localModels } from '../../src/shared/local-endpoints.js';
import { cleanup, paired, runCleanup, startTestnet, stopTestnet } from './real-pair.js';
import { localSpeaker } from '../../src/shared/agent-label.js';

/**
 * A computer's Ollama on this Mac, for real (BLG-1532): a headless Beluga paired with the real CLI,
 * Ollama on its 127.0.0.1:11434 only, Use Its Models Here, its models in the picker, and Claude Code
 * answering from one. It needs Ollama with a model pulled, so it runs in Docker only
 * (scripts/linux-test.sh --models), with MODELS_REAL_TEST=1 and OLLAMA_TEST_MODEL.
 */

const real = process.env.MODELS_REAL_TEST === '1';
const MODEL = process.env.OLLAMA_TEST_MODEL ?? 'qwen2.5:0.5b';

beforeAll(async () => {
  if (real) await startTestnet();
}, 30_000);
afterAll(stopTestnet);
afterEach(runCleanup);

/** env.json's endpoints, kept in memory as EnvVars keeps them. */
function endpointBook() {
  let list: Endpoint[] = [];
  return {
    list: () => list,
    save: (c: { id?: string; label: string; baseUrl: string; key?: string; models?: readonly string[] }): string => {
      const id = c.id ?? endpointIdFor(c.label, list.map((e) => e.id));
      const was = list.find((e) => e.id === id);
      const next: Endpoint = { id, label: c.label, baseUrl: c.baseUrl, models: [...(c.models ?? was?.models ?? [])], ...((c.key ?? was?.key) ? { key: c.key ?? was?.key } : {}) };
      list = [...list.filter((e) => e.id !== id), next];
      return id;
    },
    remove: (id: string) => void (list = list.filter((e) => e.id !== id)),
  };
}

describe.skipIf(!real)('a computer’s models on this Mac, for real', () => {
  it('Use Its Models Here lists its Ollama models here, Claude Code answers from one, and off removes it', async () => {
    const { mac, added } = await paired('linux-box');
    const book = endpointBook();
    const local = new LocalEndpoints({ endpoints: () => book.list(), timeoutMs: 20_000 });
    const models = new ModelsHere({
      file: path.join(mkdtempSync(path.join(os.tmpdir(), 'models-here-')), 'models-here.json'),
      computer: (id) => mac.machines.book.get(id),
      openPort: (id, port) => mac.forwarder.openPort(id, port),
      saveEndpoint: book.save,
      removeEndpoint: book.remove,
      endpoint: (id) => book.list().find((e) => e.id === id),
      look: () => local.look(),
    });
    cleanup.push(() => models.closeAll());

    const view = await models.useHere(added.id);
    const choice = local.choices().find((c) => c.id === view.endpointId);
    expect(choice).toMatchObject({ label: 'linux-box’s models', reachable: true });
    expect(choice?.found).toContain(MODEL);
    // The Local model rows of the picker, which thread_status lists too.
    const value = localModelValue(view.endpointId, MODEL);
    expect(localModels(local.choices()).find((r) => r.value === value)).toMatchObject({ label: localSpeaker('linux-box’s models', MODEL) });
    expect(localModels(local.choices()).find((r) => r.value === value)?.why).toBeUndefined();

    // Without the key, the port says no.
    expect((await fetch(`${view.address}/api/tags`)).status).toBe(401);

    // A chat on this Mac set to it: Claude Code, with a run's env for that endpoint.
    const target = local.resolve(value)!;
    const configDir = mkdtempSync(path.join(os.tmpdir(), 'claude-endpoint-'));
    const bin = claudeBinary();
    expect(bin).toBeTruthy();
    const answer = await new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const p = spawn(bin!, ['-p', 'Reply with the single word: pong', '--max-turns', '1', '--tools', ''], { env: { ...process.env, ...endpointEnv(target, configDir) }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      p.stdout.on('data', (d: Buffer) => void (out += d.toString()));
      p.stderr.on('data', (d: Buffer) => void (err += d.toString()));
      p.once('exit', (code) => resolve({ code, out, err }));
    });
    process.stdout.write(`Claude Code on ${value} answered: ${JSON.stringify(answer.out.trim())}\n`);
    // Claude Code warns about a model it doesn't know on stderr; the answer is what counts.
    expect({ code: answer.code, err: answer.err.split('\n').filter((l) => /error/i.test(l) && !/unrecognized_model/.test(l)) }).toEqual({ code: 0, err: [] });
    expect(answer.out.trim().length).toBeGreaterThan(0);

    // Off: the endpoint goes and the port closes.
    await models.stop(added.id);
    expect(local.choices().some((c) => c.id === view.endpointId)).toBe(false);
    await expect(fetch(`${view.address}/api/tags`)).rejects.toThrow();
  }, 600_000);
});
