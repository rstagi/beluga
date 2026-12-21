import { router } from 'expo-router';
import { Bot, ChevronRight, CircleAlert, CircleCheck, CircleX, Eye, Factory as FactoryIcon, Hourglass, Lock, Moon, Play, type LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { View } from 'react-native';
import { ago, useViewAt } from '../lib/hooks';
import { calls } from '../lib/link/calls';
import type { FactoryItemView, FactoryQueueView, PhoneFactoryView, WorkView } from '../lib/link/protocol';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import { convHref } from './Conv';
import { Options, type Option } from './Options';
import { Avatar, Card, IconBadge, More, Pill, Press, Section, StatusDot, T, type Tone, toneBg, toneInk } from './ui';

/**
 * The factories you're in, under Work (BLG-1543): each one's mark and members with their online
 * dots, its chats and worktrees with their owners, and its queue with how each item ended. Your own
 * item's ••• has Unattended and, once it ended, Take Over › Continue Here With…; moving work to a
 * computer stays on the computer. No admin settings, Desktop or SSH here: those are on the Mac.
 */

/** The factories your Mac says you're in (none: Work looks as it always did). */
export function useFactories(): readonly PhoneFactoryView[] {
  return useViewAt<WorkView>(undefined, 'work')?.data.factories ?? [];
}

/** A factory's computer on this phone: its device id is the start of the factory's key. */
export const factoryComputer = (f: Pick<PhoneFactoryView, 'id'>): string => f.id.slice(0, 16);

const QUEUE_LOOK: Record<FactoryQueueView['state'], { readonly label: string; readonly Icon: LucideIcon; readonly tone: Tone }> = {
  queued: { label: 'Queued', Icon: Hourglass, tone: 'plain' },
  running: { label: 'Running', Icon: Play, tone: 'sky' },
  done: { label: 'Done', Icon: CircleCheck, tone: 'mint' },
  failed: { label: 'Failed', Icon: CircleX, tone: 'rose' },
  stuck: { label: 'Stuck', Icon: CircleAlert, tone: 'peach' },
  waiting: { label: 'Waiting for you', Icon: Hourglass, tone: 'butter' },
};

export const queueLabel = (q: Pick<FactoryQueueView, 'state' | 'position'>): string => (q.state === 'queued' && q.position ? `Queued · ${q.position}` : QUEUE_LOOK[q.state].label);

export function FactoryList() {
  const factories = useFactories();
  return (
    <View style={{ gap: 18 }}>
      {factories.map((f) => (
        <FactoryCard key={f.id} f={f} />
      ))}
    </View>
  );
}

function FactoryCard({ f }: { readonly f: PhoneFactoryView }) {
  const [menu, setMenu] = useState<FactoryItemView | undefined>();
  const chats = f.items.filter((i) => i.kind === 'chat' || i.kind === 'worktree');
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 10 }}>
        <IconBadge Icon={FactoryIcon} tone="lavender" size={40} />
        <View style={{ flex: 1 }}>
          <T v="heading" numberOfLines={1}>
            {f.name}
          </T>
          <T v="caption" numberOfLines={1}>
            {f.online ? f.kind : `${f.kind} · offline`}
          </T>
        </View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16, paddingBottom: 12 }} accessibilityLabel={`${f.members.filter((m) => m.online).length} of ${f.members.length} members online`}>
        {f.members.map((m) => (
          <View key={m.name} style={{ alignItems: 'center', width: 52 }}>
            <View>
              <Avatar name={m.name} size={36} />
              <View style={{ position: 'absolute', right: -1, bottom: -1, borderRadius: 6, borderWidth: 2, borderColor: color.bg }}>
                <StatusDot c={m.online ? color.ok : color.text3} />
              </View>
            </View>
            <T v="caption" numberOfLines={1}>
              {m.you ? 'You' : m.name}
            </T>
          </View>
        ))}
      </View>
      {f.lock ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 12, flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
          <Lock size={14} color={color.text2} />
          <T v="caption" style={{ flex: 1 }}>
            {f.lock}
          </T>
        </View>
      ) : null}
      {f.health ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
          <Pill label={f.health.line} tone={f.health.level === 'bad' ? 'rose' : 'butter'} Icon={CircleAlert} />
        </View>
      ) : null}
      <Section title="Chats">
        <Card>
          {chats.length ? chats.map((i, n) => <ItemRow key={i.id} f={f} i={i} first={n === 0} onMore={() => setMenu(i)} />) : <Empty text="No chats there yet. New Task › Runs on starts one." />}
        </Card>
      </Section>
      <Section title="Queue">
        <Card>{f.queue.length ? f.queue.map((q, n) => <QueueRow key={q.id} q={q} first={n === 0} />) : <Empty text="Nothing waits. New work starts at once." />}</Card>
      </Section>
      <Options visible={!!menu} onClose={() => setMenu(undefined)} title={menu?.title} options={menu ? itemOptions(f, menu) : []} />
    </View>
  );
}

function Empty({ text }: { readonly text: string }) {
  return (
    <T v="callout" c={color.text2} style={{ padding: 14 }}>
      {text}
    </T>
  );
}

function ItemRow({ f, i, first, onMore }: { readonly f: PhoneFactoryView; readonly i: FactoryItemView; readonly first: boolean; readonly onMore: () => void }) {
  const whose = i.mine ? 'Yours' : i.owner;
  const state = i.ended ? QUEUE_LOOK[i.ended.state].label : i.running ? 'Running' : undefined;
  const how = [state, i.readOnly ? 'Claimed · watch only' : i.access === 'private' ? 'Private' : i.access === 'claimed' ? 'Claimed' : state ? undefined : 'Open'].filter(Boolean).join(' · ');
  const Icon = i.readOnly ? Eye : i.access === 'private' ? Lock : i.unattended ? Moon : FactoryIcon;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: first ? 0 : 0.5, borderTopColor: color.hairline }}>
      <IconBadge Icon={Icon} tone={i.ended ? QUEUE_LOOK[i.ended.state].tone : i.running ? 'sky' : 'plain'} size={32} />
      <View style={{ flex: 1 }}>
        <T v="body" numberOfLines={1} style={{ fontWeight: '500' }} onPress={() => router.push(convHref(`conv:ws:${i.id}`, factoryComputer(f)) as never)}>
          {i.title}
        </T>
        <T v="caption" numberOfLines={1}>
          {[whose, i.project, how].filter(Boolean).join(' · ')}
        </T>
      </View>
      {i.mine && i.kind === 'worktree' ? <More onPress={onMore} /> : null}
    </View>
  );
}

function QueueRow({ q, first }: { readonly q: FactoryQueueView; readonly first: boolean }) {
  const look = QUEUE_LOOK[q.state];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: first ? 0 : 0.5, borderTopColor: color.hairline }}>
      <IconBadge Icon={look.Icon} tone={look.tone} size={32} />
      <View style={{ flex: 1 }}>
        <T v="body" numberOfLines={1} style={{ fontWeight: '500' }}>
          {q.what}
        </T>
        <T v="caption" numberOfLines={2}>
          {[q.mine ? 'Yours' : q.owner, q.runsWith, q.unattended ? 'Unattended' : undefined, q.why ?? ago(q.at)].filter(Boolean).join(' · ')}
        </T>
      </View>
      <Pill label={queueLabel(q)} tone={look.tone} />
    </View>
  );
}

const act = (c: ReturnType<typeof calls.setUnattended>, done: string): void =>
  void store
    .call(c, { queue: false })
    .then(() => store.toast({ text: done, tone: 'info' }))
    .catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));

/** Your own worktree's •••: Unattended, and once its run ended, Continue Here With… what it may run with there. */
export function itemOptions(f: PhoneFactoryView, i: FactoryItemView): Option[] {
  const night: Option = i.unattended
    ? { Icon: Moon, label: 'Stop Unattended', onPress: () => act(calls.setUnattended(f.id, i.id, false), 'It waits for you again.') }
    : { Icon: Moon, label: 'Run Unattended', sub: 'It goes on alone and opens a draft pull request', tone: 'lavender', onPress: () => act(calls.setUnattended(f.id, i.id, true), 'It runs unattended.') };
  const takeOver = i.ended
    ? f.runsWith.map(
        (r): Option => ({ Icon: Play, label: `Continue Here With ${r.label}`, sub: 'Its conversation and scratch files come along', tone: 'sky', onPress: () => act(calls.takeOverFactory(f.id, i.id, r.value, r.label), `Continues with ${r.label}.`) }),
      )
    : [];
  return [...takeOver, night];
}

/**
 * New Task › Runs on a factory: what it runs with there (your own sign-in, its own, a local model)
 * and Unattended (it goes on alone and opens a draft pull request when it ends).
 */
export function FactoryRunsWithRow({ f, at, onAt, unattended, onUnattended }: { readonly f: PhoneFactoryView; readonly at: number; readonly onAt: (n: number) => void; readonly unattended: boolean; readonly onUnattended: (on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const label = f.runsWith[at] && !f.runsWith[at].why ? (f.runsWith[at].group ?? f.runsWith[at].label) : 'Sign in there on your computer first';
  return (
    <View style={{ flexDirection: 'row', gap: 8, marginHorizontal: 16, marginTop: 8 }}>
      <Press onPress={() => setOpen(true)} disabled={!f.runsWith.length} accessibilityRole="button" accessibilityLabel={`Runs with ${label}`} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingHorizontal: 12, borderRadius: 20, backgroundColor: color.sunken }}>
        <Bot color={color.text} size={15} strokeWidth={1.9} />
        <T v="callout" c={color.text} numberOfLines={1} style={{ flex: 1, fontWeight: '600' }}>
          {label}
        </T>
        <ChevronRight color={color.text2} size={16} />
      </Press>
      <Press onPress={() => onUnattended(!unattended)} accessibilityRole="switch" accessibilityState={{ checked: unattended }} accessibilityLabel="Unattended" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingHorizontal: 12, borderRadius: 20, backgroundColor: unattended ? toneBg('lavender') : color.sunken }}>
        <Moon color={unattended ? toneInk('lavender') : color.text2} size={15} strokeWidth={1.9} />
        <T v="callout" c={unattended ? toneInk('lavender') : color.text2} style={{ fontWeight: '600' }}>
          Unattended
        </T>
      </Press>
      {/* The model selector's groups (BLG-1589): Claude · Mine, Claude · build-box’s Claude Max, On build-box; one that can't run says why. */}
      <Options window visible={open} onClose={() => setOpen(false)} title="Model and account" options={f.runsWith.map((r, n): Option => ({ Icon: Bot, label: r.group ? `${r.group}` : r.label, ...(r.why ? { sub: r.why } : r.group ? { sub: r.label } : {}), tone: n === at ? 'sky' : 'plain', onPress: () => (r.why ? undefined : onAt(n)) }))} />
    </View>
  );
}
