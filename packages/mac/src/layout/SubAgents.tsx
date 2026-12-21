import { type CSSProperties, useCallback, useMemo } from 'react';
import type { AgentOrigin, CcSession } from '@beluga/core/claude-code/model.js';
import type { Project, Workspace } from '@beluga/workspaces/types.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { Icon } from '../components/Icon.js';
import { type ActionItem, ActionsContext } from '../components/SpecMenu.js';
import { Dot, cx } from '../components/ui.js';
import { type Actions, useActions } from '../lib/actions.js';
import { toast, useApi, useApp, useBeluga, useUi } from '../lib/beluga.js';
import { showUndo } from '../lib/undo.js';
import { agentElapsed, agentLabel, openActivity, typeLabel } from '../claude-code/cc-model.js';
import { type Residue, type SubAgent, agentResidue, agentTitle, cappedAgents, isAgentWorktree, modelLabel, subAgentsSummary, subAgentsUnder } from '../claude-code/subagents-model.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { useNow } from '../chat/Items.js';
import { agoText } from '../views/project/home-model.js';
import { THREAD_WORDS, type ThreadFamilyRow, agentFamilyRow, isThreadWorking, panelRows, threadFamilyView } from '../threads/threads-model.js';
import { FamilyEnd, FamilyMark, FamilyTitle } from '../threads/FamilyRow.js';
import { sameDeep } from '../lib/stable.js';
import { Row } from './sidebar-parts.js';
import { WorkspaceRow, type WorkspaceFold } from './workspace-row.js';
import s from './subagents.module.css';

/**
 * Sub-agents in the sidebar: Claude's helpers, not your work. They sit under the conversation
 * that started them (a small robot, quieter than a worktree) only while they run, in the order
 * they started; a done one leaves the sidebar (unless it is the one you have open) and stays in
 * the info bar's panel of its chat. The newest few show, earlier ones behind "N earlier", and they fold away under the worktree's own row, by the arrow in its gutter (like
 * a folder in Finder; remembered per worktree): project → plans → worktrees → sub-agents. Their own worktrees aren't listed as worktrees: they open as the
 * agent. A sub-agent shows only under what started it, and only while Beluga follows it: old
 * agent worktrees with nothing to tie them to aren't listed (the Worktrees page has them). A
 * project's main folder has no row of its own: its sub-agents gather behind one "Agents" row.
 */

/** How many of a conversation's sub-agents show before "N more". */
const SHOWN = 3;

/** The watched sessions, as the state has them (one array: no new one each render). */
export const useCcSessions = (): readonly CcSession[] => useApp((st) => st.claudeCode.sessions);

/** Who started each sub-agent worktree still on disk (from Claude Code's files). */
export const useAgentOrigins = (): readonly AgentOrigin[] => useApp((st) => st.claudeCode.origins);

/** Open a sub-agent: its worktree (with Changes, Files and Scratch beside it) when it has one, else its live page. */
export function openSubAgent(client: SocketClient, actions: Actions, s: SubAgent): void {
  const path = s.agent.worktree?.path;
  const ws = path ? client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.path === path && !w.archived) : undefined;
  if (ws) actions.run({ type: 'open_ws', id: ws.id });
  else openActivity(client, s.session.id, s.agent.id);
}

function useSelectedAgent(): { ws?: string; agent?: string } {
  const view = useApp((st) => st.view);
  if (view.kind === 'workspace') return { ws: view.id };
  if (view.kind === 'claude_code' && view.agent) return { agent: view.agent };
  return {};
}

/** Whether a sub-agent earns a sidebar row: it runs, or it is the one you have open. */
function useSidebarAgent(): (sub: SubAgent) => boolean {
  const selected = useSelectedAgent();
  const projects = useApp((st) => st.projects);
  return useCallback(
    (sub: SubAgent) => {
      if (sub.agent.status === 'running' || selected.agent === sub.agent.id) return true;
      const path = sub.agent.worktree?.path;
      return Boolean(path && selected.ws && projects.some((p) => p.workspaces.some((w) => w.id === selected.ws && w.path === path)));
    },
    [selected.agent, selected.ws, projects],
  );
}

function AgentMark({ status }: { status: SubAgent['agent']['status'] }) {
  // One width running or done: the row's name doesn't shift when its agent finishes.
  return <span className={s.markBox}>{status === 'running' ? <Dot tone="subagent" live /> : <Icon name={status === 'failed' ? 'x' : status === 'finished' ? 'check' : status === 'idle' ? 'clock' : 'stop'} size={10} className={cx(s.mark, status === 'failed' && s.markFailed)} />}</span>;
}

function AgentRow({ s: sub, indent, worktree, residue, menu }: { s: SubAgent; indent: number; worktree?: Workspace; residue?: Residue; menu?: readonly ActionItem[] }) {
  const { client } = useBeluga();
  const actions = useActions();
  const selected = useSelectedAgent();
  const now = useNow(sub.agent.status === 'running');
  const a = sub.agent;
  const on = selected.agent === a.id || (worktree !== undefined && selected.ws === worktree.id);
  // Finished a while ago: when, and who started it (Beluga no longer follows it live).
  const facts = sub.past ? [typeLabel(a.type), `Finished ${agoText(a.lastAt, now)}`, `started by “${sub.session.title}”`].join(' · ') : [typeLabel(a.type), modelLabel(a.model), agentLabel(a), agentElapsed(a, now)].filter(Boolean).join(' · ');
  // Done: what it left behind, plainly (running: how it's doing).
  const left = residue && a.status !== 'running' && residue.short ? residue : undefined;
  const row = (
    <Row
      data-subagent={a.id}
      indent={indent}
      selected={on}
      className={cx(s.row, a.status !== 'running' && s.quiet)}
      icon={<Icon name="bot" size={13} className={s.bot} />}
      aria-label={`Sub-agent ${agentTitle(a)}, ${agentLabel(a)}${left ? `, ${left.short}` : ''}`}
      label={<span className={s.label}>{agentTitle(a)}</span>}
      detail={`Sub-agent: ${agentTitle(a)} · ${facts}${a.worktree ? ' · in its own worktree' : ''}${left ? `\n${left.long}` : ''}`}
      onClick={() => openSubAgent(client, actions, sub)}
      trailing={left ? <span className={cx(s.left, left.kind === 'some' && s.leftSome)}>{left.short}</span> : <AgentMark status={a.status} />}
    />
  );
  return menu ? <ActionsContext items={menu}>{row}</ActionsContext> : row;
}

/**
 * A native sub-agent under its chat with threads on: the row a child thread has (threads/FamilyRow.tsx),
 * with its parent's harness and a quiet "sub-agent" word. No Stop: it runs inside its parent's session.
 */
function FamilyAgentRow({ sub, parent, indent, worktree }: { sub: SubAgent; parent: Workspace; indent: number; worktree?: Workspace }) {
  const { client } = useBeluga();
  const actions = useActions();
  const selected = useSelectedAgent();
  const row = useApp((st) => agentFamilyRow(st, parent, sub), sameDeep);
  const now = useNow(row.state === 'running');
  const on = selected.agent === sub.agent.id || (worktree !== undefined && selected.ws === worktree.id);
  const word = THREAD_WORDS[row.state];
  return (
    <Row
      data-subagent={sub.agent.id}
      indent={indent}
      selected={on}
      className={s.row}
      icon={<FamilyMark row={row} />}
      aria-label={`Sub-agent ${row.title}, ${word}`}
      label={<FamilyTitle row={row} />}
      detail={[`Sub-agent: ${row.title}`, row.agent, row.model, word].filter(Boolean).join(' · ')}
      onClick={() => openSubAgent(client, actions, sub)}
      trailing={<FamilyEnd row={row} now={now} />}
    />
  );
}

/** A worktree's sub-agents (the ones it started), and whether they're folded under its row. */
function useSubAgentFold(ws: Workspace): { list: SubAgent[]; folded: boolean; toggle: () => void } {
  const sessions = useCcSessions();
  const origins = useAgentOrigins();
  const prefs = usePrefs();
  const key = `subagents:${ws.id}`;
  const list = useMemo(() => subAgentsUnder(sessions, ws.id, origins), [sessions, ws.id, origins]);
  const folded = prefs.folded.includes(key);
  const toggle = useCallback(() => setPrefs({ folded: folded ? prefs.folded.filter((f) => f !== key) : [...prefs.folded, key] }), [folded, prefs.folded, key]);
  return { list, folded, toggle };
}

/** How many finished threads stay under their chat in the sidebar; the rest are in the Threads panel. */
const FINISHED_IN_SIDEBAR = 2;

/**
 * A worktree or chat in the sidebar with what it started under it: its row carries the arrow that
 * folds them (and ← → do too), so there's no extra row saying how many there are. With threads on,
 * its threads are here too, with its sub-agents, drawn as the Threads panel draws them: working and
 * waiting ones first, then the last few finished. A thread has no row of its own anywhere else.
 * `tall`: its own row in two lines, as in Chats.
 */
export function WorkspaceWithAgents({ ws, indent, tall }: { ws: Workspace; indent: number; tall?: boolean }) {
  const { list, folded, toggle } = useSubAgentFold(ws);
  const family = useApp((st) => threadFamilyView(st, ws, list)?.rows, sameDeep);
  // Two components, so the hooks of each stay the same while a chat gets its first thread.
  if (family?.length) return <WorkspaceWithFamily ws={ws} indent={indent} tall={tall} rows={family} list={list} folded={folded} toggle={toggle} />;
  return <WorkspaceWithSubAgents ws={ws} indent={indent} tall={tall} list={list} folded={folded} toggle={toggle} />;
}

function WorkspaceWithSubAgents({ ws, indent, tall, list: all, folded, toggle }: { ws: Workspace; indent: number; tall: boolean | undefined; list: SubAgent[]; folded: boolean; toggle: () => void }) {
  // Done ones leave the sidebar: the info bar's panel of this chat has them.
  const inSidebar = useSidebarAgent();
  const list = useMemo(() => all.filter(inSidebar), [all, inSidebar]);
  const count = list.length;
  const running = list.filter((a) => a.agent.status === 'running').length;
  const fold = useMemo<WorkspaceFold | undefined>(() => (count ? { open: !folded, count, running, summary: subAgentsSummary(list), toggle } : undefined), [count, folded, running, list, toggle]);
  return (
    <>
      <WorkspaceRow ws={ws} indent={indent} tall={tall} {...(fold ? { fold } : {})} />
      {count && !folded ? <FoldedRows ws={ws} list={list} indent={indent + 1} /> : null}
    </>
  );
}

function WorkspaceWithFamily({ ws, indent, tall, rows, list, folded, toggle }: { ws: Workspace; indent: number; tall: boolean | undefined; rows: readonly ThreadFamilyRow[]; list: readonly SubAgent[]; folded: boolean; toggle: () => void }) {
  const { client } = useBeluga();
  const actions = useActions();
  const selected = useSelectedAgent();
  const inSidebar = useSidebarAgent();
  const isOn = (r: ThreadFamilyRow): boolean => (r.kind === 'agent' ? selected.agent === r.id : selected.ws === r.id);
  // A done sub-agent leaves the sidebar (the info bar's Threads panel has it); a thread stays a while.
  const agentKept = (r: ThreadFamilyRow): boolean => isThreadWorking(r.state) || list.some((a) => a.agent.id === r.id && inSidebar(a));
  const kept = rows.filter((r) => (r.kind === 'thread' ? true : agentKept(r)));
  const capped = panelRows(kept, FINISHED_IN_SIDEBAR, false).shown;
  // The thread you're in always has its row, also when it finished a while ago.
  const shown = capped.concat(kept.filter((r) => !capped.includes(r) && isOn(r)));
  const running = kept.filter((r) => isThreadWorking(r.state)).length;
  const threads = kept.filter((r) => r.kind === 'thread').length;
  const summary = [threads ? `${threads} thread${threads === 1 ? '' : 's'}` : '', kept.length - threads ? `${kept.length - threads} sub-agent${kept.length - threads === 1 ? '' : 's'}` : '', running ? `${running} working` : ''].filter(Boolean).join(' · ');
  if (!kept.length) return <WorkspaceRow ws={ws} indent={indent} tall={tall} />;
  const fold: WorkspaceFold = { open: !folded, count: kept.length, running, summary, toggle, shows: shown.filter((r) => r.kind === 'thread').map((r) => r.id) };
  const open = (row: ThreadFamilyRow): void => {
    const sub = row.kind === 'agent' ? list.find((a) => a.agent.id === row.id) : undefined;
    if (sub) openSubAgent(client, actions, sub);
    else actions.run({ type: 'open_ws', id: row.id });
  };
  // You're in one of its threads: the chat and its threads sit on one soft block, so the open thread is seen as this chat's.
  const inside = rows.some((r) => (r.kind === 'agent' ? selected.agent === r.id : selected.ws === r.id));
  return (
    <div className={cx(s.family, inside && !folded && s.familyOpen)} data-thread-family={ws.id} data-thread-open={inside || undefined}>
      <WorkspaceRow ws={ws} indent={indent} tall={tall} fold={fold} />
      {folded ? null : (
        // A line from the chat's icon down its threads: they are its, not rows of their own.
        <div role="group" aria-label={`Threads of ${ws.name}`} className={s.familyRows} style={{ '--guide-x': `${16 + indent * 14}px` } as CSSProperties}>
          {shown.map((row) => (
            <FamilyRow key={`${row.kind}:${row.id}`} row={row} indent={indent + 1} selected={row.kind === 'agent' ? selected.agent === row.id : selected.ws === row.id} onOpen={() => open(row)} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A thread or sub-agent under its chat: the Threads panel's row, in the sidebar. */
function FamilyRow({ row, indent, selected, onOpen }: { row: ThreadFamilyRow; indent: number; selected: boolean; onOpen: () => void }) {
  const now = useNow(isThreadWorking(row.state));
  const word = THREAD_WORDS[row.state];
  return (
    <Row
      data-thread-row={row.kind}
      data-state={row.state}
      indent={indent}
      selected={selected}
      className={cx(s.row, !isThreadWorking(row.state) && s.quiet)}
      icon={<FamilyMark row={row} />}
      aria-label={`${row.kind === 'agent' ? 'Sub-agent' : 'Thread'} ${row.title}, ${word}`}
      label={<FamilyTitle row={row} />}
      detail={[row.kind === 'agent' ? `Sub-agent: ${row.title}` : `Thread: ${row.title}`, row.agent, row.model, word].filter(Boolean).join(' · ')}
      onClick={onOpen}
      trailing={row.state === 'needs_you' ? <span className={s.needs}>Needs you</span> : <FamilyEnd row={row} now={now} />}
    />
  );
}

/** Under a conversation's row, unfolded: its sub-agents, the newest few and "N earlier". */
function FoldedRows({ ws, list, indent }: { ws: Workspace; list: readonly SubAgent[]; indent: number }) {
  const actions = useActions();
  const projects = useApp((st) => st.projects);
  const key = `subagents-more:${ws.id}`;
  const expanded = useUi((u) => u.collapsed.includes(key));
  const selected = useSelectedAgent();
  const worktreeOf = (sub: SubAgent): Workspace | undefined => (sub.agent.worktree ? projects.flatMap((p) => p.workspaces).find((w) => w.path === sub.agent.worktree!.path) : undefined);
  // The one you're looking at always shows when the list is capped.
  const isOn = (sub: SubAgent): boolean => selected.agent === sub.agent.id || (selected.ws !== undefined && worktreeOf(sub)?.id === selected.ws);
  // The newest few, in start order: an agent finishing never moves or hides a row (BLG-21).
  const { shown, hidden } = expanded ? { shown: list, hidden: 0 } : cappedAgents(list, SHOWN, isOn);
  // Threads on: a sub-agent's row is drawn as the Threads panel draws it.
  const unified = useApp((st) => st.prefs.agentThreads);
  return (
    <div role="group" aria-label={`Sub-agents of ${ws.name}`}>
      {/* The tucked-away ones are the earlier ones: the toggle sits above the rows, where they unfold. */}
      {hidden > 0 || expanded ? (
        <Row
          indent={indent}
          className={cx(s.row, s.more)}
          icon={<span className={s.moreDot} />}
          label={expanded && hidden === 0 ? 'Show Fewer' : `${hidden} earlier sub-agent${hidden === 1 ? '' : 's'}`}
          onClick={() => actions.run({ type: 'toggle_fold', key })}
        />
      ) : null}
      {shown.map((sub) => {
        const wt = worktreeOf(sub);
        const id = `${sub.session.id}:${sub.agent.id}`;
        return unified ? <FamilyAgentRow key={id} sub={sub} parent={ws} indent={indent} {...(wt ? { worktree: wt } : {})} /> : <AgentRow key={id} s={sub} indent={indent} {...(wt ? { worktree: wt } : {})} />;
      })}
    </div>
  );
}

/** The key that hides a done sub-agent you cleared (it had nothing of its own to lose). */
const clearedKey = (sub: SubAgent): string => `cleared-agent:${sub.session.id}:${sub.agent.id}`;

/**
 * A project's loose sub-agents: the ones a conversation in its main folder started (Claude Code
 * there, or Beluga's own questions), which belong to none of your worktrees or chats. One quiet
 * "Agents" row holds them (it unfolds in place); each says what it left behind, and the done
 * ones that left nothing clear in one go: hidden when they never had a worktree, their worktree
 * removed when it has no commits or changes (its branch is kept). Anything with work in it stays.
 */
export function ProjectAgents({ p, ws, indent }: { p: Project; ws: Workspace; indent: number }) {
  const api = useApi();
  const { client, ui } = useBeluga();
  const actions = useActions();
  const sessions = useCcSessions();
  const origins = useAgentOrigins();
  const projects = useApp((st) => st.projects);
  const collapsed = useUi((u) => u.collapsed);
  const key = `agents:${p.id}`;
  const open = collapsed.includes(key);
  const selected = useSelectedAgent();
  const all = useMemo(() => subAgentsUnder(sessions, ws.id, origins), [sessions, ws.id, origins]);
  const list = all.filter((sub) => !collapsed.includes(clearedKey(sub)));
  if (!list.length) return null;
  const worktreeOf = (sub: SubAgent): Workspace | undefined => (sub.agent.worktree ? projects.flatMap((x) => x.workspaces).find((w) => w.path === sub.agent.worktree!.path && !w.archived) : undefined);
  const rows = list.map((sub) => {
    const wt = worktreeOf(sub);
    return { sub, wt, residue: agentResidue(sub, wt) };
  });
  const running = rows.filter((r) => r.sub.agent.status === 'running').length;
  const clearable = rows.filter((r) => r.residue.clearable);
  const withWork = rows.filter((r) => r.residue.kind === 'some').length;
  const isOn = (r: (typeof rows)[number]): boolean => selected.agent === r.sub.agent.id || (selected.ws !== undefined && r.wt?.id === selected.ws);
  // Folded, the one you're looking at still shows.
  const shown = open ? rows : rows.filter(isOn);

  const clear = (list: typeof rows): void => {
    const hide = list.filter((r) => !r.wt).map((r) => clearedKey(r.sub));
    if (hide.length) {
      ui.patch({ collapsed: [...ui.get().collapsed, ...hide] });
      showUndo(`Cleared ${hide.length === 1 ? 'a sub-agent' : `${hide.length} sub-agents`}`, () => ui.patch({ collapsed: ui.get().collapsed.filter((k) => !hide.includes(k)) }));
    }
    // A worktree with nothing in it: removed (git refuses if anything changed meanwhile; its branch stays).
    for (const r of list) if (r.wt) void api.workspaces.removeOther(r.wt.id, false).catch((err: unknown) => toast(client, `${agentTitle(r.sub.agent)}: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  };
  const menuOf = (r: (typeof rows)[number]): ActionItem[] => [
    { label: 'Open', icon: 'forward', onSelect: () => openSubAgent(client, actions, r.sub) },
    // What it left is archived (kept) or cleaned up where every worktree is: the Worktrees page.
    ...(r.wt ? [{ label: r.residue.kind === 'some' ? 'Archive or Clean Up in Worktrees…' : 'Show in Worktrees', icon: 'branch' as const, onSelect: () => actions.run({ type: 'view', view: { kind: 'worktrees', projectId: p.id } }) }] : []),
    ...(r.residue.clearable ? [{ label: 'Clear', icon: 'x' as const, separate: true, hint: r.wt ? 'Removes its empty worktree; the branch stays' : 'Nothing of its own to lose', onSelect: () => clear([r]) }] : []),
  ];
  const tip = [`${list.length} sub-agent${list.length === 1 ? '' : 's'} started from ${p.name}’s main folder`, running ? `${running} working` : '', withWork ? `${withWork} left work behind` : '', clearable.length ? `${clearable.length} can be cleared` : ''].filter(Boolean).join(' · ');
  return (
    <div role="group" aria-label={`Sub-agents in ${p.name}`}>
      <Row
        indent={indent}
        className={cx(s.row, s.group)}
        aria-expanded={open}
        icon={<Icon name="bot" size={13} className={s.bot} />}
        label={
          <span className={s.label}>
            Agents <span className={s.count}>· {list.length}</span>
          </span>
        }
        detail={tip}
        onClick={() => actions.run({ type: 'toggle_fold', key })}
        trailing={running ? <Dot tone="subagent" live /> : <Icon name="chevronRight" size={9} className={cx(s.disclosure, open && s.disclosureOpen)} />}
      />
      {shown.map((r) => (
        <AgentRow key={`${r.sub.session.id}:${r.sub.agent.id}`} s={r.sub} indent={indent + 1} residue={r.residue} menu={menuOf(r)} {...(r.wt ? { worktree: r.wt } : {})} />
      ))}
      {open && clearable.length ? (
        <Row
          indent={indent + 1}
          className={cx(s.row, s.more)}
          icon={<Icon name="check" size={11} />}
          label={`Clear ${clearable.length} done that left nothing`}
          detail="Only agents with nothing to lose: no commits, no uncommitted files. Their branches stay. Anything with work in it is kept."
          onClick={() => clear(clearable)}
        />
      ) : null}
    </div>
  );
}

export { isAgentWorktree };