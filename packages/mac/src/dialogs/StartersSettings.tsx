import { useEffect, useMemo, useRef, useState } from 'react';
import { STARTERS_MAX, STARTER_BODY_MAX, STARTER_TITLE_MAX, type Starter, type StarterScope, newStarterId, scopeLabel } from '@beluga/shared/starters.js';
import { Icon } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { Button, Tip, cx } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { settingAnchor } from '../lib/settings-search.js';
import { PickMenu } from '../tasks/PickMenu.js';
import { Select, Switch } from './settings-controls.js';
import st from './starters.module.css';

/**
 * Settings › Starter Prompts (BLG-1510): what goes with the first message of each new chat or
 * worktree, grouped by where it goes (everywhere, Chats, each project). Each can be on (it goes
 * along unless you leave it out in the box) or off (kept, and offered in the box), edited in place,
 * or moved to another place.
 */

/** Where a section's prompts go, as a pop-up's value. */
type ScopeKey = 'all' | 'chats' | `p:${string}`;
const keyOf = (scope: StarterScope): ScopeKey => (scope.kind === 'project' ? `p:${scope.project}` : scope.kind);
const scopeOf = (key: ScopeKey): StarterScope => (key === 'all' ? { kind: 'all' } : key === 'chats' ? { kind: 'chats' } : { kind: 'project', project: key.slice(2) });

/** Opened from a box's Starter prompts: this place's section, a new prompt in it when `add`. */
interface Intent {
  readonly scope: StarterScope;
  readonly add?: boolean;
}
let intent: Intent | undefined;

/** Open Settings › Starter Prompts at a place (from a new chat's or worktree's box). */
export function openStarters(patch: (p: { settings: 'starters' }) => void, next: Intent): void {
  intent = next;
  patch({ settings: 'starters' });
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function StartersSettings() {
  const api = useApi();
  const { client } = useBeluga();
  const starters = useApp((s) => s.prefs.starters);
  const projects = useApp((s) => s.projects.filter((p) => p.root).map((p) => ({ id: p.id, name: p.name })), (a, b) => a.length === b.length && a.every((p, i) => p.id === b[i]?.id && p.name === b[i]?.name));
  // The one open for editing (a new one has no row in the list until it's saved).
  const [editing, setEditing] = useState<string | undefined>();
  const [draft, setDraft] = useState<Starter | undefined>();
  // Projects shown without a prompt of their own yet: picked with "Another project".
  const [shown, setShown] = useState<readonly string[]>([]);

  const save = (next: readonly Starter[]): Promise<void> => api.session.setPrefs({ starters: [...next] }).catch((err: unknown) => toast(client, `Couldn’t save the starter prompts: ${errorText(err)}`, 'error'));
  const add = (scope: StarterScope): void => {
    if (starters.length >= STARTERS_MAX) return toast(client, `You have ${STARTERS_MAX} starter prompts, the most Beluga keeps. Delete one to add another.`, 'warn');
    const made: Starter = { id: newStarterId(starters), title: '', body: '', scope, on: true };
    setDraft(made);
    setEditing(made.id);
    if (scope.kind === 'project') setShown((was) => (was.includes(scope.project) ? was : [...was, scope.project]));
  };

  // Opened from a box: that place's section is there, with a new prompt when asked.
  useEffect(() => {
    const wanted = intent;
    intent = undefined;
    if (!wanted) return;
    if (wanted.scope.kind === 'project') {
      const name = wanted.scope.project;
      setShown((was) => (was.includes(name) ? was : [...was, name]));
    }
    if (wanted.add) add(wanted.scope);
    requestAnimationFrame(() => document.querySelector(`[data-starter-scope="${CSS.escape(keyOf(wanted.scope))}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }, []);

  const sections = useMemo(() => {
    const named = new Set([...starters.flatMap((s) => (s.scope.kind === 'project' ? [s.scope.project] : [])), ...shown, ...(draft?.scope.kind === 'project' ? [draft.scope.project] : [])]);
    const listed = projects.filter((p) => named.has(p.name));
    // A prompt for a project no longer here still shows (its project may come back).
    const gone = [...named].filter((n) => !projects.some((p) => p.name === n)).map((n) => ({ id: '', name: n }));
    return [...listed, ...gone];
  }, [starters, shown, projects, draft]);
  const others = projects.filter((p) => !sections.some((x) => x.name === p.name));

  const scopes: Array<{ value: ScopeKey; label: string }> = [{ value: 'all', label: 'Everywhere' }, { value: 'chats', label: 'Chats' }, ...projects.map((p) => ({ value: `p:${p.name}` as ScopeKey, label: p.name }))];
  const close = (): void => {
    setEditing(undefined);
    setDraft(undefined);
  };
  const editor = (s: Starter) => (
    <StarterEditor
      key={s.id}
      starter={s}
      scopes={scopes}
      fresh={!starters.some((x) => x.id === s.id)}
      onCancel={close}
      onSave={(next) => {
        const exists = starters.some((x) => x.id === next.id);
        void save(exists ? starters.map((x) => (x.id === next.id ? next : x)) : [...starters, next]).then(close);
      }}
      onDelete={() =>
        openSheet({ kind: 'confirm', title: `Delete “${s.title || 'this starter prompt'}”?`, message: 'New chats and worktrees won’t get it any more. Conversations it already went to keep it.', confirm: 'Delete', destructive: true, run: () => void save(starters.filter((x) => x.id !== s.id)).then(close) })
      }
    />
  );
  const section = (scope: StarterScope, title: string, mark: React.ReactNode) => {
    const here = starters.filter((s) => keyOf(s.scope) === keyOf(scope));
    const adding = draft && !starters.some((x) => x.id === draft.id) && keyOf(draft.scope) === keyOf(scope) ? draft : undefined;
    const on = here.filter((s) => s.on).length;
    return (
      <section key={keyOf(scope)} className={st.section} data-starter-scope={keyOf(scope)} data-setting-group={scope.kind === 'project' ? undefined : settingAnchor(title)}>
        <header className={st.head}>
          <span className={st.mark}>{mark}</span>
          <span className={st.title}>{title}</span>
          {here.length ? <span className={st.count}>{on === here.length ? `${on} on` : `${on} of ${here.length} on`}</span> : null}
          <span className={st.flex} />
          <Tip label={`Add a prompt for ${scope.kind === 'all' ? 'everywhere' : scope.kind === 'chats' ? 'chats' : scope.project}`}>
            <button type="button" className={st.edit} aria-label={`New starter prompt: ${title}`} onClick={() => add(scope)} disabled={Boolean(draft)}>
              <Icon name="plus" size={13} />
            </button>
          </Tip>
        </header>
        {here.length || adding ? (
          <div className={st.list}>
            {here.map((s) =>
              editing === s.id ? (
                editor(draft ?? s)
              ) : (
                <div key={s.id} className={cx(st.item, !s.on && st.itemOff)}>
                  <Switch label={s.on ? `${s.title}: on` : `${s.title}: off`} on={s.on} onChange={(v) => void save(starters.map((x) => (x.id === s.id ? { ...x, on: v } : x)))} />
                  <button type="button" className={st.itemText} title={s.body.trim()} onClick={() => (setDraft(s), setEditing(s.id))} disabled={Boolean(draft)}>
                    <span className={st.itemTitle}>{s.title}</span>
                    <span className={st.itemBody}>{s.body.trim().split('\n')[0]}</span>
                  </button>
                </div>
              ),
            )}
            {adding ? editor(adding) : null}
          </div>
        ) : null}
      </section>
    );
  };

  return (
    <div className={st.pane}>
      <p className={st.lead}>Sent after your first message in each new chat or worktree. Off: kept, not sent.</p>
      {section({ kind: 'all' }, 'Everywhere', <Icon name="globe" size={13} />)}
      {section({ kind: 'chats' }, 'Chats', <Icon name="chat" size={13} />)}
      {sections.map((p) => section({ kind: 'project', project: p.name }, p.name, p.id ? <ProjectIcon id={p.id} name={p.name} size={15} /> : <Icon name="folder" size={13} />))}
      {others.length ? (
        <PickMenu<string>
          label="Add starter prompts for a project"
          choices={others.map((p) => ({ value: p.name, label: p.name, mark: <ProjectIcon id={p.id} name={p.name} size={14} /> }))}
          chosen={[]}
          placeholder="Find a project…"
          onPick={(name) => add({ kind: 'project', project: name })}
        >
          <button type="button" className={st.another} aria-label="Add starter prompts for a project" disabled={Boolean(draft)}>
            <span className={st.mark}>
              <Icon name="plus" size={13} />
            </span>
            <span>Add a project</span>
          </button>
        </PickMenu>
      ) : null}
    </div>
  );
}

function StarterEditor({ starter, scopes, fresh, onSave, onCancel, onDelete }: { starter: Starter; scopes: ReadonlyArray<{ value: ScopeKey; label: string }>; fresh: boolean; onSave: (s: Starter) => void; onCancel: () => void; onDelete: () => void }) {
  const [title, setTitle] = useState(starter.title);
  const [body, setBody] = useState(starter.body);
  const [where, setWhere] = useState<ScopeKey>(keyOf(starter.scope));
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => (fresh ? titleRef : bodyRef).current?.focus(), []);
  // Grows with what you write, up to a good screenful.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 64), 280)}px`;
  }, [body]);
  const ready = Boolean(title.trim() && body.trim());
  const done = (): void => {
    if (ready) onSave({ ...starter, title: title.trim().slice(0, STARTER_TITLE_MAX), body: body.trim(), scope: scopeOf(where) });
  };
  // A place that isn't offered (a project gone from Beluga) stays as it is.
  const options = scopes.some((s) => s.value === where) ? scopes : [...scopes, { value: where, label: scopeLabel(starter.scope) }];
  return (
    <div
      className={st.editor}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onCancel();
        }
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          done();
        }
      }}
    >
      <input ref={titleRef} className={st.titleField} value={title} maxLength={STARTER_TITLE_MAX} placeholder="Name, like Testing rules" onChange={(e) => setTitle(e.target.value)} aria-label="Name" />
      <textarea
        ref={bodyRef}
        className={st.bodyField}
        value={body}
        maxLength={STARTER_BODY_MAX}
        placeholder="What your agent should always know here"
        onChange={(e) => setBody(e.target.value)}
        aria-label="Prompt"
        spellCheck
      />
      <div className={st.editorBar}>
        <span className={st.whereLabel}>For</span>
        <Select<ScopeKey> label="Where it goes" value={where} options={options} onChange={setWhere} size="small" />
        <span className={st.flex} />
        {fresh ? null : (
          <Button size="small" variant="quiet" tone="error" icon="trash" onClick={onDelete}>
            Delete
          </Button>
        )}
        <Button size="small" variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="small" variant="primary" onClick={done} disabled={!ready}>
          {fresh ? 'Add' : 'Save'}
        </Button>
      </div>
    </div>
  );
}
