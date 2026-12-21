import { useState } from 'react';
import { DEFAULT_STAGES, ISSUE_STATUSES, type IssueStatus, MAX_STAGES, MAX_STAGE_NAME, STATUS_INFO, type Stage, pipelineProblem } from '@beluga/core/board/model.js';
import { FormSheet, Popup, TextInput } from '../components/FormSheet.js';
import { Button, IconButton } from '../components/ui.js';
import { toast, useApp, useBeluga } from '../lib/beluga.js';
import { StatusIcon } from './marks.js';
import { usePipeline, useTaskActions } from './use-tasks.js';
import p from './PipelineSheet.module.css';

/** A stage being edited: a new one has no id yet (the core gives it one); `key` keeps its row while it moves. */
interface Row {
  readonly key: string;
  readonly id?: string;
  readonly name: string;
  readonly status: IssueStatus;
}

let rows = 0;
const toRows = (stages: readonly Stage[]): Row[] => stages.map((s) => ({ key: `r${++rows}`, id: s.id, name: s.name, status: s.status }));

const KINDS = ISSUE_STATUSES.map((s) => ({ value: s, label: STATUS_INFO[s].label }));

/**
 * Pipeline: a board's stages, in order. Each stage is a column on the board and a group in
 * the list, and works like the status it stands on. A board synced with Linear or Jira doesn't get
 * here: its tracker's workflow is the pipeline.
 */
export function PipelineSheet({ boardId, close }: { boardId: string; close: () => void }) {
  const { client } = useBeluga();
  const { api, act } = useTaskActions();
  const saved = usePipeline(boardId);
  const [list, setList] = useState(() => toRows(saved));
  // A Plastic project's board: what a finished task does (merge, or a Plastic code review).
  const plastic = useApp((s) => s.projects.find((x) => x.id === boardId)?.plastic?.native === true);
  const savedFinish = useApp((s) => s.board.projects[boardId]?.plasticFinish ?? 'merge');
  const [finish, setFinish] = useState<'merge' | 'review'>(savedFinish);
  const problem = pipelineProblem(list);
  const set = (key: string, patch: Partial<Row>): void => setList((l) => l.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const moveBy = (at: number, by: number): void =>
    setList((l) => {
      const next = [...l];
      const [row] = next.splice(at, 1);
      next.splice(at + by, 0, row!);
      return next;
    });
  const sameStages = list.length === saved.length && list.every((r, n) => r.id === saved[n]!.id && r.name.trim() === saved[n]!.name && r.status === saved[n]!.status);
  const unchanged = sameStages && finish === savedFinish;
  return (
    <FormSheet
      title="Pipeline"
      icon="columns"
      intro="The stages tasks on this board move through: a column each on the board, a group in the list. Each stage works like the status it’s on, so a task Beluga starts, sends for review or merges lands in that status’s first stage."
      submitLabel="Save"
      width={600}
      scrolls
      canSubmit={!problem && !unchanged}
      onCancel={close}
      footer={<Button size="small" disabled={list.length === DEFAULT_STAGES.length && list.every((r, n) => r.id === DEFAULT_STAGES[n]!.id && r.name === DEFAULT_STAGES[n]!.name)} onClick={() => setList(toRows(DEFAULT_STAGES))}>Use the Built-in Stages</Button>}
      onSubmit={async () => {
        if (finish !== savedFinish && (await act(() => api.setFinish(boardId, finish).then(() => true))) !== true) return;
        const done = sameStages || (await act(() => api.setPipeline(boardId, list.map((r) => ({ ...(r.id ? { id: r.id } : {}), name: r.name.trim(), status: r.status })))));
        if (!done) return;
        close();
        toast(client, 'The board’s pipeline is saved', 'success');
      }}
    >
      <ol className={p.stages} aria-label="Stages">
        {list.map((row, n) => (
          <li key={row.key} className={p.stage}>
            <StatusIcon status={row.status} />
            <TextInput className={p.name} aria-label="Stage name" value={row.name} maxLength={MAX_STAGE_NAME} placeholder="Stage name" invalid={!row.name.trim()} onChange={(name) => set(row.key, { name })} />
            <Popup label="Works like" value={row.status} options={KINDS} onChange={(status) => set(row.key, { status })} />
            <IconButton size="small" icon="chevronUp" label={`Move ${row.name || 'stage'} up`} disabled={n === 0} onClick={() => moveBy(n, -1)} />
            <IconButton size="small" icon="chevronDown" label={`Move ${row.name || 'stage'} down`} disabled={n === list.length - 1} onClick={() => moveBy(n, 1)} />
            <IconButton size="small" icon="trash" label={`Remove ${row.name || 'stage'}`} onClick={() => setList((l) => l.filter((r) => r.key !== row.key))} />
          </li>
        ))}
      </ol>
      <div className={p.foot}>
        <Button size="small" icon="plus" disabled={list.length >= MAX_STAGES} onClick={() => setList((l) => [...l, { key: `r${++rows}`, name: '', status: 'in_progress' }])}>
          Add Stage
        </Button>
        {problem ? <span className={p.problem} role="alert">{problem}</span> : null}
      </div>
      {plastic ? (
        <div className={p.foot}>
          <Popup
            label="Finished tasks"
            value={finish}
            options={[
              { value: 'merge', label: 'Merge into their branch' },
              { value: 'review', label: 'Request a Plastic review' },
            ]}
            onChange={setFinish}
          />
        </div>
      ) : null}
    </FormSheet>
  );
}
