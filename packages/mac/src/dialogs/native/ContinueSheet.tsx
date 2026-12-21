import { useEffect, useMemo, useState } from 'react';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Field, FormSheet, Popup, TextArea, TextInput } from '../../components/FormSheet.js';
import { useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { workInDefaults } from '@beluga/ui/work-in-project.js';
import { Select } from '../../components/Select.js';
import { YOUR_AGENT, useAgentEntries } from '../../components/agent-options.js';
import { useMyAgent } from '../../lib/agent-words.js';
import { agentForChoice, choiceForAgent } from '@beluga/ui/agent-choice.js';
import { agentName } from '@beluga/shared/agent-label.js';
import { cmdReturn } from '../../lib/os-words.js';

/**
 * Work in a Project: give a chat a new worktree by hand. The project (the chat's own first, then the
 * one you worked in last), what its agent should do there (what you asked last, to start with), the
 * branch it starts from, an optional name. The chat stays the same chat and keeps its conversation.
 * Agent (BLG-506): who goes on; one that can't pick the conversation up starts fresh, handed it.
 */
export function ContinueSheet({ wsId, close }: { wsId: string; close: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const ws = useApp((st) => findWorkspace(st.projects, wsId));
  const home = useApp((st) => st.projects.find((p) => p.workspaces.some((w) => w.id === wsId)));
  // Any of your projects with a folder: the chat's own first, then the one you worked in last.
  const projects = useApp((st) => st.projects);
  // What it starts with: the project the conversation is about, and what you asked last unless it was a question.
  const [start] = useState(() => {
    const st = client.store.getState();
    return workInDefaults(st.projects, st.log, wsId, st.selfId);
  });
  const targets = useMemo(() => {
    const last = (p: (typeof projects)[number]): number => Math.max(0, ...p.workspaces.map((w) => w.createdAt));
    return projects.filter((p) => p.root).sort((a, b) => Number(b.id === start.projectId) - Number(a.id === start.projectId) || Number(b.id === home?.id) - Number(a.id === home?.id) || last(b) - last(a));
  }, [projects, home?.id, start.projectId]);
  const [into, setInto] = useState('');
  const project = targets.find((p) => p.id === into) ?? targets[0];
  const [task, setTask] = useState(start.task);
  const [name, setName] = useState('');
  const [branches, setBranches] = useState<{ base: string; branches: readonly string[] }>();
  const [base, setBase] = useState('');
  const agents = useAgentEntries({ channel: `ws:${wsId}` });
  const runtimes = useApp((st) => st.runtimes);
  const mine = useMyAgent();
  const own = ws?.agent ? choiceForAgent(ws.agent) : YOUR_AGENT;
  const [agent, setAgent] = useState(own);
  useEffect(() => {
    if (!project?.id) return;
    let alive = true;
    // Another project: its own branches, from its own default.
    setBase('');
    api.workspaces.branches(project.id).then(
      (b) => alive && b && (setBranches(b), setBase((cur) => cur || b.base)),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [project?.id]);
  if (!ws || !project) return null;
  const chosen = base || project.base;
  const options = (branches?.branches.length ? branches.branches : [chosen]).map((b) => ({ value: b, label: b === branches?.base ? `${b} (default)` : b }));
  // Picked another agent: sent only when it changed. Another runtime than the session's starts fresh (resumeFor).
  const picked = agent === YOUR_AGENT ? mine : agentForChoice(agent, runtimes);
  const fresh = agent !== own && Boolean(ws.sessionId) && picked.runtime !== (ws.sessionRuntime ?? 'claude');
  return (
    <FormSheet
      title="Work in a Project"
      icon="branch"
      intro="This chat gets a new worktree of the project: its own branch and folder. Your agent keeps the conversation and starts on the task."
      submitLabel="Start"
      onSubmit={() => {
        // Git fetches and makes the worktree behind the chat ("Making a worktree in …"); a failure comes back as a toast.
        void api.workspaces.continueInWorktree(ws.id, { project: project.id, ...(task.trim() ? { task: task.trim() } : {}), ...(chosen !== project.base ? { base: chosen } : {}), ...(name.trim() ? { name: name.trim() } : {}), ...(agent !== own ? { agent: picked } : {}) }).catch(() => undefined);
        close();
      }}
      onCancel={close}
      width={540}
    >
      <Field label="Project" htmlFor="continue-project" hint="Where the new worktree is. A chat can work in worktrees of several projects.">
        <Popup id="continue-project" label="Project" value={project.id} options={targets.map((p) => ({ value: p.id, label: p.name }))} onChange={setInto} />
      </Field>
      <Field label="Task" htmlFor="continue-task" hint={`Empty: your agent goes ahead with what you discussed. ${cmdReturn()} starts.`}>
        <TextArea id="continue-task" value={task} onChange={setTask} rows={4} placeholder="What should your agent change?" data-autofocus />
      </Field>
      <Field label="Based on" htmlFor="continue-base" hint={project.plastic?.native ? 'It starts from the newest changeset of this branch on Plastic.' : 'Origin branches are fetched first, so it starts from the latest.'}>
        <Popup id="continue-base" label="Based on" value={chosen} options={options} onChange={setBase} />
      </Field>
      <Field label="Agent" htmlFor="continue-agent" hint={fresh ? `${agentName(picked)} can’t pick up this conversation, so it starts fresh there, handed the conversation so far.` : 'Who goes on there. It keeps the conversation.'}>
        <Select id="continue-agent" label="Agent that goes on there" value={agent} options={agents} onChange={setAgent} />
      </Field>
      <Field label="Name" htmlFor="continue-name" hint="Empty: named after the task.">
        <TextInput id="continue-name" value={name} onChange={setName} maxLength={60} placeholder="from the task" spellCheck={false} />
      </Field>
    </FormSheet>
  );
}
