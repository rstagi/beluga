import { useEffect, useState } from 'react';
import { STAND_IN_NOTE_MAX, standInNoteOf } from '@beluga/shared/autopilot-wait.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Button, cx } from './ui.js';
import css from './stand-in-note.module.css';

export const STAND_IN_NOTE_LABEL = 'Instructions for Never wait for me';

/**
 * Your own instructions for Full Autopilot's stand-in (the agent that answers for you on Never wait
 * for me): one text for every chat and plan, kept in Settings (`standInNote`). Optional: closed
 * until you add some, saved when you click away, and empty means none.
 */
export function useStandInNote() {
  const api = useApi();
  const saved = useApp((st) => st.prefs.standInNote ?? '');
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const save = (): void => {
    const next = standInNoteOf(text);
    if (next !== (saved || undefined)) void api.session.setPrefs({ standInNote: next ?? null });
    if (!next) setOpen(false);
  };
  const remove = (): void => {
    setText('');
    setOpen(false);
    if (saved) void api.session.setPrefs({ standInNote: null });
  };
  return { saved, text, setText, shown: open || Boolean(saved), fresh: open && !saved, add: () => setOpen(true), save, remove };
}

type Note = ReturnType<typeof useStandInNote>;

/** The text box and its line under it (what saves it, how much is left; `remove` puts a Remove there). */
export function StandInNoteField({ note, remove, className }: { note: Note; remove?: boolean; className?: string }) {
  return (
    <div className={cx(css.note, className)}>
      <textarea
        className={css.field}
        value={note.text}
        maxLength={STAND_IN_NOTE_MAX}
        placeholder="What it should favour when it answers for you, like “prefer small changes”"
        onChange={(e) => note.setText(e.target.value)}
        onBlur={note.save}
        autoFocus={note.fresh}
        aria-label={STAND_IN_NOTE_LABEL}
        spellCheck
      />
      <div className={css.bar}>
        <span>Saved when you click away. Used by every chat and plan on Never wait for me.</span>
        <span>
          {remove ? (
            <Button size="small" variant="quiet" onClick={note.remove}>
              Remove
            </Button>
          ) : null}{' '}
          {note.text.length}/{STAND_IN_NOTE_MAX}
        </span>
      </div>
    </div>
  );
}

/**
 * Under a sheet's Never wait for me (New Plan, Plan Settings, How It Runs), kept to a line: a quiet
 * link to add some, your words once saved (Edit, Remove), and the box only while you edit.
 */
export function StandInNoteInline() {
  const note = useStandInNote();
  const [editing, setEditing] = useState(false);
  if (editing || note.fresh) {
    const done = (): void => {
      note.save();
      setEditing(false);
    };
    return (
      <div className={css.inline}>
        <textarea
          className={cx(css.field, css.small)}
          value={note.text}
          maxLength={STAND_IN_NOTE_MAX}
          placeholder="What it should favour when it answers for you, like “prefer small changes”"
          onChange={(e) => note.setText(e.target.value)}
          onBlur={done}
          autoFocus
          aria-label={STAND_IN_NOTE_LABEL}
          spellCheck
        />
        <div className={css.hint}>Used by every chat and plan on Never wait for me. Settings › Agent › Autopilot has it too.</div>
      </div>
    );
  }
  if (!note.saved)
    return (
      <div className={css.inline}>
        <button type="button" className={css.link} onClick={note.add}>
          Add instructions for the stand-in
        </button>
      </div>
    );
  return (
    <div className={cx(css.inline, css.line)}>
      <span className={css.quote} title={note.saved}>
        Instructions: {note.saved}
      </span>
      <button type="button" className={css.link} onClick={() => setEditing(true)}>
        Edit
      </button>
      <button type="button" className={css.link} onClick={note.remove}>
        Remove
      </button>
    </div>
  );
}
