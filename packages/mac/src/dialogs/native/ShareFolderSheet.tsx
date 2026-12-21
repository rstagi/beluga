import { baseName as lastPart, isAbsolutePath } from '@beluga/shared/os-path.js';
import { useEffect, useState } from 'react';
import type { MyShare } from '@beluga/core/store.js';
import { Icon } from '../../components/Icon.js';
import { Avatar, Button, cx } from '../../components/ui.js';
import { canPickFolders, inApp } from '../../lib/boot.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { pickFolders } from '../../lib/projects.js';
import type { MenuKind } from '@beluga/ui/menus.js';
import { Check, Choice, Field, Section, Sheet, Tag, tilde } from './parts.js';
import s from './sharing.module.css';
import f from './share.module.css';

type Who = 'all' | 'some';
/** What the people it's shared with can do (BLG-1313): look and save copies, or add, change and remove (a synced folder). */
type Can = 'look' | 'sync';

// "Share a folder with bob…" opens this sheet with bob already ticked.
let preset: readonly string[] | undefined;

/** The next Share a Folder sheet starts with only these people ticked. */
export function presetShareWith(...peerIds: string[]): void {
  preset = peerIds;
}

const norm = (p: string): string => (p.length > 1 && !/^[A-Za-z]:[\\/]$/.test(p) ? p.replace(/[\\/]+$/, '') : p);
const baseName = (p: string): string => lastPart(p) || p;
/** A long path with its middle left out: "/private/var/…/beluga-demo-4y/landing". */
const shortPath = (p: string): string => (p.length > 56 ? `${p.slice(0, 18)}…${p.slice(-36)}` : p);

/**
 * Share a folder: pick it (the Open panel, a project, or a path), who sees it, and whether your
 * Claude may edit there. What you share now is listed underneath, each one click to stop.
 */
export function ShareFolderSheet({ menu, close }: { readonly menu: Extract<MenuKind, { kind: 'share_folder' | 'share_who' }>; readonly close: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const home = useApp((st) => st.home);
  const selfId = useApp((st) => st.selfId);
  const peers = useApp((st) => st.peers);
  const friends = useApp((st) => st.network.friends);
  const projects = useApp((st) => st.projects);
  const mine = useApp((st) => st.myShares);
  const inRoom = peers.filter((p) => p.peerId !== selfId);
  // The room's people and your friends: friends get it over the network, with no room needed.
  const people = [...inRoom.map((p) => ({ peerId: p.peerId, name: p.name, friend: friends.some((f) => f.peerId === p.peerId) })), ...friends.filter((f) => !inRoom.some((p) => p.peerId === f.peerId)).map((f) => ({ peerId: f.peerId, name: f.name, friend: true }))];
  const [path, setPath] = useState(() => (menu.kind === 'share_who' ? tilde(home, menu.dir) : ''));
  const [who, setWho] = useState<Who>(() => (preset?.length || !inRoom.length ? 'some' : 'all'));
  const [only, setOnly] = useState<ReadonlySet<string>>(() => {
    const picked = new Set(preset ?? []);
    preset = undefined;
    return picked;
  });
  const [writable, setWritable] = useState(false);
  const [can, setCan] = useState<Can>('look');
  // A folder picked (Open panel, a project, a shared one) shows as a folder; typing a path is the other way.
  const [typing, setTyping] = useState(() => menu.kind !== 'share_who');
  const pickPath = (p: string): void => {
    setPath(tilde(home, p));
    setTyping(false);
  };
  const dir = path.trim() === '~' ? home : /^~[\\/]/.test(path.trim()) ? `${home}${path.trim().slice(1)}` : path.trim();
  const existing = mine.find((x) => norm(x.root) === norm(dir));
  const ready = isAbsolutePath(dir) && (who === 'all' || only.size > 0);
  const suggestions = projects.filter((p) => p.root && !mine.some((x) => norm(x.root) === norm(p.root))).slice(0, 8);
  const nameOf = (id: string): string => people.find((p) => p.peerId === id)?.name ?? 'someone who left';

  const choose = async (): Promise<void> => {
    const picked = await pickFolders('Choose a folder to share');
    if (picked?.[0]) pickPath(picked[0]);
  };
  const edit = (x: MyShare): void => {
    pickPath(x.root);
    setWho(x.private ? 'some' : 'all');
    setOnly(new Set(x.allowed ?? []));
    setWritable(Boolean(x.writable));
    setCan(x.sync ? 'sync' : 'look');
  };
  // Manage Sharing… on a folder shared now: the sheet starts from how it's shared.
  useEffect(() => {
    const x = menu.kind === 'share_who' ? mine.find((m) => norm(m.root) === norm(menu.dir)) : undefined;
    if (x) edit(x);
  }, []);
  const share = (): void => {
    if (!ready) return;
    api.session.shareFolder(dir, writable, who === 'some' ? [...only] : undefined, { sync: can === 'sync' }).then(
      // Shared (it's in the list now): ready for the next one. Otherwise Beluga said why.
      () => {
        if (!client.store.getState().myShares.some((x) => norm(x.root) === norm(dir))) return;
        setPath('');
        setTyping(true);
      },
      (err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'),
    );
  };
  const toggle = (id: string, on: boolean): void => setOnly((x) => (on ? new Set([...x, id]) : new Set([...x].filter((y) => y !== id))));

  return (
    <Sheet
      title="Share a Folder"
      subtitle="Friends find it in their Files. Shared to sync, it stays the same on both computers. Secrets like .env files and keys are never shared."
      icon="share"
      wide
      close={close}
      onReturn={share}
      footer={
        <>
          <span />
          <Button onClick={close}>Done</Button>
          <Button variant="primary" icon="share" disabled={!ready} onClick={share}>
            {existing ? 'Update Sharing' : 'Share'}
          </Button>
        </>
      }
    >
      <Field label="Folder" htmlFor="share-path">
        {typing || !dir ? (
          <div className={f.pathRow}>
            <span className={f.pathIcon}>
              <Icon name="folder" size={14} />
            </span>
            <input id="share-path" className={cx(s.input, f.path)} value={path} placeholder={canPickFolders() ? 'Choose a folder, or type its path' : '~/path/to/folder'} spellCheck={false} aria-label="Folder path" autoFocus={!inApp()} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), share())} />
            {canPickFolders() ? <Button onClick={() => void choose()}>Choose…</Button> : null}
          </div>
        ) : (
          <div className={f.folder} aria-label={`Folder: ${path}`}>
            <span className={f.folderTile}>
              <Icon name="folder" size={17} />
            </span>
            <span className={f.folderText}>
              <strong>{baseName(dir)}</strong>
              <span title={path}>{shortPath(path)}</span>
            </span>
            {canPickFolders() ? (
              <Button onClick={() => void choose()}>
                Choose…
              </Button>
            ) : null}
            <Button variant="quiet" onClick={() => setTyping(true)}>
              Edit Path
            </Button>
          </div>
        )}
        {suggestions.length ? (
          <div className={f.chips} aria-label="Your projects">
            {suggestions.map((p) => (
              <button key={p.id} type="button" className={cx(f.chip, norm(dir) === norm(p.root) && f.chipOn)} onClick={() => pickPath(p.root)} title={tilde(home, p.root)}>
                {p.name}
              </button>
            ))}
          </div>
        ) : null}
        {existing ? <span className={s.hint}>Shared now as “{existing.name}”. Sharing it again changes who sees it.</span> : null}
      </Field>
      <Field label="Who sees it">
        <Choice<Who>
          label="Who sees it"
          value={who}
          options={[
            { value: 'all', label: 'Everyone in the room', icon: 'people' },
            { value: 'some', label: 'Only…', icon: 'person' },
          ]}
          onChange={setWho}
        />
        {who === 'some' ? (
          people.length ? (
            <div className={f.people}>
              {people.map((p) => (
                <label key={p.peerId} className={f.person}>
                  <input type="checkbox" checked={only.has(p.peerId)} onChange={(e) => toggle(p.peerId, e.target.checked)} />
                  <Avatar name={p.name} id={p.peerId} size={18} />
                  <span>{p.name}</span>
                  {p.friend ? <Tag tone="muted">friend</Tag> : null}
                </label>
              ))}
            </div>
          ) : (
            <span className={s.hint}>No friends or room yet. Add a friend first.</span>
          )
        ) : (
          <span className={s.hint}>{inRoom.length ? `${inRoom.map((p) => p.name).join(', ')} and anyone who joins later.` : 'Everyone who joins the room.'}</span>
        )}
        {who === 'some' && people.some((p) => p.friend && only.has(p.peerId)) ? <span className={s.hint}>Friends find it in their Files, even when no room is open. Secrets never go.</span> : null}
      </Field>
      <Field label="They can">
        <Choice<Can>
          label="They can"
          value={can}
          options={[
            { value: 'look', label: 'Look and save copies', icon: 'eye' },
            { value: 'sync', label: 'Add, change and remove', icon: 'sync' },
          ]}
          onChange={setCan}
        />
        <span className={s.hint}>
          {can === 'sync'
            ? 'A synced folder: they can link it to a folder on their computer, and adds, changes and deletes go both ways while you’re both online. What they remove goes to your Trash.'
            : 'Read-only: nothing in it changes. They can open its files in Beluga and save copies.'}
        </span>
      </Field>
      <Field label="Your agent">
        <Check checked={writable} onChange={setWritable} label="Your agent may edit files here" detail={writable ? 'When friends ask your agent, it can change files in this folder.' : 'Read-only: nothing in it changes.'} />
      </Field>
      <Section title="Shared now">
        <div className={s.list} role="list" aria-label="Shared folders">
          {mine.length ? (
            mine.map((x) => (
              <div key={x.name} role="listitem" className={cx(s.item, s.clickable)} aria-label={x.name} onClick={() => edit(x)} title="Click to change who sees it">
                <Icon name="folder" size={15} className={f.folderIcon} />
                <div className={s.itemText}>
                  <span className={s.itemTitle}>
                    {x.name} {x.sync ? <Tag tone="accent">Synced</Tag> : null} {x.writable ? <Tag tone="claude">Agent may edit</Tag> : null}
                  </span>
                  <span className={s.itemDetail}>
                    {shortPath(tilde(home, x.root))} · {x.private ? `only ${(x.allowed ?? []).map(nameOf).join(', ') || 'nobody'}` : 'everyone'}
                  </span>
                </div>
                <div className={s.itemButtons}>
                  <Button
                    size="small"
                    variant="danger"
                    aria-label={`Stop sharing ${x.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void api.session.unshareFolder(x.name);
                    }}
                  >
                    Stop Sharing
                  </Button>
                </div>
              </div>
            ))
          ) : (
            <div className={s.empty}>Nothing yet. {dir ? `Share ${baseName(dir)} and it shows up here.` : 'Folders you share show up here.'}</div>
          )}
        </div>
      </Section>
    </Sheet>
  );
}
