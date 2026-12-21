import type { FactoryView, RunsWith } from '../shared/factory.js';
import { AGENTS, lockLine, maySee, mayWork } from '../shared/factory.js';
import type { FactoryItemView, FactoryQueueView, FactoryRunsWithView, PhoneFactoryView } from './protocol.js';

/**
 * The factories you're in, as your phone shows them under Work (BLG-1543): its mark, its members
 * with their online dots, its chats and worktrees with their owners (others' Claimed ones read-only,
 * others' Private ones never sent), its queue with each item's end state, and what New Task may run
 * with there. Names only: no peer ids, no paths, and none of the admins' settings (the phone has none).
 */

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const AGENT_NAMES = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' } as const;

export function phoneFactories(factories: readonly FactoryView[] | undefined): PhoneFactoryView[] {
  return (factories ?? []).slice(0, 8).map(phoneFactory);
}

function phoneFactory(f: FactoryView): PhoneFactoryView {
  // An older daemon leaves your peer id out: then nothing there is yours (never the factory's own, whose owner is '').
  const me = f.you.peerId ?? '-';
  const admin = f.you.role === 'admin';
  const nameOf = (peer: string): string => (peer === me ? 'You' : (f.members.find((m) => m.peerId === peer)?.name ?? 'The factory'));
  const runsWith = runsWithOf(f);
  return {
    id: f.id,
    name: clip(f.name, 80),
    kind: clip(f.kind, 80),
    icon: clip(f.icon, 40),
    online: f.online,
    admin,
    members: f.members.slice(0, 100).map((m) => ({ name: clip(m.name, 120), online: m.online, admin: m.role === 'admin', ...(m.peerId === me ? { you: true } : {}) })),
    items: f.items
      .filter((i) => maySee(i.owned, me))
      .slice(0, 200)
      .map(
        (i): FactoryItemView => ({
          kind: i.item.kind,
          id: clip(i.item.id, 200),
          title: clip(i.title, 200),
          ...(i.project ? { project: clip(i.project, 200) } : {}),
          owner: clip(nameOf(i.owned.owner), 120),
          mine: i.owned.owner === me,
          access: i.owned.access,
          readOnly: !mayWork(i.owned, me),
          running: i.running,
          ...(i.unattended ? { unattended: true } : {}),
          ...(i.ended ? { ended: i.ended } : {}),
        }),
      ),
    queue: f.queue.slice(0, 100).map(
      (q): FactoryQueueView => ({
        id: q.id,
        what: clip(q.what, 400),
        owner: clip(nameOf(q.owner), 120),
        mine: q.owner === me,
        state: q.state,
        position: q.position,
        at: q.at,
        ...(q.why ? { why: clip(q.why, 400) } : {}),
        runsWith: clip(labelOf(q.runsWith, f), 120),
        ...(q.unattended ? { unattended: true } : {}),
        ...(q.pr ? { pr: q.pr } : {}),
      }),
    ),
    runsWith,
    ...(admin && f.health && f.health.level !== 'ok' ? { health: { level: f.health.level, line: clip(f.health.line, 400) } } : {}),
    ...(lockLine(f.lock) ? { lock: clip(lockLine(f.lock)!, 400) } : {}),
  };
}

/**
 * What New Task may run with there, in the model selector's groups (BLG-1589): each agent under Mine
 * (greyed with why when you aren't signed in there) and under the factory's own subscription or key,
 * then its local models. Never its GitHub sign-in, never another member's.
 */
function runsWithOf(f: FactoryView): FactoryRunsWithView[] {
  const byAgent = AGENTS.flatMap((agent): FactoryRunsWithView[] => {
    const name = AGENT_NAMES[agent];
    const mine: FactoryRunsWithView = { label: `My ${name}`, group: `${name} · Mine`, value: { kind: 'mine', agent }, ...(f.you.signIns.includes(agent) ? {} : { why: clip(`Not signed in on ${f.name}: sign in on your computer`, 200) }) };
    const own = f.runners.flatMap((r): FactoryRunsWithView[] => ((r.kind === 'subscription' || r.kind === 'key') && r.agent === agent ? [{ label: clip(r.label, 120), group: clip(`${name} · ${r.label}`, 120), value: { kind: 'factory', id: r.id } }] : []));
    return [mine, ...own];
  });
  const local = f.runners.flatMap((r): FactoryRunsWithView[] => (r.kind === 'local' ? [{ label: clip(`${r.model} on ${f.name}`, 120), group: clip(`On ${f.name}`, 120), value: { kind: 'local', endpoint: r.endpoint, model: r.model } }] : []));
  return [...byAgent, ...local].slice(0, 16);
}

/** What a piece of work runs with, in words. */
function labelOf(r: RunsWith, f: FactoryView): string {
  if (r.kind === 'mine') return `Its owner’s ${AGENT_NAMES[r.agent]}`;
  if (r.kind === 'local') return `${r.model} on ${f.name}`;
  return f.runners.find((x) => x.id === r.id)?.label ?? 'The factory’s own';
}
