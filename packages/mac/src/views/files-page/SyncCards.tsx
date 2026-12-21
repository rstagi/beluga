import { useMemo, useState } from 'react';
import { useClock } from '../../lib/window-active.js';
import type { MyShare } from '@beluga/core/store.js';
import type { SyncEvent, SyncLinkView } from '@beluga/core/sync/sync-store.js';
import { eventsOf } from '@beluga/core/sync/sync-store.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Avatar, Button, IconButton, cx } from '../../components/ui.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { revealInFinder } from '../../lib/files.js';
import { pickFolders } from '../../lib/projects.js';
import { computerTitle, revealLabel, thisComputer } from '../../lib/os-words.js';
import { type Tone, ago, eventWords, linkTarget, peerWords, syncWords, tilde, whoSees, peerState } from './files-page-model.js';
import s from './files-page.module.css';

/** The clock the cards' "2 min ago" reads: each half minute while you look. */
const useNow = (): number => useClock(true, 30_000);

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function Badge({ icon, tone, busy }: { icon: IconName; tone: Tone; busy?: boolean }) {
  return (
    <span className={cx(s.badge, s[`tone-${tone}`])} aria-hidden>
      <Icon name={icon} size={16} className={busy ? s.spin : undefined} />
    </span>
  );
}

/** What moved lately in one folder: newest first, a few at a time. */
function Activity({ events, now }: { events: readonly SyncEvent[]; now: number }) {
  const [all, setAll] = useState(false);
  if (!events.length) return null;
  const shown = all ? events : events.slice(0, 4);
  return (
    <div className={s.activity} aria-label="Recent changes">
      <div className={s.activityHead}>
        <span className={s.flexFill}>Recent changes</span>
        {events.length > 4 ? (
          <Button size="small" variant="quiet" onClick={() => setAll(!all)}>
            {all ? 'Show Less' : `Show All ${events.length}`}
          </Button>
        ) : null}
      </div>
      {shown.map((e) => (
        <div key={e.id} className={s.event} title={e.path}>
          <Icon name={e.dir === 'in' ? 'download' : 'up'} size={12} className={e.dir === 'in' ? s.eventIn : s.eventOut} />
          <span className={s.eventWords}>{eventWords(e)}</span>
          <span className={s.eventWhen}>{ago(e.ts, now)}</span>
        </div>
      ))}
    </div>
  );
}

/** A friend's synced folder you linked here: how it's doing, where it is on this Mac, what moved. */
export function LinkCard({ link, onOpenHere }: { link: SyncLinkView; onOpenHere?: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const home = useApp((st) => st.home);
  const activity = useApp((st) => st.syncActivity);
  const events = useMemo(() => eventsOf({ syncActivity: activity, syncLinks: [], syncPeers: {} }, link.owner, link.share), [activity, link.owner, link.share]);
  const now = useNow();
  const words = syncWords(link, now);
  const icon: IconName = link.phase === 'synced' ? 'check' : link.phase === 'syncing' ? 'sync' : link.phase === 'paused' ? 'pause' : link.phase === 'offline' ? 'clock' : 'alert';
  const items: ActionItem[] = [
    ...(onOpenHere ? [{ label: `Open the Copy on This ${computerTitle()}`, icon: 'folder' as const, onSelect: onOpenHere }] : []),
    { label: revealLabel(), icon: 'external', onSelect: () => void revealInFinder(client, link.localRoot) },
    link.phase === 'paused'
      ? { label: 'Resume Syncing', icon: 'play', separate: true, onSelect: () => void api.sync.pause(link.owner, link.share, false) }
      : { label: 'Pause Syncing', icon: 'pause', separate: true, onSelect: () => void api.sync.pause(link.owner, link.share, true) },
    { label: 'Stop Syncing', icon: 'x', danger: true, hint: `The files on ${thisComputer()} stay`, onSelect: () => void api.sync.unlink(link.owner, link.share).then(() => toast(client, `Stopped syncing ${link.label}. Its files stay in ${tilde(home, link.localRoot)}`)) },
  ];
  return (
    <section className={s.card} aria-label={`Sync: ${words.title}`}>
      <div className={s.cardTop}>
        <Badge icon={icon} tone={words.tone} busy={words.busy} />
        <div className={s.cardText}>
          <span className={s.cardTitle}>{words.title}</span>
          <span className={s.cardDetail}>{words.detail}</span>
        </div>
        <div className={s.cardActions}>
          <IconButton size="small" icon="refresh" label="Sync Now" disabled={link.phase === 'paused' || link.phase === 'syncing'} onClick={() => void api.sync.now(link.owner, link.share)} />
          <ActionsDropdown items={items}>
            <IconButton size="small" icon="more" label="More" />
          </ActionsDropdown>
        </div>
      </div>
      <div className={s.cardRows}>
        <div className={s.fact}>
          <Icon name="laptop" size={13} />
          <span>On {thisComputer()}:</span>
          <button type="button" className={s.factLink} title={link.localRoot} onClick={onOpenHere ?? (() => void revealInFinder(client, link.localRoot))}>
            {tilde(home, link.localRoot)}
          </button>
        </div>
        <div className={s.fact}>
          <Icon name="sync" size={13} />
          <span>Adds, changes and deletes go both ways while you’re both online. Deleted files go to the Trash.</span>
        </div>
      </div>
      <Activity events={events} now={now} />
    </section>
  );
}

/** A friend's folder shared to sync, not linked yet: one action, to keep a copy here. */
export function LinkOffer({ owner, share, label, ownerName }: { owner: string; share: string; label: string; ownerName: string }) {
  const api = useApi();
  const { client } = useBeluga();
  const home = useApp((st) => st.home);
  const [busy, setBusy] = useState(false);
  const choose = async (): Promise<void> => {
    const picked = await pickFolders(`Choose where ${label} goes on ${thisComputer()}`);
    if (!picked?.[0]) return;
    const target = linkTarget(picked[0], label);
    setBusy(true);
    try {
      await api.sync.link(owner, share, target);
      toast(client, `Syncing ${label} with ${tilde(home, target)}`, 'success');
    } catch (err) {
      toast(client, errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={s.card} aria-label={`Sync to ${thisComputer()}`}>
      <div className={s.cardTop}>
        <Badge icon="sync" tone="info" />
        <div className={s.cardText}>
          <span className={s.cardTitle}>Keep a copy of {label} on {thisComputer()}</span>
          <span className={s.cardDetail}>
            Pick a folder and it becomes a shared folder: what you add, change or delete there goes to {ownerName}, and theirs comes to you, while you’re both online. Files already there are kept.
          </span>
        </div>
        <div className={s.cardActions}>
          <Button variant="primary" icon="sync" disabled={busy} onClick={() => void choose()}>
            {busy ? 'Linking…' : `Sync to This ${computerTitle()}…`}
          </Button>
        </div>
      </div>
    </section>
  );
}

/** A friend's folder shared to look at only. */
export function ReadOnlyNote({ ownerName }: { ownerName: string }) {
  return (
    <div className={s.note}>
      <Icon name="eye" size={13} />
      <span>Read-only. {ownerName} shares this to look at and save copies. To add files, ask them to share it as a synced folder.</span>
    </div>
  );
}

/** A folder of yours you share: who sees it, who keeps a copy, what they changed. */
export function MyShareCard({ share }: { share: MyShare }) {
  const { client, ui } = useBeluga();
  const api = useApi();
  const roomPeers = useApp((st) => st.peers);
  const friends = useApp((st) => st.network.friends);
  const peers = useApp((st) => st.syncPeers[share.name]) ?? [];
  const selfId = useApp((st) => st.selfId);
  const activity = useApp((st) => st.syncActivity);
  const events = useMemo(() => eventsOf({ syncActivity: activity, syncLinks: [], syncPeers: {} }, selfId, share.name), [activity, selfId, share.name]);
  const now = useNow();
  const nameOf = (id: string): string => roomPeers.find((p) => p.peerId === id)?.name ?? friends.find((f) => f.peerId === id)?.name ?? 'someone';
  const who = whoSees(share, nameOf);
  const people = share.private ? (share.allowed ?? []) : [];
  const keeping = peers.filter((p) => !share.private || people.includes(p.peerId));
  const items: ActionItem[] = [
    { label: revealLabel(), icon: 'external', onSelect: () => void revealInFinder(client, share.root) },
    { label: 'Stop Sharing', icon: 'x', danger: true, separate: true, onSelect: () => void api.session.unshareFolder(share.name) },
  ];
  return (
    <section className={s.card} aria-label={`Shared with ${who}`}>
      <div className={s.cardTop}>
        <Badge icon={share.sync ? 'sync' : 'share'} tone={share.sync ? 'ok' : 'info'} />
        <div className={s.cardText}>
          <span className={s.cardTitle}>Shared with {who}</span>
          <span className={s.cardDetail}>
            {share.sync ? 'Synced folder: they can add, change and remove files. Removed files go to your Trash.' : 'Read-only: they can look at its files and save copies.'} Secrets like .env files and keys never go.
          </span>
        </div>
        <div className={s.cardActions}>
          <Button size="small" onClick={() => ui.openMenu({ kind: 'share_who', dir: share.root })}>
            Manage Sharing…
          </Button>
          <ActionsDropdown items={items}>
            <IconButton size="small" icon="more" label="More" />
          </ActionsDropdown>
        </div>
      </div>
      {share.sync ? (
        <div className={s.cardRows}>
          {people.length || keeping.length ? (
            (people.length ? people : keeping.map((p) => p.peerId)).map((id) => {
              const seen = keeping.find((p) => p.peerId === id);
              const state = peerState(seen);
              return (
                <div key={id} className={s.fact} data-state={seen ? state : undefined}>
                  <Avatar name={nameOf(id)} id={id} size={16} />
                  <span>{seen ? peerWords(seen, nameOf(id), now) : `${nameOf(id)} can open it here in Beluga, and hasn’t synced it to their Mac yet`}</span>
                  {seen && state !== 'unknown' ? <Icon name={state === 'latest' ? 'check' : 'clock'} size={12} className={state === 'latest' ? s.latestMark : s.behindMark} aria-label={state === 'latest' ? 'Has your latest' : 'Not up to date yet'} /> : null}
                </div>
              );
            })
          ) : (
            <div className={s.fact}>
              <Icon name="people" size={13} />
              <span>Nobody keeps a copy yet.</span>
            </div>
          )}
        </div>
      ) : null}
      <Activity events={events} now={now} />
    </section>
  );
}
