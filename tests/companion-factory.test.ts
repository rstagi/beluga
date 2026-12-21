import { describe, expect, it } from 'vitest';
import { phoneFactories } from '../src/companion/factory-views.js';
import { PhoneFactoryView, WorkView } from '../src/companion/protocol.js';
import { factoryNeeds } from '../src/factory/needs.js';
import { DEMO_FACTORY_PEOPLE, demoFactory } from '../src/machines/demo.js';
import type { FactoryView } from '../src/shared/factory.js';

const NOW = 1_800_000_000_000;

describe('the factory on the phone (BLG-1543)', () => {
  it('shows its members, items and queue by name, read-only where claimed, and fits the protocol', () => {
    const [f] = phoneFactories([demoFactory(NOW)]);
    expect(PhoneFactoryView.parse(f)).toBeTruthy();
    expect(f!.members.map((m) => [m.name, m.online, m.you ?? false])).toEqual([
      ['Ada', true, true],
      ['Theo', true, false],
      ['Mia', false, false],
    ]);
    const addAuth = f!.items.find((i) => i.title === 'add-auth')!;
    expect(addAuth).toMatchObject({ owner: 'Theo', mine: false, access: 'claimed', readOnly: true });
    expect(f!.items.find((i) => i.title === 'webhook-retries')).toMatchObject({ readOnly: false, owner: 'Theo' });
    // Mia let you in to her private one: you see it.
    expect(f!.items.some((i) => i.title === 'pricing-experiment')).toBe(true);
    expect(f!.queue.map((q) => [q.what, q.owner, q.runsWith])).toContainEqual(['Nightly build and tests', 'You', 'qwen3-coder:30b on build-box']);
    // The model selector's groups (BLG-1589): each agent under Mine and the factory's own, then its local models; greyed with why.
    expect(f!.runsWith.map((r) => [r.group, r.why ? 'greyed' : ''])).toEqual([
      ['Claude · Mine', ''],
      ['Claude · build-box’s Claude Max', ''],
      ['Codex · Mine', 'greyed'],
      ['OpenCode · Mine', 'greyed'],
      ['On build-box', ''],
    ]);
    // Names only: no peer id reaches the phone.
    expect(JSON.stringify(f)).not.toContain(DEMO_FACTORY_PEOPLE.theo);
  });

  it('never sends another member’s private item you weren’t let in to', () => {
    const base = demoFactory(NOW);
    const hidden: FactoryView = { ...base, items: base.items.map((i) => (i.title === 'pricing-experiment' ? { ...i, owned: { ...i.owned, letIn: [] } } : i)) };
    const [f] = phoneFactories([hidden]);
    expect(f!.items.some((i) => i.title === 'pricing-experiment')).toBe(false);
  });

  it('sends a member no health line, and a Beluga in no factory nothing at all', () => {
    const base = demoFactory(NOW);
    const sick: FactoryView = { ...base, health: { level: 'warn', line: 'Disk 92% full', at: NOW } };
    expect(phoneFactories([sick])[0]!.health).toEqual({ level: 'warn', line: 'Disk 92% full' });
    expect(phoneFactories([{ ...sick, you: { ...sick.you, role: 'member' } }])[0]!.health).toBeUndefined();
    expect(phoneFactories(undefined)).toEqual([]);
    expect(WorkView.parse({ projects: [] }).factories).toBeUndefined();
  });

  it('puts knocks, join requests, parked questions, news and health in Needs You with their buttons', () => {
    const base = demoFactory(NOW);
    const f: FactoryView = {
      ...base,
      queue: [...base.queue, { id: 'q-9', what: 'Overnight refactor', owner: DEMO_FACTORY_PEOPLE.you, runsWith: { kind: 'mine', agent: 'claude' }, state: 'waiting', position: 0, at: NOW, why: 'Which database should it use?' }],
      news: [{ id: 'n-1', sentinel: 'factory-sentinel-nightly', title: 'Nightly build passed', body: '312 tests passed.', ok: true, at: NOW }],
      health: { level: 'bad', line: 'Disk 97% full', at: NOW },
    };
    const needs = factoryNeeds([f]);
    const knock = needs.find((n) => n.id.startsWith('factory-knock:'))!;
    expect(knock.title).toBe('Mia knocks on add-auth');
    expect(knock.actions.map((a) => [a.label, a.method, a.args[3]])).toEqual([
      ['Allow', 'factory.knock.answer', true],
      ['Not Now', 'factory.knock.answer', false],
    ]);
    expect(needs.find((n) => n.id.startsWith('factory-join:'))!.actions.map((a) => a.label)).toEqual(['Approve', 'Decline']);
    expect(needs.find((n) => n.id.startsWith('factory-parked:'))).toMatchObject({ title: 'Waits for you: Overnight refactor' });
    expect(needs.find((n) => n.id.startsWith('factory-news:'))).toMatchObject({ kind: 'news', title: 'Nightly build passed' });
    expect(needs.find((n) => n.id.startsWith('factory-health:'))).toMatchObject({ title: 'build-box: Disk 97% full' });
    // A member hears no health notice.
    expect(factoryNeeds([{ ...f, you: { ...f.you, role: 'member' } }]).some((n) => n.id.startsWith('factory-health:'))).toBe(false);
  });
});
