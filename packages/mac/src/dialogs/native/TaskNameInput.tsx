import { slugify } from '@beluga/agent/namer.js';
import { PLASTIC_TASK_NAME, TASK_NAME_DEFAULT, TASK_NAME_MAX, taskNameText } from '@beluga/shared/naming.js';
import { type ReactNode, useRef } from 'react';
import { Icon } from '../../components/Icon.js';
import { TextInput } from '../../components/FormSheet.js';
import s from './task-name.module.css';

/** What the chips put in the rule: nobody has to know the {key} / {title} spelling. */
const PARTS = [
  { token: '{key}', label: 'Task key' },
  { token: '{title}', label: 'Task title' },
] as const;

/** A sample task, so the rule shows the name it makes. */
const SAMPLE = { key: 'BLG-12', title: 'Fix the login redirect' };

/** The worktree name a rule gives a task: as the board names it when it starts one (work.ts). */
export const taskNamePreview = (rule: string, plastic = false): string => slugify(taskNameText(rule, SAMPLE, plastic)).slice(0, 48);

interface Props {
  readonly value: string;
  readonly onChange: (v: string) => void;
  readonly invalid: boolean;
  /** Where the rule comes from, beside the field as on the other rows. */
  readonly aside?: ReactNode;
  /** A project on Plastic: with no rule a task is named by its key alone. */
  readonly plastic?: boolean;
}

/** The task worktree name rule (BLG-1200): a field, chips that put a task's key or title in it, and the name it makes. */
export function TaskNameInput({ value, onChange, invalid, aside, plastic = false }: Props) {
  const input = useRef<HTMLInputElement>(null);

  // At the caret (or over the selection), with a space between it and the words around it.
  const insert = (token: string): void => {
    const el = input.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const spaceBefore = before && !/[\s\-_/]$/.test(before) ? ' ' : '';
    const spaceAfter = after && !/^[\s\-_/]/.test(after) ? ' ' : '';
    const piece = `${spaceBefore}${token}${spaceAfter}`;
    const next = `${before}${piece}${after}`.slice(0, TASK_NAME_MAX);
    onChange(next);
    const caret = Math.min(before.length + piece.length, next.length);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  };

  return (
    <div className={s.wrap}>
      <div className={s.field}>
        <TextInput ref={input} id="naming-task" value={value} onChange={onChange} mono invalid={invalid} placeholder={plastic ? PLASTIC_TASK_NAME : TASK_NAME_DEFAULT} maxLength={TASK_NAME_MAX} />
        {aside}
      </div>
      <div className={s.row}>
        <span className={s.lead}>Add</span>
        {PARTS.map((p) => (
          <button key={p.token} type="button" className={s.chip} onClick={() => insert(p.token)} title={`Puts ${p.token} in the name`}>
            <Icon name="plus" size={11} />
            {p.label}
          </button>
        ))}
      </div>
      <div className={s.preview} aria-live="polite">
        {invalid ? (
          <span className={s.error}>Add the task key or title, so each task gets its own name.</span>
        ) : (
          <>
            For {SAMPLE.key} “{SAMPLE.title}”: <code className={s.name}>{taskNamePreview(value, plastic)}</code>
          </>
        )}
      </div>
    </div>
  );
}
