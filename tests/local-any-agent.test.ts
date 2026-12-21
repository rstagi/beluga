import http from 'node:http';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LOCAL_KEY_VAR, LOCAL_PROVIDER, agentWire, onLocalAgent } from '../src/agent/runtime/local-any.js';
import type { LocalTarget } from '../src/agent/runtime/local.js';
import { OpenAIBridge } from '../src/agent/runtime/openai-bridge.js';
import { LocalEndpoints } from '../src/core/local-endpoints.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { CLAUDE_CODE_ONLY, localAgentModels, localAgentValue } from '../src/shared/local-endpoints.js';
import { modelSections } from '../src/shared/model-search.js';

const KEY = 'sk-endpoint-secret-0123456789';
const target: LocalTarget = { label: 'build-box’s models', baseUrl: 'http://127.0.0.1:41234', key: KEY, model: 'qwen3-coder', format: 'openai' };
const wire = { baseUrl: 'http://127.0.0.1:5000/r/abc/o/v1', token: 'bridge-token' };
const input = (model: string, extra: Partial<AgentRunInput> = {}): AgentRunInput => ({ prompt: 'hi', model, effort: 'high', onEvent: () => undefined, ...extra }) as unknown as AgentRunInput;
const resolve = (v: string | undefined): LocalTarget | undefined => (v === localAgentValue('build-box-s-mode', 'qwen3-coder') ? target : undefined);

describe('Codex and OpenCode on a local endpoint (BLG-1533)', () => {
  const cleanup: Array<() => unknown> = [];
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
  });

  it('Codex: the run gets its provider, base URL and model by flags, the bridge token by env, and never the endpoint key', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'local-any-'));
    cleanup.push(() => rmSync(home, { recursive: true, force: true }));
    const run = await onLocalAgent('codex', input(localAgentValue('build-box-s-mode', 'qwen3-coder'), { env: { HOME: home } }), resolve, async () => wire);
    expect(run.model).toBe('qwen3-coder');
    expect(run.effort).toBeUndefined();
    const args = run.launchArgs?.codex ?? [];
    expect(args).toEqual([
      '-c',
      `model_providers.${LOCAL_PROVIDER}={ name = "build-box’s models", base_url = "${wire.baseUrl}", env_key = "${LOCAL_KEY_VAR}", wire_api = "responses" }`,
      '-c',
      `model_provider="${LOCAL_PROVIDER}"`,
      '-c',
      'model="qwen3-coder"',
    ]);
    expect(run.env).toMatchObject({ [LOCAL_KEY_VAR]: 'bridge-token' });
    expect(JSON.stringify(run)).not.toContain(KEY);
    // Nothing of the person's own Codex config is written.
    expect(readdirSync(home)).toEqual([]);
  });

  it('OpenCode: the run’s config has the provider over yours, with the bridge token, and the model to pick', async () => {
    const yours = JSON.stringify({ model: 'anthropic/claude-sonnet', provider: { deepseek: { options: { apiKey: '{env:DEEPSEEK}' } } } });
    const run = await onLocalAgent('opencode', input(localAgentValue('build-box-s-mode', 'qwen3-coder'), { env: { OPENCODE_CONFIG_CONTENT: yours } }), resolve, async () => wire);
    expect(run.model).toBe(`${LOCAL_PROVIDER}/qwen3-coder`);
    const config = JSON.parse(run.env!.OPENCODE_CONFIG_CONTENT!) as { provider: Record<string, { npm?: string; options: { baseURL?: string; apiKey: string }; models?: Record<string, unknown> }> };
    expect(config.provider[LOCAL_PROVIDER]).toMatchObject({ npm: '@ai-sdk/openai-compatible', options: { baseURL: wire.baseUrl, apiKey: 'bridge-token' }, models: { 'qwen3-coder': { name: 'qwen3-coder' } } });
    expect(config.provider.deepseek).toEqual({ options: { apiKey: '{env:DEEPSEEK}' } });
    expect(JSON.stringify(run)).not.toContain(KEY);
  });

  it('leaves a run on the tool’s own model as it is, and says when the endpoint is gone', async () => {
    const own = input('gpt-5.5');
    expect(await onLocalAgent('codex', own, resolve, async () => wire)).toBe(own);
    await expect(onLocalAgent('opencode', input(localAgentValue('gone', 'x')), resolve, async () => wire)).rejects.toThrow(/isn't set up/);
  });

  it('the translator passes OpenAI requests through with the endpoint key, and only with its own token', async () => {
    const seen: Array<{ url?: string; auth?: string; body: string }> = [];
    const upstream = http.createServer((req, res) => {
      let body = '';
      req.on('data', (b: Buffer) => (body += b.toString()));
      req.on('end', () => {
        seen.push({ ...(req.url ? { url: req.url } : {}), ...(req.headers.authorization ? { auth: req.headers.authorization } : {}), body });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'r1', output_text: 'pong' }));
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    cleanup.push(() => new Promise<void>((r) => upstream.close(() => r())));
    const bridge = new OpenAIBridge();
    cleanup.push(() => bridge.close());
    const w = await agentWire({ ...target, baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}` }, (t) => bridge.route(t));
    expect(w.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/r\/[0-9a-f]{24}\/o\/v1$/);

    const ok = await fetch(`${w.baseUrl}/responses`, { method: 'POST', headers: { authorization: `Bearer ${w.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'qwen3-coder', input: 'ping' }) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ id: 'r1', output_text: 'pong' });
    expect(seen).toEqual([{ url: '/v1/responses', auth: `Bearer ${KEY}`, body: JSON.stringify({ model: 'qwen3-coder', input: 'ping' }) }]);

    expect((await fetch(`${w.baseUrl}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: '{}' })).status).toBe(401);
    expect(seen).toHaveLength(1);
  });

  it('the picker lists the endpoints under Codex and OpenCode as Local models; one that only speaks Anthropic’s format says Claude Code only', async () => {
    const answers: Record<string, unknown> = {
      'http://ollama.test/v1/models': { object: 'list', data: [{ id: 'qwen3-coder', object: 'model' }] },
      'http://anthropic.test/v1/models': { data: [{ type: 'model', id: 'glm-4.6' }], has_more: false },
    };
    const local = new LocalEndpoints({
      endpoints: () => [
        { id: 'box', label: 'build-box’s models', baseUrl: 'http://ollama.test', models: [] },
        { id: 'glm', label: 'GLM', baseUrl: 'http://anthropic.test', models: [] },
      ],
      fetch: (async (url: string) => new Response(JSON.stringify(answers[url] ?? {}), { status: answers[url] ? 200 : 404 })) as typeof fetch,
    });
    await local.look();
    const rows = localAgentModels(local.choices());
    expect(rows).toEqual([
      { value: 'local:box/qwen3-coder', label: 'Build-box · Qwen3 Coder', description: 'Local models', efforts: [] },
      { value: 'local:glm/glm-4.6', label: 'GLM · GLM 4.6', description: 'Local models', efforts: [], why: CLAUDE_CODE_ONLY },
    ]);
    expect(local.resolve('local:box/qwen3-coder')).toMatchObject({ id: 'box', model: 'qwen3-coder', baseUrl: 'http://ollama.test' });
    // Their own section, after the tool's own models.
    const sections = modelSections([{ value: 'gpt-5.5', label: 'GPT-5.5' }, ...rows], 'codex');
    expect(sections.map((s) => s.label)).toEqual(['', 'Local models']);
  });
});
