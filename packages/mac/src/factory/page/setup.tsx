import { useCallback, useEffect, useState } from 'react';
import { type FactoryTool, type FactoryView, SetupChecklist } from '@beluga/shared/factory.js';
import { Button, Dot } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { useFactoryCall } from './use-factory-call.js';
import s from '../../dialogs/settings.module.css';
import p from './page.module.css';

/**
 * Set Up (BLG-1557), behind the factory page's •••: a checklist with each line's state in plain words
 * (tools, its own sign-ins, models, projects, Slack), the tools of the fixed list with Install, projects
 * added by their git URL, and each project's variables: names shown, a value typed into the secret
 * field and never shown again. Admins act; a member reads it, so they know why something can't run.
 */

const TONE = { ok: 'ok', missing: 'warn', unknown: 'muted' } as const;
const LINE_WORDS = { tools: 'Tools', signIns: 'Sign-ins', models: 'Models', projects: 'Projects', slack: 'Slack' } as const;

type Installed = { readonly state: string; readonly command?: string; readonly why?: string };

const isChecklist = (v: unknown): v is SetupChecklist => SetupChecklist.safeParse(v).success;

export function SetupSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const admin = factory.you.role === 'admin';
  const [list, setList] = useState<SetupChecklist>();
  const [said, setSaid] = useState<string>();
  const [url, setUrl] = useState('');

  // Only a whole checklist: an older factory (or the demo) answering something else leaves it at Checking…, never a crash.
  const load = useCallback(() => void call('factory.setup.status', [factory.id]).then((v) => isChecklist(v) && setList(v)), [call, factory.id]);
  useEffect(load, [load]);

  const install = (tool: FactoryTool): void => {
    setSaid(`Installing ${tool}…`);
    void call('factory.setup.install', [factory.id, tool]).then((v) => {
      const r = v as Installed | undefined;
      setSaid(r?.state === 'needsAdmin' ? `${r.why} The command: ${r.command}` : r?.why ?? (r ? `${tool}: ${r.state}` : undefined));
      load();
    });
  };
  const addProject = (): void => {
    const u = url.trim();
    if (!u) return;
    setUrl('');
    void call('factory.setup.addProject', [factory.id, u], 'Adding it: it is cloned and made ready there.').then(load);
  };

  return (
    <Sheet title={`Set Up ${factory.name}`} subtitle={admin ? 'What it has, and what it still needs.' : 'What it has, and what it still needs. Ask an admin to change it.'} icon="wrench" close={close}>
      {!list ? (
        <div className={p.dim}>Checking…</div>
      ) : (
        <div className={p.stack}>
          <div className={p.list} role="list" aria-label="Checklist">
            {list.lines.map((l) => (
              <div key={l.id} className={p.row} role="listitem" data-setup-line={l.id}>
                <Dot tone={TONE[l.state]} />
                <span className={p.rowText}>
                  <span className={p.rowTitle}>{LINE_WORDS[l.id]}</span>
                  <span className={p.dim}>{l.words}</span>
                </span>
              </div>
            ))}
          </div>
          <span className={p.sectionTitle}>Tools</span>
          <div className={p.list} role="list" aria-label="Tools">
            {list.tools.map((t) => (
              <div key={t.id} className={p.row} role="listitem">
                <Dot tone={t.there ? 'ok' : 'muted'} />
                <span className={p.rowText}>{t.label}</span>
                {!t.there && admin ? (
                  <Button size="small" onClick={() => install(t.id)}>
                    Install
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
          {said ? <div className={p.dim}>{said}</div> : null}
          <span className={p.sectionTitle}>Projects</span>
          {admin ? (
            <div className={p.row}>
              <input className={s.text} aria-label="A git URL" placeholder="https://github.com/acme/api" value={url} onChange={(e) => setUrl(e.target.value)} />
              <Button size="small" variant="primary" disabled={!url.trim()} onClick={addProject}>
                Add Project
              </Button>
            </div>
          ) : null}
          {list.adding.map((a) => (
            <div key={a.id} className={p.dim}>
              {a.origin}: {a.words}
            </div>
          ))}
          {list.projects.map((pr) => (
            <ProjectVariables key={pr.id} factory={factory} project={pr} admin={admin} onSet={load} />
          ))}
          {list.history.length ? (
            <>
              <span className={p.sectionTitle}>History</span>
              {list.history.slice(-10).reverse().map((h) => (
                <div key={`${h.at}-${h.what}`} className={p.dim}>
                  {new Date(h.at).toLocaleString()} · {h.by}: {h.what}
                </div>
              ))}
            </>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}

/** A project's variables there: names only, and the secret field to set one. */
function ProjectVariables({ factory, project, admin, onSet }: { readonly factory: FactoryView; readonly project: SetupChecklist['projects'][number]; readonly admin: boolean; readonly onSet: () => void }) {
  const call = useFactoryCall();
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [pasting, setPasting] = useState(false);
  const [dotenv, setDotenv] = useState('');
  const importEnv = (): void => {
    const text = dotenv;
    setDotenv('');
    setPasting(false);
    void call('factory.setup.importEnv', [factory.id, project.id, text], 'Its variables are set there.').then(onSet);
  };
  const ok = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && value.length > 0;
  const set = (): void => {
    const typed = value;
    setValue('');
    void call('factory.setup.setVariable', [factory.id, project.id, name, typed], `${name} is set there.`).then(onSet);
    setName('');
  };
  return (
    <div className={p.stack}>
      <span className={p.rowTitle}>{project.name}</span>
      <span className={p.dim}>{project.variables.length ? project.variables.join(', ') : 'No variables yet.'} Everyone on the factory can read them.</span>
      {admin ? (
        <div className={p.row}>
          <input className={s.text} aria-label="Variable name" placeholder="NAME" value={name} onChange={(e) => setName(e.target.value.trim())} />
          <input className={s.text} type="password" autoComplete="off" aria-label={`Value of ${name || 'the variable'}`} placeholder="Its value (never shown again)" value={value} onChange={(e) => setValue(e.target.value)} />
          <Button size="small" disabled={!ok} onClick={set}>
            Set
          </Button>
          <Button size="small" variant="quiet" onClick={() => setPasting(!pasting)}>
            Paste a .env…
          </Button>
        </div>
      ) : null}
      {admin && pasting ? (
        <div className={p.row}>
          <textarea className={s.text} aria-label={`A .env for ${project.name}`} placeholder="NAME=value, one per line. Only the names are shown again." rows={4} spellCheck={false} autoComplete="off" value={dotenv} onChange={(e) => setDotenv(e.target.value)} />
          <Button size="small" disabled={!dotenv.trim()} onClick={importEnv}>
            Set Them
          </Button>
        </div>
      ) : null}
    </div>
  );
}
