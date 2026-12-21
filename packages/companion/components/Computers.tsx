import { router } from 'expo-router';
import { ChevronRight, Laptop, Pencil, Plus, Wrench } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Platform, TextInput } from 'react-native';
import { calls } from '../lib/link/calls';
import { computerMarkIcon } from './ComputerMarkIcon';
import { View } from 'react-native';
import { when } from '../../../src/machines/words';
import { ago, useComputers, useFolded, useView, useComputerWords } from '../lib/hooks';
import type { ComputerLinkState } from '../lib/link/computers';
import type { PhoneComputer, WorkView } from '../lib/link/protocol';
import { OnComputer } from '../lib/scope';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import type { IconLike } from './AgentMark';
import { convHref, statusIcon } from './Conv';
import type { Option } from './Options';
import { Sheet } from './Sheet';
import { Button, Card, FoldHead, IconBadge, More, Press, Row, T } from './ui';

/**
 * Your computers on the phone (BLG-810): each one's mark and name, how it is in one line (as the
 * Mac's Runs on menu says it, and offline with when it was last seen), its work in Work, and the
 * rows of New Task's Runs on sheet. A computer the phone can't reach now shows greyed; its work
 * still opens, read-only, from what the phone kept.
 */

/** Its mark, as the Mac draws it: the icon kept on it, else its distribution's or its kind's (the AWS logo, a Mac mini, Ubuntu's). */
export const computerIcon = (c: Pick<PhoneComputer, 'icon' | 'kind' | 'distro' | 'platform'>): IconLike => computerMarkIcon(c);

/** Your paired computer's own mark (BLG-1441): a MacBook's laptop, an iMac or Mac mini's own, a PC; a laptop until its kind is known. */
export function hereIcon(): IconLike {
  const { mac, platform } = store.getState();
  if (mac?.kind) return computerMarkIcon({ kind: mac.kind, platform: platform ?? 'macos' });
  return platform && platform !== 'macos' ? computerMarkIcon({ platform }) : Laptop;
}

/** The phone reaches it now (or is getting there). */
export const reachable = (s: ComputerLinkState): boolean => s.phase === 'open' || s.phase === 'dialing';

/** Can new work start there now: the phone reaches it, and the Mac said nothing stops it. */
export const takesWork = (s: ComputerLinkState): boolean => s.phase === 'open' && !s.computer.why;

/**
 * Can new work wait for it (BLG-1432): it's away (asleep, offline) but nothing else stops it, and
 * your Mac keeps what you ask in its outbox until it's back (a Mac from 1.71).
 */
export const waitsForIt = (s: ComputerLinkState): boolean => s.phase !== 'open' && s.phase !== 'refused' && !s.computer.why && store.supports('outboxAdd');

/** 1.69 (BLG-1352): another Mac or PC of yours with the app says so first. */
const peerWords = (c: ComputerLinkState['computer']): string => (c.peer ? `${c.platform === 'macos' ? 'Mac' : 'PC'} with the app · ` : '');

/** One line: what it has free (or why it can't take work), or offline since when the phone last reached it. */
export function computerLine(s: ComputerLinkState, now = Date.now()): string {
  if (s.phase === 'open') return `${peerWords(s.computer)}${s.computer.why ?? s.computer.line ?? 'Connected'}`;
  if (s.phase === 'dialing') return 'Connecting…';
  if (s.phase === 'refused') return s.detail ?? 'It turned this phone away';
  return s.lastSeen ? `Offline since ${when(s.lastSeen, now)}` : 'Offline';
}

export function ComputerMark({ s, size = 22 }: { readonly s: ComputerLinkState; readonly size?: number }) {
  return <IconBadge Icon={computerIcon(s.computer)} tone={reachable(s) ? 'sky' : 'plain'} size={size} square />;
}

/** Work's part for your computers: one folding section each, under the Mac's own projects. */
export function ComputersWork() {
  const computers = useComputers();
  if (!computers.length) return null;
  return (
    <View style={{ gap: 12 }}>
      <T v="eyebrow" style={{ paddingHorizontal: 20, marginTop: 8 }}>
        Your computers
      </T>
      {computers.map((s) => (
        <OnComputer.Provider key={s.computer.id} value={s.computer.id}>
          <ComputerSection s={s} />
        </OnComputer.Provider>
      ))}
    </View>
  );
}

/** One computer's conversations, over its own link (its `work` view), each opening there. */
function ComputerSection({ s }: { readonly s: ComputerLinkState }) {
  const fold = useFolded('work-computers');
  const work = useView<WorkView>('work');
  const id = s.computer.id;
  const live = reachable(s);
  const convs = (work?.data.projects ?? []).flatMap((p) => p.conversations.map((c) => ({ c, project: p.name })));
  const [renaming, setRenaming] = useState(false);
  // 1.72 (BLG-1442): rename it from here; your Mac sends the name to it, and every device of yours shows it.
  const more = store.supports('rename') ? <More onPress={() => setRenaming(true)} label={`Rename ${s.computer.name}`} /> : undefined;
  return (
    <View style={{ opacity: live ? 1 : 0.55 }} accessibilityLabel={`${s.computer.name}, ${computerLine(s)}`}>
      <FoldHead folded={fold.folded(id)} onToggle={() => fold.toggle(id)} lead={<ComputerMark s={s} />} label={s.computer.name} {...(convs.length ? { count: convs.length } : {})} {...(more ? { right: more } : {})} />
      <RenameSheet id={id} name={s.computer.name} visible={renaming} onClose={() => setRenaming(false)} />
      <T v="caption" numberOfLines={1} style={{ paddingHorizontal: 20, marginTop: -2 }}>
        {computerLine(s)}
      </T>
      <SetUpLine s={s} />
      {fold.folded(id) ? null : (
        <Card style={{ marginHorizontal: 16, marginTop: 6 }}>
          {convs.length ? (
            convs.map(({ c, project }, i) => {
              const st = statusIcon(c.needsYou ? 'waiting' : c.status);
              return <Row key={c.topic} first={i === 0} Icon={st.Icon} tone={live ? st.tone : 'plain'} label={c.title} sub={[project, c.needsYou ? 'Needs you' : c.status === 'working' ? c.last : undefined, ago(c.lastAt)].filter(Boolean).join(' · ') || c.last} onPress={() => router.push(convHref(c.topic, id) as never)} />;
            })
          ) : (
            <Row first Icon={Plus} label={work ? 'Nothing here yet' : live ? 'Loading its work…' : 'Not reached yet'} sub={`Start work on ${s.computer.name} from New Task`} onPress={() => router.push('/ask' as never)} />
          )}
        </Card>
      )}
    </View>
  );
}

/** Rename a computer of yours (1.72, BLG-1442): kept on it, so your Macs, PCs and this phone all show the new name. */
function RenameSheet({ id, name, visible, onClose }: { readonly id: string; readonly name: string; readonly visible: boolean; readonly onClose: () => void }) {
  const [text, setText] = useState(name);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (visible) setText(name);
  }, [visible, name]);
  const next = text.trim().slice(0, 64);
  const save = async (): Promise<void> => {
    if (busy || !next || next === name) return onClose();
    setBusy(true);
    try {
      await store.call(calls.renameComputer(id, next), { queue: false });
      onClose();
    } catch (e) {
      store.toast({ text: (e as Error).message, tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      visible={visible}
      onDismiss={onClose}
      header={
        <View style={{ paddingHorizontal: 20, paddingBottom: 10 }}>
          <T v="title" style={{ fontSize: 20 }}>
            {`Rename ${name}`}
          </T>
        </View>
      }
    >
      <View style={{ paddingHorizontal: 20, paddingBottom: 20, gap: 14 }}>
        <TextInput
          autoFocus
          value={text}
          onChangeText={setText}
          maxLength={64}
          editable={!busy}
          returnKeyType="done"
          onSubmitEditing={() => void save()}
          accessibilityLabel="Name"
          placeholderTextColor={color.text3}
          style={{ color: color.text, fontSize: 17, padding: 12, borderRadius: 14, backgroundColor: color.sunken, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
        />
        <T v="caption">Your computers and this phone all show the new name.</T>
        <Button label={busy ? 'Renaming…' : 'Rename'} Icon={Pencil} disabled={busy || !next} onPress={() => void save()} />
      </View>
    </Sheet>
  );
}

/**
 * 1.70 (BLG-1408): what isn't ready there and Set Up (through your Mac), or how a Set Up going
 * there is. A sign-in it waits for comes in Needs You, with its page and code.
 */
function SetUpLine({ s }: { readonly s: ComputerLinkState }) {
  const { setup, notReady, name, id } = s.computer;
  if (setup) {
    return (
      <T v="caption" c={color.info} numberOfLines={2} style={{ paddingHorizontal: 20, marginTop: 2 }}>
        {setup}
      </T>
    );
  }
  if (!notReady) return null;
  const start = () => void store.call(calls.setUp(id), { queue: false }).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, marginTop: 6 }}>
      <T v="caption" numberOfLines={1} style={{ flex: 1 }}>
        {`${notReady} not ready on ${name}`}
      </T>
      <Button quiet Icon={Wrench} label="Set Up" onPress={start} style={{ height: 36, paddingHorizontal: 14 }} />
    </View>
  );
}

/** Runs on's rows (New Task): This Mac, then each computer with its line; one that can't take work says why instead of being picked. */
export function runsOnOptions(computers: readonly ComputerLinkState[], pick: (on: string | undefined) => void): Option[] {
  return [
    { Icon: hereIcon(), label: store.words().This, sub: store.getState().phase === 'open' ? `${store.words().Your}, where you paired this phone` : `${store.words().Your} is away: it starts when it wakes`, onPress: () => pick(undefined) },
    ...computers.map((s) => ({
      Icon: computerIcon(s.computer),
      label: s.computer.name,
      sub: waitsForIt(s) ? `${computerLine(s)} · what you ask waits for it` : computerLine(s),
      tone: (takesWork(s) ? 'sky' : 'plain') as Option['tone'],
      onPress: () => (takesWork(s) || waitsForIt(s) ? pick(s.computer.id) : store.toast({ text: `${s.computer.name} can’t take work now: ${computerLine(s)}`, tone: 'info' })),
    })),
  ];
}

/** The one row: "[icon] This Mac ›", the device alone ("Runs on" is its sheet's title and what a screen reader says, BLG-1441). */
export function RunsOnRow({ on, onPress }: { readonly on: ComputerLinkState | undefined; readonly onPress: () => void }) {
  const w = useComputerWords();
  const Icon = on ? computerIcon(on.computer) : hereIcon();
  return (
    <Press onPress={onPress} accessibilityRole="button" accessibilityLabel={`Runs on ${on?.computer.name ?? w.This}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginTop: 10, height: 40, paddingHorizontal: 12, borderRadius: 20, backgroundColor: color.sunken }}>
      <Icon color={color.text} size={15} strokeWidth={1.9} />
      <T v="callout" c={color.text} numberOfLines={1} style={{ flex: 1, fontWeight: '600' }}>
        {on?.computer.name ?? w.This}
      </T>
      <ChevronRight color={color.text2} size={16} />
    </Press>
  );
}
