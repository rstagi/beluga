import { type ReactNode, useState } from 'react';
import { extraWhy } from '@beluga/shared/copy-choice.js';
import type { PlanDone } from '@beluga/shared/plan-done.js';
import { Field, Popup, SourceTag, TextArea } from '../../components/FormSheet.js';
import { useApi } from '../../lib/beluga.js';

type Choice = 'auto' | PlanDone['do'];

const OPTIONS: ReadonlyArray<{ value: Choice; label: string; description: string }> = [
  { value: 'auto', label: 'Automatic', description: 'A pull request on GitHub, else merge into main here' },
  { value: 'pr', label: 'Open a pull request', description: 'One pull request for the whole plan' },
  { value: 'merge', label: 'Merge into main here', description: 'The plan’s branch merges into the main folder' },
  { value: 'status', label: 'Move its tasks', description: 'To In Review or Done; a synced tracker such as Jira follows' },
  { value: 'agent', label: 'Ask the agent', description: 'Your agent does the steps you write here' },
];

export interface PlanDoneFields {
  readonly fields: ReactNode;
  readonly changed: boolean;
  readonly valid: boolean;
  readonly save: () => void;
}

/**
 * What the project's plans do once every milestone passed, in Project Settings › General.
 * Always the team's: it goes in beluga.json, where an agent can set it too.
 */
export function usePlanDoneField(project: { readonly id: string; readonly scripts?: { readonly planDone?: PlanDone }; readonly plastic?: unknown; readonly sync?: { readonly upstream?: unknown } } | undefined): PlanDoneFields {
  const api = useApi();
  // A project kept on Plastic: no pull request to open, so that choice stays, greyed, and says why.
  const noPr = extraWhy(project, 'planPr');
  const options = noPr ? OPTIONS.map((o) => (o.value === 'pr' ? { ...o, description: noPr, disabled: true } : o.value === 'auto' ? { ...o, description: 'Merge the plan’s branch on Plastic' } : o.value === 'merge' ? { ...o, label: 'Merge on Plastic', description: 'The plan’s branch merges into the branch your tasks start from' } : o)) : OPTIONS;
  const saved = project?.scripts?.planDone;
  const [choice, setChoice] = useState<Choice>(saved?.do ?? 'auto');
  const [status, setStatus] = useState<'in_review' | 'done'>(saved?.do === 'status' ? saved.status : 'in_review');
  const [prompt, setPrompt] = useState(saved?.do === 'agent' ? saved.prompt : '');
  const next: PlanDone | null = choice === 'auto' ? null : choice === 'status' ? { do: 'status', status } : choice === 'agent' ? { do: 'agent', prompt: prompt.trim() } : { do: choice };
  const changed = JSON.stringify(next ?? null) !== JSON.stringify(saved ?? null);
  const valid = choice !== 'agent' || prompt.trim().length > 0;
  const fields = (
    <>
      <Field label="When a plan is ready" htmlFor="plan-done" hint={noPr ? "What happens once every milestone of a plan passed. Saved in beluga.json for everyone (check the file in)." : "What happens once every milestone of a plan passed. Saved in beluga.json for everyone (commit the file)."} aside={<SourceTag tone={changed ? 'team' : saved ? 'team' : 'guess'}>{changed ? 'Will go in beluga.json' : saved ? 'beluga.json' : 'Built-in'}</SourceTag>}>
        <Popup<Choice> id="plan-done" value={choice} onChange={setChoice} options={options} />
      </Field>
      {choice === 'status' ? (
        <Field label="Move them to" htmlFor="plan-done-status">
          <Popup<'in_review' | 'done'> id="plan-done-status" value={status} onChange={setStatus} options={[{ value: 'in_review', label: 'In Review' }, { value: 'done', label: 'Done' }]} />
        </Field>
      ) : null}
      {choice === 'agent' ? (
        <Field label="Steps" htmlFor="plan-done-prompt" hint="For example: check in to Plastic, open a code review, and move the Jira epic to QA.">
          <TextArea id="plan-done-prompt" value={prompt} onChange={setPrompt} rows={3} />
        </Field>
      ) : null}
    </>
  );
  return { fields, changed, valid, save: () => void (project && changed && valid && api.projects.setPlanDone(project.id, next)) };
}
