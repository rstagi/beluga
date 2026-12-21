import { describe, expect, it } from 'vitest';
import { agentBadge, agentLabel, agentName, localModelOf, localPlaceOf, localSpeaker, modelName, modelTitle, placeName } from '../src/shared/agent-label.js';
import { namedLocal } from '../src/shared/local-endpoints.js';
import { localRunAgent } from '../src/core/agent-host.js';
import { agentMark } from '../src/shared/agent-marks.js';
import { sessionAppLine } from '../src/core/claude-code/model.js';
import type { AgentRef } from '../src/protocol.js';

const codex: AgentRef = { runtime: 'codex', model: 'gpt-5', label: 'Codex' };
const opus: AgentRef = { runtime: 'claude', model: 'opus', label: 'Claude' };

describe('agentLabel (BLG-435)', () => {
  it('says your own agent, and someone else’s by their name', () => {
    expect(agentLabel(codex, 'kayra', true)).toBe('your Codex');
    expect(agentLabel(codex, 'Kayra', false)).toBe("Kayra's Codex");
    expect(agentLabel(codex, 'kayra', true, { capital: true })).toBe('Your Codex');
    expect(agentLabel(codex, undefined, false)).toBe('Codex');
  });

  it('adds the model when asked, and only when it’s known', () => {
    expect(agentLabel(opus, 'Bob', false, { model: true })).toBe("Bob's Claude (Opus)");
    expect(agentLabel(codex, 'bob', true, { model: true })).toBe('your Codex (GPT-5)');
    expect(agentLabel({ runtime: 'local', label: 'Local' }, 'bob', false, { model: true })).toBe("bob's Local");
  });

  it('an older Mac’s agent (no ref) is Claude', () => {
    expect(agentLabel(undefined, 'bob', false)).toBe("bob's Claude");
    expect(agentName(undefined)).toBe('Claude');
  });

  it('says model ids the way people do', () => {
    expect(modelName('opus')).toBe('Opus');
    expect(modelName('gpt-5')).toBe('GPT-5');
    expect(modelName('claude-sonnet-4-5')).toBe('Sonnet 4.5');
    expect(modelName('claude-opus-4-1-20250805')).toBe('Opus 4.1');
    expect(modelName('qwen3')).toBe('Qwen3');
    // BLG-945: DeepSeek and Kimi, from their own provider or through a router.
    expect(modelName('deepseek/deepseek-chat')).toBe('DeepSeek chat');
    expect(modelName('openrouter/deepseek/deepseek-r1:free')).toBe('DeepSeek R1:free');
    expect(modelName('moonshotai/kimi-k2-0905-preview')).toBe('Kimi K2 preview 0905');
  });
});

describe('agentBadge (BLG-436)', () => {
  it('shows the model, and the runtime only when the name doesn’t say it', () => {
    expect(agentBadge(codex)).toBe('GPT-5');
    expect(agentBadge(opus)).toBe('Opus');
    expect(agentBadge({ runtime: 'codex', model: 'gpt-5', label: 'Helper' })).toBe('Codex · GPT-5');
    expect(agentBadge({ runtime: 'local', label: 'Qwen box' })).toBe('Local model');
  });

  it('adds nothing when there’s nothing to add (an older Mac’s message, or plain Claude)', () => {
    expect(agentBadge(undefined)).toBeUndefined();
    expect(agentBadge({ runtime: 'claude', label: 'Claude' })).toBeUndefined();
  });
});

describe('a run on a local model is named by where it lives and its model, not Claude', () => {
  const macLocal: AgentRef = { runtime: 'local', model: 'lucebox/qwen3.8-flash-next', label: 'Local model' };
  const codexLocal: AgentRef = { runtime: 'codex', model: 'local:lucebox/qwen3-coder', label: 'Codex' };
  const endpoints = [{ id: 'lucebox', label: 'lucebox’s models' }];

  it('finds the model of a Mac endpoint, a factory runner, and Codex or OpenCode on one', () => {
    expect(localModelOf(macLocal)).toBe('qwen3.8-flash-next');
    expect(localModelOf({ runtime: 'local', model: 'qwen3.8-flash-next' })).toBe('qwen3.8-flash-next');
    expect(localModelOf(codexLocal)).toBe('qwen3-coder');
    expect(localModelOf({ runtime: 'opencode', model: 'local:qwen3' })).toBe('qwen3');
  });

  it('says the place and the model, cased as people read it', () => {
    expect(modelTitle('qwen3.8-flash-next')).toBe('Qwen3.8 Flash Next');
    expect(placeName('lucebox’s models')).toBe('Lucebox');
    expect(placeName('Lucebox · qwen3')).toBe('Lucebox');
    expect(localSpeaker('lucebox', 'qwen3.8-flash-next')).toBe('Lucebox · Qwen3.8 Flash Next');
    expect(agentName(namedLocal(macLocal, endpoints))).toBe('Lucebox · Qwen3.8 Flash Next');
    expect(agentName(namedLocal(codexLocal, endpoints))).toBe('Lucebox · Qwen3 Coder');
    expect(localPlaceOf(namedLocal(macLocal, endpoints))).toBe('Lucebox');
    // A factory's own local runner, as its daemon says it.
    expect(agentName(localRunAgent({ runtime: 'local', target: { label: 'GPU', baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen3.8-flash-next', format: 'openai' } }, 'lucebox'))).toBe('Lucebox · Qwen3.8 Flash Next');
  });

  it('with no place known, says the model; the badge says what runs it', () => {
    expect(agentName(macLocal)).toBe('Qwen3.8 Flash Next');
    expect(agentBadge(macLocal)).toBe('via Claude Code');
    expect(agentBadge(codexLocal)).toBe('via Codex');
    expect(agentMark(codexLocal)).toBe('localModel');
  });

  it('keeps a name the owner chose', () => {
    const named: AgentRef = { runtime: 'local', model: 'ollama/qwen3', label: 'Qwen box' };
    expect(namedLocal(named, endpoints)).toBe(named);
    expect(agentName(named)).toBe('Qwen box');
  });

  it('leaves subscription runs as they were', () => {
    expect(agentName(opus)).toBe('Claude');
    expect(agentName(codex)).toBe('Codex');
    expect(namedLocal(codex, endpoints)).toBe(codex);
    expect(agentMark(codex)).toBe('codex');
    expect(localModelOf(opus)).toBeUndefined();
    expect(localModelOf({ runtime: 'opencode', model: 'anthropic/claude-sonnet-4-5' })).toBeUndefined();
  });

  it('the live strip adds a local model to the app, never a Claude or GPT one', () => {
    expect(sessionAppLine({ model: 'qwen3.8-flash-next' })).toBe('Claude Code · Qwen3.8 Flash Next');
    expect(sessionAppLine({ model: 'claude-opus-4-5' })).toBe('Claude Code');
    expect(sessionAppLine({ model: '<synthetic>' })).toBe('Claude Code');
    expect(sessionAppLine({ agent: 'codex', model: 'gpt-5' })).toBe('Codex');
  });
});
