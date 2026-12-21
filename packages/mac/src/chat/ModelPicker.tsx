import * as Popover from '@radix-ui/react-popover';
import { EFFORTS, type Effort } from '@beluga/shared/settings-schema.js';
import { type CSSProperties, useRef, useState } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { type AgentRef, CLAUDE_AGENT } from '@beluga/protocol.js';
import { type HandoffMode, limitHit, needsHandoff } from '@beluga/shared/agent-handoff.js';
import { runtimeMark } from '@beluga/shared/agent-marks.js';
import { type AgentPicker, type PickerGroup, type PickerState, agentPicker, effortIn, pickAction } from '@beluga/shared/agent-picker.js';
import type { RuntimeModel } from '@beluga/shared/agent-runtimes.js';
import { opusStandsIn } from '@beluga/shared/fable-limit.js';
import { resetWords } from '@beluga/shared/run-failure.js';
import type { AgentOption } from '@beluga/ui/agent-choice.js';
import { Icon } from '../components/Icon.js';
import type { SelectEntry } from '../components/Select.js';
import { cx } from '../components/ui.js';
import { ModelList } from './ModelList.js';
import type { FactoryView } from '@beluga/shared/factory.js';
import { AccountMark, FactoryAccountModels, FactoryLocalModels, LOCAL_RAIL, useFactoryAccount } from '../factory/item/FactoryModels.js';
import { FactorySheets } from '../factory/page/FactorySheets.js';
import { myModel, myRuntime, runtimeIn } from './my-agent.js';
import { useApi, useApp } from '../lib/beluga.js';
import s from './picker.module.css';
import { knownOr } from '@beluga/shared/known-or.js';
import { type SubscriptionView, cantRun, subscriptionViews } from '../lib/subscriptions.js';
import { hasSubscriptions, projectSubscription, subscriptionIn } from '@beluga/shared/subscriptions.js';

type Api = ReturnType<typeof useApi>;
type Prefs = AppState['prefs'];

export { myModel, myRuntime, runtimeIn };

/**
 * Makes `runtime` (with `model`) your agent. Claude's model stays in the model setting, where the
 * composer and the model sheet change it, so there's one place for it; another runtime's model
 * goes with the agent (the model setting is Claude's only).
 */
export function setMyAgent(api: Api, runtime: string, label: string, model: string): void {
  if (runtime === CLAUDE_AGENT.runtime) {
    void api.session.setPrefs({ defaultAgent: null });
    void api.workbench.setModel(undefined, model);
  } else void api.session.setPrefs({ defaultAgent: { runtime, label, ...(model ? { model } : {}) } });
}

/** The picker's view of the state: "your default model" is your agent's, whichever runtime it is. */
export const pickerState = (st: AppState): PickerState => ({ ...st, prefs: { ...st.prefs, model: myModel(st.prefs) || undefined } });

/** A model's details (its effort levels) by runtime and value; Claude's come from Claude Code itself. */
export function modelInfo(st: Pick<AppState, 'runtimes' | 'models'>, runtime: string, model: string): RuntimeModel | undefined {
  const models = runtime === CLAUDE_AGENT.runtime ? st.models : (st.runtimes.find((r) => r.id === runtime)?.models ?? []);
  return models.find((m) => m.value === model);
}

export { foreignMark } from './model-words.js';

/**
 * The agents (agentChoices) as a pop-up's entries: a section per runtime, each row with the
 * runtime's mark before its name. In a section a row says the model alone ("Opus"); the button
 * says both ("Claude · Opus"). A runtime that isn't set up is one greyed row saying what's missing.
 */
export function agentEntries(options: readonly AgentOption[]): SelectEntry<string>[] {
  const groups = [...new Set(options.map((o) => o.group))];
  return groups.map((group) => ({
    section: group,
    options: options
      .filter((o) => o.group === group)
      .map((o) => {
        const name = o.model ? o.label.slice(`${o.group} · `.length) || o.label : o.group;
        const why = o.why ?? (o.model ? undefined : o.disabled ? undefined : 'Its own default model');
        return { value: o.value, label: name, short: o.label, icon: o.mark, keywords: [o.group], ...(why ? { description: why } : {}), ...(o.disabled ? { disabled: true } : {}) };
      }),
  }));
}

/** Effort, in plain words, with what each level means (the same five steps for every agent). */
export const EFFORT_INFO: Record<Effort, { label: string; detail: string }> = knownOr({
  low: { label: 'Low', detail: 'Answers fast; best for small, clear asks' },
  medium: { label: 'Medium', detail: 'Thinks enough for most everyday work' },
  high: { label: 'High', detail: 'Takes its time on tricky changes' },
  xhigh: { label: 'Extra High', detail: 'Works hard problems through carefully' },
  max: { label: 'Max', detail: 'As much thinking as it can; slowest' },
}, (v) => ({ label: v, detail: '' }));

/** The chip's model words: "Default" (the agent's own choice) is dropped, alone or after the agent's name. */
export const modelWords = (label: string): string => (label === 'Default' ? '' : label.replace(/ · Default$/, ''));

/** How hard it thinks, as rising bars: one lit per level, Low to Max. */
function EffortBars({ level }: { level: number }) {
  return (
    <svg className={s.effortBars} width="13" height="11" viewBox="0 0 13 11" aria-hidden="true">
      {EFFORTS.map((e, i) => (
        <rect key={e} x={i * 2.6} y={8 - i * 2} width="1.6" height={3 + i * 2} rx="0.8" opacity={i <= level ? 1 : 0.28} />
      ))}
    </svg>
  );
}

export const samePicker = (a: AgentPicker, b: AgentPicker): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * What a new chat's or worktree's page picked for it before it's made (each unset: Settings').
 * `agent`: another runtime than yours, with its model; `model`: your agent's model;
 * `effort`: how hard it thinks ('auto': it decides). Picking there never changes Settings.
 */
export interface DraftPick {
  readonly agent?: AgentRef;
  readonly model?: string;
  readonly effort?: Effort | 'auto';
}

/** The pick as the picker shows it: another runtime's agent, else your runtime with the model picked. */
const draftAgent = (pick: DraftPick | undefined, runtime: string): AgentRef | undefined =>
  pick?.agent ?? (pick?.model ? { runtime, label: '', model: pick.model } : undefined);

/** Its effort as shown: the page's own pick, else Settings'. */
const draftEffort = (pick: DraftPick | undefined, fallback: Effort | undefined): Effort | undefined =>
  pick?.effort === undefined ? fallback : pick.effort === 'auto' ? undefined : pick.effort;

/** What a move to another runtime needs to know of a conversation: whose session it holds, and whether its agent is at its plan limit. */
interface Carried {
  readonly live: boolean;
  readonly sessionRuntime?: string;
  readonly limited: boolean;
}

function carriedOf(st: AppState, channel: string): Carried {
  const id = channel.startsWith('ws:') ? channel.slice(3) : undefined;
  const ws = id ? st.projects.flatMap((p) => p.workspaces).find((w) => w.id === id) : undefined;
  if (!ws || (!ws.sessionId && !ws.forkFromSession)) return { live: false, limited: false };
  return { live: true, ...(ws.sessionRuntime ? { sessionRuntime: ws.sessionRuntime } : {}), limited: limitHit(st.log, channel) !== undefined };
}

const sameCarried = (a: Carried, b: Carried): boolean => a.live === b.live && a.sessionRuntime === b.sessionRuntime && a.limited === b.limited;

/** A move waiting on how (BLG-592): to an agent that can't read this conversation's session. */
interface Move {
  readonly agent: AgentRef | null;
  readonly to: string;
  readonly from: string;
}

/**
 * The agent for this conversation, and how hard it thinks, in one compact popover (BLG-446): the
 * agents down a rail on the left (each with its mark, a dot on the one at work here, greyed when it
 * isn't set up), the shown agent's models on the right, one line each with what they're good at,
 * scrolling inside a popover that never outgrows the window (a long list searchable, under its
 * providers, drawn a page at a time: ModelList, BLG-945); effort below, Auto then Low to Max
 * on one track, what the level means above it. `scope`: what the heading says it picks for; `compact`: the agent's mark alone, the words in its tooltip. `draft`: a new chat's or worktree's pick (it has no
 * conversation yet), kept by its box: there, picking changes that one alone, never Settings (`agents`:
 * another runtime can be picked too; `project`: where it'll be).
 */
export function ModelPicker({ channel, draft, onDraft, agents = false, project, scope, compact = false, factory }: { channel: string; draft?: DraftPick; onDraft?: (pick: DraftPick) => void; agents?: boolean; project?: string; scope?: string; compact?: boolean; /** On a factory (BLG-1589): models under each account there, and its local models. */ factory?: FactoryView | undefined }) {
  const api = useApi();
  // Only what the picker shows (not the whole state): not drawn again on every streamed event (KLD-48).
  const picker = useApp((st) => agentPicker(pickerState(st), channel, myRuntime(st.prefs), draftAgent(draft, myRuntime(st.prefs)), project), samePicker);
  // This conversation's own effort (the default for new ones): picking here never changes another chat's.
  const effort = useApp((st) => (onDraft ? draftEffort(draft, effortIn(st, channel)) : effortIn(st, channel)));
  // Settings' model and effort: a new one's pick that matches them is no pick of its own.
  const defaultModel = useApp((st) => myModel(st.prefs));
  const defaultEffort = useApp((st) => st.prefs.effort ?? 'auto');
  const carried = useApp((st) => carriedOf(st, channel), sameCarried);
  const [seen, setSeen] = useState<string>();
  const [move, setMove] = useState<Move>();
  const [signingIn, setSigningIn] = useState(false);
  const [open, setOpen] = useState(false);
  const account = useFactoryAccount(factory);
  const search = useRef<HTMLInputElement>(null);
  const conversation = picker.conversation;
  const groups = picker.groups;
  const home = groups.find((g) => g.isDefault);
  const model = groups.find((g) => g.current)?.models.find((m) => m.on);
  // Some models take only some effort levels.
  const allowed = new Set((model?.efforts ?? EFFORTS) as readonly string[]);
  // Fable is picked and at its limit: the button says who answers (the pick itself stays, in the list).
  const standIn = useApp((st) => (opusStandsIn(st.prefs.opusAtFableLimit, picker.model, st.context[channel]?.standIn) ? st.context[channel]?.standIn : undefined));
  // A local model on the factory is the model and the account at once: the chip says it.
  const label = standIn ? 'Opus for now' : account?.kind === 'local' ? account.model : picker.label;
  const chip = `${label}${effort ? ` · ${EFFORT_INFO[effort].label}` : ''}${standIn ? `. Fable stays picked: it answers again after its limit resets (${resetWords(standIn)})` : ''}`;
  const pick = (g: PickerGroup, value: string): void => {
    if (onDraft && !conversation) {
      // A new chat or worktree: its own model (Settings' again when you pick that one), or another runtime.
      const { agent: _agent, model: _model, ...rest } = draft ?? {};
      if (g.isDefault) onDraft({ ...rest, ...(value && value !== defaultModel ? { model: value } : {}) });
      else if (agents) onDraft({ ...rest, agent: { runtime: g.runtime, label: g.label, ...(value ? { model: value } : {}) } });
      return;
    }
    const action = pickAction(picker, g, value);
    // New conversations: your agent's model (Claude's is the model setting; another runtime's goes with the agent).
    if (action?.kind === 'model' && !conversation) setMyAgent(api, g.runtime, g.label, action.value);
    else if (action?.kind === 'model') void api.workbench.setModel(conversation, action.value);
    else if (action?.kind === 'agent' && conversation) {
      // The new agent can't read this conversation: you choose how it goes on (BLG-592).
      const live = { sessionId: 'live', ...(carried.sessionRuntime ? { sessionRuntime: carried.sessionRuntime } : {}) };
      if (carried.live && needsHandoff(live, g.runtime)) setMove({ agent: action.agent, to: g.label, from: groups.find((x) => x.current)?.label ?? 'Your agent' });
      else void api.workbench.setAgent(conversation, action.agent);
    }
  };
  /** How hard it thinks: this conversation's, or a new one's own (Settings' again when you pick that one). */
  const setEffort = (e: Effort | 'auto'): void => {
    if (!onDraft || conversation) return void api.workbench.setEffort(conversation, e);
    const { effort: _effort, ...rest } = draft ?? {};
    onDraft(e === defaultEffort ? rest : { ...rest, effort: e });
  };
  const moveWith = (mode: HandoffMode): void => {
    if (move && conversation) void api.workbench.setAgent(conversation, move.agent, mode);
    setMove(undefined);
  };
  // The agent whose models show: the one at work here, until you look at another.
  const shown = groups.find((g) => g.runtime === seen) ?? groups.find((g) => g.current) ?? home ?? groups[0];
  const localShown = factory !== undefined && (seen === LOCAL_RAIL || (seen === undefined && account?.kind === 'local'));
  // The model alone ("Default" says nothing: the agent's mark is enough); effort as its bars. The whole of it is in the tooltip.
  const words = modelWords(label);
  const level = effort ? EFFORTS.indexOf(effort) : -1;
  return (
    <>
    {signingIn && factory ? <FactorySheets factory={factory} sheet="signIns" close={() => setSigningIn(false)} /> : null}
    <Popover.Root open={open} onOpenChange={(next) => (setOpen(next), !next && (setMove(undefined), setSeen(undefined)))}>
      <Popover.Trigger asChild>
        <button type="button" className={s.chip} aria-label="Agent, model and effort" title={chip} data-shrink="">
          {account?.kind === 'local' ? <Icon name="factory" size={12} /> : <Icon name={runtimeMark(picker.runtime)} size={12} />}
          {factory && account?.kind !== 'local' ? <AccountMark factory={factory} runsWith={account} /> : null}
          {compact || !words ? null : <span className={s.chipText}>{words}</span>}
          {compact || !effort ? null : <EffortBars level={level} />}
          <Icon name="chevronDown" size={9} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={s.popover}
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          onOpenAutoFocus={(e) => {
            // A long list (OpenCode's every provider): straight into its search.
            if (!search.current) return;
            e.preventDefault();
            search.current.focus();
          }}
        >
          {move ? (
            <MoveChoice move={move} limited={carried.limited} onPick={moveWith} onBack={() => setMove(undefined)} />
          ) : (
            <>
              <div className={s.heading}>
                Agent
                <span className={s.scope}>{conversation ? 'for this conversation' : scope ?? (onDraft ? (agents ? 'for this worktree' : 'for this chat') : 'for new conversations')}</span>
              </div>
              <div className={s.body}>
                <div className={s.rail} role="tablist" aria-label="Agents" aria-orientation="vertical">
                  {groups.map((g) => (
                    <button
                      key={g.runtime}
                      type="button"
                      role="tab"
                      aria-selected={g === shown && !localShown}
                      aria-label={g.label}
                      title={g.available ? (g.current ? `${g.label}, at work here` : g.label) : g.why}
                      className={cx(s.agent, g === shown && !localShown && s.agentOn, !g.available && s.agentOff)}
                      onClick={() => setSeen(g.runtime)}
                    >
                      <Icon name={runtimeMark(g.runtime)} size={13} className={s.agentMark} />
                      <span className={s.agentName}>{g.label}</span>
                      {g.current ? <span className={s.inUse} aria-hidden /> : null}
                    </button>
                  ))}
                  {factory ? (
                    <button type="button" role="tab" aria-selected={localShown} aria-label={`On ${factory.name}`} title={`Local models on ${factory.name}`} className={cx(s.agent, localShown && s.agentOn)} onClick={() => setSeen(LOCAL_RAIL)}>
                      <Icon name="factory" size={13} className={s.agentMark} />
                      <span className={s.agentName}>On {factory.name}</span>
                      {account?.kind === 'local' ? <span className={s.inUse} aria-hidden /> : null}
                    </button>
                  ) : null}
                </div>
                <div className={s.pane} role="tabpanel" aria-label={localShown ? `On ${factory?.name ?? ''}` : (shown?.label ?? 'Models')}>
                  {localShown && factory ? (
                    <FactoryLocalModels factory={factory} onPicked={() => setOpen(false)} />
                  ) : shown ? (
                    !shown.available ? (
                      <div className={s.why}>{shown.why}</div>
                    ) : factory ? (
                      <FactoryAccountModels key={shown.runtime} factory={factory} group={shown} onPick={(value) => pick(shown, value)} onSignIn={() => (setOpen(false), setSigningIn(true))} />
                    ) : (
                      <ModelList key={shown.runtime} group={shown} onPick={(value) => pick(shown, value)} searchRef={search} />
                    )
                  ) : null}
                </div>
              </div>
              <div className={s.thinking}>
                <div className={s.thinkingHead}>
                  <span className={s.thinkingLabel}>Thinking</span>
                  <span className={s.thinkingDetail}>{effort ? EFFORT_INFO[effort].detail : 'Your agent decides how much to think, case by case'}</span>
                </div>
                {/* Auto, then Low to Max: a thumb that slides to the level picked, a warm fill behind it as deep as the level. */}
                <div className={s.track} role="radiogroup" aria-label="Thinking effort" style={{ '--at': level + 1, '--heat': level < 0 ? 0 : (level + 1) / EFFORTS.length } as CSSProperties}>
                  <span className={s.fill} aria-hidden />
                  <span className={s.thumb} aria-hidden />
                  <button type="button" role="radio" aria-checked={!effort} className={cx(s.level, !effort && s.levelOn)} title="Your agent decides how much to think, case by case" onClick={() => setEffort('auto')}>
                    Auto
                  </button>
                  {EFFORTS.map((e) => (
                    <button key={e} type="button" role="radio" aria-checked={effort === e} disabled={!allowed.has(e)} title={allowed.has(e) ? EFFORT_INFO[e].detail : 'This model doesn’t take this level'} className={cx(s.level, effort === e && s.levelOn)} onClick={() => setEffort(e)}>
                      {EFFORT_INFO[e].label}
                    </button>
                  ))}
                </div>
              </div>
              {conversation ? <SubscriptionPick channel={conversation} runtime={picker.runtime} /> : null}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    </>
  );
}

/**
 * Which of your subscriptions this conversation runs on, when its agent's provider has several
 * (Settings › Agent › Subscriptions): what it follows first, then each one as a pick of its own.
 */
function SubscriptionPick({ channel, runtime }: { channel: string; runtime: string }) {
  const api = useApi();
  const prefs = useApp((st) => st.prefs);
  const states = useApp((st) => st.subscriptionState);
  const picked = useApp((st) => {
    const { id, from } = subscriptionIn(st, channel, runtime);
    return from === 'chat' ? id : undefined;
  });
  // What it follows with no pick: its project's own, else yours.
  const ofProject = useApp((st) => projectSubscription(st.prefs.subscriptions, runtime, st.projects.find((p) => p.workspaces.some((w) => `ws:${w.id}` === channel))?.id));
  const list = subscriptionViews({ prefs, subscriptionState: states }, runtime);
  const projects = list.find((sub) => sub.id === ofProject);
  const followed = projects ?? list.find((sub) => sub.isDefault);
  if (list.length < 2 || !followed || !hasSubscriptions(runtime)) return null;
  const now = Date.now();
  const pill = (sub: SubscriptionView, follows: boolean) => {
    const on = follows ? !picked : sub.id === picked;
    return (
      <button
        key={follows ? 'followed' : sub.id}
        type="button"
        role="radio"
        aria-checked={on}
        className={cx(s.sub, on && s.subOn)}
        title={sub.state.signedIn === false ? 'Not signed in: Settings › Agent › Subscriptions' : cantRun(sub, now) ? 'At its usage limit' : undefined}
        onClick={() => void api.subscriptions.pick(channel, runtime, follows ? null : sub.id)}
      >
        {follows ? (projects ? 'Project: ' : 'Default: ') : ''}
        <span translate="no">{sub.name}</span>
        {cantRun(sub, now) ? <span className={s.subOff} aria-hidden /> : null}
      </button>
    );
  };
  return (
    <div className={s.thinking}>
      <div className={s.thinkingHead}>
        <span className={s.thinkingLabel}>Subscription</span>
        <span className={s.thinkingDetail}>{picked ? 'Picked for this chat' : projects ? 'This project’s default' : 'Your default for this agent'}</span>
      </div>
      <div className={s.subs} role="radiogroup" aria-label="Subscription">
        {pill(followed, true)}
        {list.map((sub) => pill(sub, false))}
      </div>
    </div>
  );
}

/**
 * Moving a conversation to an agent that can't read its session (BLG-592): switch now, the new
 * agent getting the recent conversation with your next message; or have the old agent write a
 * handoff note first, on its own plan. An agent at its plan limit can't write one.
 */
function MoveChoice({ move, limited, onPick, onBack }: { move: Move; limited: boolean; onPick: (mode: HandoffMode) => void; onBack: () => void }) {
  return (
    <>
      <div className={s.heading}>
        <button type="button" className={s.back} aria-label="Back to the models" onClick={onBack}>
          <Icon name="back" size={11} />
        </button>
        Move to {move.to}
      </div>
      <div className={s.why}>
        {move.to} can’t read {move.from}’s conversation, so it needs to be told where things stand.
      </div>
      <div className={s.choices} role="group" aria-label={`How to move to ${move.to}`}>
        <button type="button" className={s.choice} onClick={() => onPick('quiet')} autoFocus>
          <span className={s.choiceIcon}>
            <Icon name="arrowRight" size={12} />
          </span>
          <span className={s.choiceText}>
            <span className={s.choiceName}>Just switch</span>
            <span className={s.choiceDesc}>Nothing runs now. {move.to} gets the recent conversation with your next message.</span>
          </span>
        </button>
        <button type="button" className={cx(s.choice, limited && s.modelOff)} disabled={limited} onClick={() => onPick('note')}>
          <span className={s.choiceIcon}>
            <Icon name="pencil" size={12} />
          </span>
          <span className={s.choiceText}>
            <span className={s.choiceName}>Write a handoff note first</span>
            <span className={s.choiceDesc}>{limited ? `${move.from} is at its plan limit, so it can’t write one.` : `${move.from} sums up what’s done and what’s left, using your ${move.from} plan.`}</span>
          </span>
        </button>
      </div>
    </>
  );
}
