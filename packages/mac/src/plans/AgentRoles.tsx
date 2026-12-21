import { useState } from 'react';
import type { AgentRef } from '@beluga/protocol.js';
import { PLAN_ROLES, PLAN_ROLE_INFO, type Plan, type PlanMilestone, type PlanRole, planSubscriptionProject, roleAgent } from '@beluga/core/plans/model.js';
import { runtimeMark } from '@beluga/shared/agent-marks.js';
import { agentName } from '@beluga/shared/agent-label.js';
import { agentChoiceLabel, agentForChoice, choiceForAgent } from '@beluga/ui/agent-choice.js';
import type { RuntimeChoice } from '@beluga/shared/agent-runtimes.js';
import { Popup } from '../components/FormSheet.js';
import { Icon, type IconName } from '../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { Button } from '../components/ui.js';
import { YOUR_AGENT, useAgentEntries, useRuntimesIn } from '../components/agent-options.js';
import { agentModelItems } from './agent-menu-model.js';
import { useApp } from '../lib/beluga.js';
import { useMyAgent } from '../lib/agent-words.js';
import { t } from '../i18n/index.js';
import p from './plans.module.css';

/**
 * Who plans, who builds and who checks a plan (BLG-982), as one sentence you can read: "Planned,
 * built and checked by Claude". Tap the agent to change all three; Mix Agents splits the sentence
 * into its parts, each its own picker, for a different agent (any runtime, any model) per part.
 * Picking nothing keeps your default for everything, as before.
 */

/** Each part's pick: YOUR_AGENT or an agent picker's `runtime:model` value. */
export type RoleChoice = Readonly<Record<PlanRole, string>>;

export const ONE_AGENT: RoleChoice = { planner: YOUR_AGENT, builder: YOUR_AGENT, checker: YOUR_AGENT };

const mixed = (v: RoleChoice): boolean => v.planner !== v.builder || v.checker !== v.builder;

/**
 * The picks as plans.create takes them: `agent` builds (none: your default); a planner or checker
 * only when it differs from the builder ("your agent" then means your default, named).
 */
export function rolesInput(v: RoleChoice, runtimes: readonly RuntimeChoice[], mine: AgentRef): { agent?: AgentRef; planner?: AgentRef; checker?: AgentRef } {
  const resolve = (value: string): AgentRef => (value === YOUR_AGENT ? mine : agentForChoice(value, runtimes));
  return {
    ...(v.builder !== YOUR_AGENT ? { agent: resolve(v.builder) } : {}),
    ...(v.planner !== v.builder ? { planner: resolve(v.planner) } : {}),
    ...(v.checker !== v.builder ? { checker: resolve(v.checker) } : {}),
  };
}

export function AgentRoles({ project, value, onChange }: { project: string | undefined; value: RoleChoice; onChange: (v: RoleChoice) => void }) {
  const entries = useAgentEntries({ project });
  const [split, setSplit] = useState(mixed(value));
  if (!split) {
    return (
      <div className={p.roles} role="group" aria-label="Agents">
        <span className={p.rolesWords}>Planned, built and checked by</span>
        <Popup label="Agent for every part" value={value.builder} options={entries} onChange={(v) => onChange({ planner: v, builder: v, checker: v })} />
        <button type="button" className={p.rolesSwitch} onClick={() => setSplit(true)} title="A different agent to plan, to build and to check">
          <Icon name="columns" size={11} />
          Mix Agents
        </button>
      </div>
    );
  }
  return (
    <div className={p.roles} role="group" aria-label="Agents">
      {PLAN_ROLES.map((role, i) => (
        <span key={role} className={p.rolePart} title={PLAN_ROLE_INFO[role].hint}>
          {/* One text node ("Planned by"), so a language can say it as a whole (docs/i18n.md). */}
          <span className={p.rolesWords}>{`${i === PLAN_ROLES.length - 1 ? 'and ' : ''}${PLAN_ROLE_INFO[role].verb} by`}</span>
          <Popup label={PLAN_ROLE_INFO[role].label} value={value[role]} options={entries} onChange={(v) => onChange({ ...value, [role]: v })} />
        </span>
      ))}
      <button
        type="button"
        className={p.rolesSwitch}
        onClick={() => {
          setSplit(false);
          onChange({ planner: value.builder, builder: value.builder, checker: value.builder });
        }}
        title="One agent plans, builds and checks"
      >
        One Agent
      </button>
    </div>
  );
}

/**
 * A plan's agents in its header: one name when one agent plays every part, else how many; its menu
 * names who plans, builds and checks, each with its model as Plan Settings and New Plan say it
 * ("Claude · Opus 5.5"), each a submenu of the same agents, each agent's models a submenu of its own
 * (Planner ▸ Claude ▸ Opus 5.5), to change it from here on.
 * `pick` gets null for "your agent" (the builder) or "same as the builder" (the planner, the checker).
 */
export function PlanAgentsButton({ plan, pick }: { plan: Plan; pick: (role: PlanRole, agent: AgentRef | null) => void }) {
  const { runtimes, models } = useRuntimesIn({ project: planSubscriptionProject(plan) });
  const entries = useAgentEntries({ project: planSubscriptionProject(plan) });
  const mine = useMyAgent();
  const refs = PLAN_ROLES.map((r) => roleAgent(plan, r) ?? mine);
  const names = refs.map((ref) => agentChoiceLabel(ref, runtimes, models));
  const count = new Set(refs.map(choiceForAgent)).size;
  // Every agent and model, as the pickers list them; "your agent" is each part's own first row.
  const choices = entries.filter((e) => 'section' in e || e.value !== YOUR_AGENT);
  const items: ActionItem[] = PLAN_ROLES.map((role, i) => ({
    label: `${PLAN_ROLE_INFO[role].label}: ${names[i]}`,
    hint: PLAN_ROLE_INFO[role].hint,
    submenu: [
      role === 'builder'
        ? { label: `Your Agent (${agentName(mine)})`, hint: 'Whatever your default agent is', checked: !plan.agent, onSelect: () => pick(role, null) }
        : { label: 'Same as the Builder', hint: `${names[PLAN_ROLES.indexOf('builder')]} does this part too`, checked: !plan[role], onSelect: () => pick(role, null) },
      ...agentModelItems<IconName>(choices, role === 'builder' ? plan.agent : plan[role], (v) => pick(role, agentForChoice(v, runtimes))),
    ],
    onSelect: () => undefined,
  }));
  const tip = PLAN_ROLES.map((r, i) => `${PLAN_ROLE_INFO[r].label}: ${names[i]}`).join(' · ');
  // Its label in parts: "Agents: " before a list of "Planner: …" is more than the catalog reads in one go.
  return (
    <ActionsDropdown items={items}>
      <Button size="small" variant="quiet" icon="people" title={tip} aria-label={`${t('Agents')}: ${t(tip)}`}>
        {count === 1 ? names[0] : `${count} Agents`}
      </Button>
    </ActionsDropdown>
  );
}

/**
 * A milestone's Built By ▸ (BLG-1558): the plan's builder, or an agent and model of its own (its
 * worktree starts on it). `pick` gets null for the plan's builder.
 */
export function useMilestoneBuilderItem(plan: Plan, m: PlanMilestone, pick: (agent: AgentRef | null) => void): ActionItem {
  const { runtimes, models } = useRuntimesIn({ project: planSubscriptionProject(plan) });
  const entries = useAgentEntries({ project: planSubscriptionProject(plan) });
  const mine = useMyAgent();
  const planBuilder = agentChoiceLabel(plan.agent ?? mine, runtimes, models);
  const own = m.agent ? agentChoiceLabel(m.agent, runtimes, models) : undefined;
  const choices = entries.filter((e) => 'section' in e || e.value !== YOUR_AGENT);
  return {
    label: `Built By: ${own ?? planBuilder}`,
    hint: 'The agent and model its worktree starts on',
    submenu: [
      { label: `The Plan’s Builder (${planBuilder})`, hint: 'Whoever builds the rest of the plan', checked: !m.agent, onSelect: () => pick(null) },
      ...agentModelItems<IconName>(choices, m.agent, (v) => pick(agentForChoice(v, runtimes))),
    ],
    onSelect: () => undefined,
  };
}

/** A milestone built by an agent of its own (BLG-1558) names it in its header; none: the plan's builder, unsaid. */
export function MilestoneBuilderChip({ m }: { m: PlanMilestone }) {
  if (!m.agent) return null;
  const words = agentName(m.agent, { model: true });
  return (
    <span className={p.msAuto} title={`Built by ${words}`} aria-label={`Built by ${words}`}>
      <Icon name={runtimeMark(m.agent.runtime)} size={10} /> {words}
    </span>
  );
}
