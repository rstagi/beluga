import type { NeedsYou, PhoneFactoryView } from '../protocol';

/**
 * build-box, the team's factory, as the demo phone shows it under Work (BLG-1543), and what waits
 * on you there: Mia knocks on your chat, Zoe asks to join (you're an admin). Shaped as
 * src/companion/factory-views.ts and src/factory/needs.ts make them.
 */

export const DEMO_FACTORY_ID = 'fac70000'.repeat(8);
const MIA = 'de30a1c0ffee1002';
const ZOE = 'de30a1c0ffee1003';
const DEPLOYS = 'factory-chat-kayra';

export function demoPhoneFactory(now: number): PhoneFactoryView {
  const min = 60_000;
  return {
    id: DEMO_FACTORY_ID,
    name: 'build-box',
    kind: 'Ubuntu 24.04',
    icon: 'server',
    online: true,
    admin: true,
    members: [
      { name: 'Ada', online: true, admin: true, you: true },
      { name: 'Theo', online: true, admin: true },
      { name: 'Mia', online: false, admin: false },
    ],
    items: [
      { kind: 'chat', id: DEPLOYS, title: 'How do deploys work?', project: 'bob-api', owner: 'You', mine: true, access: 'claimed', readOnly: false, running: false },
      { kind: 'worktree', id: 'wt-fac70000-0001', title: 'webhook-retries', project: 'bob-api', owner: 'Theo', mine: false, access: 'open', readOnly: false, running: true },
      { kind: 'worktree', id: 'wt-fac70000-0002', title: 'add-auth', project: 'bob-api', owner: 'Theo', mine: false, access: 'claimed', readOnly: true, running: true },
      { kind: 'worktree', id: 'wt-fac70000-0005', title: 'tidy-logging', project: 'bob-api', owner: 'You', mine: true, access: 'open', readOnly: false, running: false, unattended: true, ended: { state: 'done', why: 'Opened a draft pull request.' } },
    ],
    queue: [
      { id: 'q-1', what: 'Stripe webhooks retry with backoff', owner: 'Theo', mine: false, state: 'running', position: 0, at: now - 40 * min, runsWith: 'build-box’s Claude Max' },
      { id: 'q-2', what: 'npm test in add-auth', owner: 'Theo', mine: false, state: 'queued', position: 1, at: now - 12 * min, runsWith: 'Its owner’s Claude', why: 'Waits for memory: 2 chats run now' },
      { id: 'q-3', what: 'Nightly build and tests', owner: 'You', mine: true, state: 'queued', position: 2, at: now - 8 * min, runsWith: 'qwen3-coder:30b on build-box' },
      { id: 'q-4', what: 'tidy-logging overnight', owner: 'You', mine: true, state: 'done', position: 0, at: now - 9 * 60 * min, runsWith: 'qwen3-coder:30b on build-box', unattended: true, pr: 'https://github.com/bob/bob-api/pull/88' },
      { id: 'q-5', what: 'Migrate the users table', owner: 'Mia', mine: false, state: 'stuck', position: 0, at: now - 7 * 60 * min, runsWith: 'Its owner’s Codex', unattended: true, why: 'The tests need a database it can’t reach.' },
    ],
    runsWith: [
      { label: 'My Claude', group: 'Claude · Mine', value: { kind: 'mine', agent: 'claude' } },
      { label: 'build-box’s Claude Max', group: 'Claude · build-box’s Claude Max', value: { kind: 'factory', id: 'runner-claude' } },
      { label: 'My Codex', group: 'Codex · Mine', why: 'Not signed in on build-box: sign in on your Mac', value: { kind: 'mine', agent: 'codex' } },
      { label: 'qwen3-coder:30b on build-box', group: 'On build-box', value: { kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b' } },
    ],
  };
}

export function demoFactoryNeeds(now: number): NeedsYou[] {
  const f = DEMO_FACTORY_ID;
  const item = { kind: 'chat', id: DEPLOYS };
  return [
    {
      id: `factory-knock:${f.slice(0, 16)}:${DEPLOYS}:${MIA}`,
      kind: 'request',
      title: 'Mia knocks on How do deploys work?',
      detail: 'On build-box. Allow lets them work on it with you.',
      from: 'Mia',
      askedAt: now - 5 * 60_000,
      actions: [
        { label: 'Allow', tone: 'main', method: 'factory.knock.answer', args: [f, item, MIA, true] },
        { label: 'Not Now', tone: 'danger', method: 'factory.knock.answer', args: [f, item, MIA, false] },
      ],
    },
    {
      id: `factory-join:${f.slice(0, 16)}:${ZOE}`,
      kind: 'request',
      title: 'Zoe asks to join build-box',
      detail: 'Approve makes them a member: they see and work on its open chats and worktrees.',
      from: 'Zoe',
      askedAt: now - 20 * 60_000,
      actions: [
        { label: 'Approve', tone: 'main', method: 'factory.requests.approve', args: [f, ZOE] },
        { label: 'Decline', tone: 'danger', method: 'factory.requests.decline', args: [f, ZOE] },
      ],
    },
  ];
}
