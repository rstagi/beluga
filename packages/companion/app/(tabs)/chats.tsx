import { router } from 'expo-router';
import { Folder, Inbox, Laptop, Plus, Search, SquarePen, X } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AgentMarkIcon, agentMark } from '../../components/AgentMark';
import { AgentDots, NotOnPrChip, StepTicker, convHref, notOnPrWords, statusIcon } from '../../components/Conv';
import { ComputersWork } from '../../components/Computers';
import { MacChatsSheet, newMacChat } from '../../components/MacChats';
import { Options } from '../../components/Options';
import { ProjectMark } from '../../components/ProjectMark';
import { Header, Screen, useScrolled } from '../../components/Screen';
import { Segments } from '../../components/Segments';
import { RemindSheet, SwipeRow, TRIAGE_LOOK, triage, useMoves, useSwiped } from '../../components/Triage';
import { Card, FoldHead, Hairline, IconBadge, Press, T, haptic } from '../../components/ui';
import { ago, useComputerWords, useFolded, useSupports, useView } from '../../lib/hooks';
import type { ConvSummary, HomeView, WorkView } from '../../lib/link/protocol';
import { nestRows } from '../../lib/thread-rows';
import { CATEGORY_TABS, type CategoryKey, inboxSections, movedCategory, settledWords, SWIPES, type TriageOption, triageOptions, whenWords } from '../../lib/triage';
import { color, elevation, TAB_BAR_H } from '../../lib/theme';

type Project = WorkView['projects'][number];

const CHILD_INDENT = 18;
/** Your Mac's chats shown at the top of the Inbox before "All N" opens the rest. */
const MAC_ROWS = 3;

/**
 * Chats: every conversation with your agents, sorted the way you work through them (BLG-1446).
 * Inbox · Working · Later · Settled on top, as the Mac sorts them; the Inbox split into what needs
 * you, what's new and the rest, your Mac's chats first. Swipe a chat left to settle it, right for
 * Later (each with Undo); a long-press offers the same. A search looks through all of them. An older
 * Mac without categories: by project, as before.
 */
export default function Chats() {
  const w = useComputerWords();
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  const fold = useFolded('work');
  const [sheet, setSheet] = useState<ConvSummary | undefined>();
  const [snoozing, setSnoozing] = useState<ConvSummary | undefined>();
  const [macOpen, setMacOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<CategoryKey>('active');
  const [project, setProject] = useState<string | undefined>();
  const work = useView<WorkView>('work');
  const home = useView<HomeView>('home');
  const canSort = useSupports('triage');
  const many = useSupports('macChats');
  const moves = useMoves();
  const projects = work?.data.projects ?? [];
  const sorted = Boolean(canSort && work?.data.categories);
  const macChats = home?.data.macChats?.length ? home.data.macChats : home?.data.assistant ? [home.data.assistant] : [];
  // Every chat with what you just did to it applied, so a swipe moves its row at once.
  const all = useMemo(() => projects.flatMap((p) => p.conversations).map((c) => ({ ...c, category: movedCategory(c, moves) })), [projects, moves]);
  const q = query.trim().toLowerCase();
  // A chat's worktree (1.76) shows under its project, as on the Mac; elsewhere its chat's row stands for it.
  const inProject = (c: ConvSummary) => (!project ? !c.worktreeOf : c.projectId === project || projectOf(c) === project);
  const of = (k: CategoryKey) => all.filter((c) => (c.category ?? 'active') === k && inProject(c));
  const counts = { active: of('active').length, working: of('working').length, snoozed: of('snoozed').length, settled: of('settled').length };
  const found = q ? all.filter((c) => !c.worktreeOf && matches(c, q)).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)) : undefined;

  const row = (c: ConvSummary, i: number, depth: number, opts: { project?: boolean; mac?: boolean } = {}) => {
    const swipe = !opts.mac && sorted && c.category ? SWIPES[c.category] : {};
    return (
      <View key={c.worktreeOf ? `${c.topic}/${c.title}` : c.topic}>
        {i ? <Hairline style={{ marginLeft: 58 + depth * CHILD_INDENT }} /> : null}
        <SwipeRow left={swipe.left} right={swipe.right} onLeft={() => swipe.left && act(c, swipe.left)} onRight={() => swipe.right && act(c, swipe.right)}>
          <View style={{ paddingLeft: depth * CHILD_INDENT, backgroundColor: elevation.card.surface }}>
            <ChatRow c={c} showProject={opts.project ?? false} mac={opts.mac ?? false} onLongPress={opts.mac ? (many ? () => setMacOpen(true) : undefined) : sorted && triageOptions(c).length ? () => setSheet(c) : undefined} />
          </View>
        </SwipeRow>
      </View>
    );
  };
  const act = (c: ConvSummary, how: TriageOption) => (how === 'snooze' ? setSnoozing(c) : triage(c, how));
  const list = (chats: readonly ConvSummary[], opts: { project?: boolean } = {}) => (
    <Card style={{ marginHorizontal: 16, overflow: 'hidden' }}>{nestRows(chats).map(({ conv, depth }, i) => row(conv, i, depth, opts))}</Card>
  );
  const section = (title: string, chats: readonly ConvSummary[], opts: { project?: boolean; tone?: string } = {}) =>
    chats.length ? (
      <View key={title} style={{ gap: 8 }}>
        <T v="eyebrow" c={opts.tone} style={{ paddingHorizontal: 20 }}>
          {`${title} · ${chats.length}`}
        </T>
        {list(chats, opts)}
      </View>
    ) : null;

  // The Inbox: your Mac, then what needs you, what's new, and the rest; a calm line when it's empty.
  const inbox = () => {
    const s = inboxSections(of('active'));
    const empty = !s.needs.length && !s.fresh.length && !s.rest.length;
    const startable = projects.filter((p) => !special(p) && !p.conversations.length && (!project || p.id === project));
    return (
      <>
        {macChats.length && !project ? (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20 }}>
              <T v="eyebrow" style={{ flex: 1 }}>
                {w.Your}
              </T>
              {many && macChats.length > MAC_ROWS ? (
                <Press onPress={() => setMacOpen(true)} hitSlop={8}>
                  <T v="caption" c={color.info} style={{ fontWeight: '600' }}>{`All ${macChats.length}`}</T>
                </Press>
              ) : null}
            </View>
            <Card style={{ marginHorizontal: 16, overflow: 'hidden' }}>{macChats.slice(0, MAC_ROWS).map((c, i) => row(c, i, 0, { mac: true }))}</Card>
          </View>
        ) : null}
        {section('Needs you', s.needs, { project: !project, tone: color.warn })}
        {section('New', s.fresh, { project: !project })}
        {section(s.needs.length || s.fresh.length ? 'Earlier' : 'Chats', s.rest, { project: !project })}
        {empty ? <Calm title="Inbox zero" text={counts.working ? `Nothing waits on you. ${counts.working} working on their own.` : 'Nothing waits on you.'} /> : null}
        {startable.length ? (
          <View style={{ gap: 8 }}>
            <T v="eyebrow" style={{ paddingHorizontal: 20 }}>
              Start a chat
            </T>
            <Card style={{ marginHorizontal: 16, overflow: 'hidden' }}>
              {startable.map((p, i) => (
                <View key={p.id}>
                  {i ? <Hairline style={{ marginLeft: 58 }} /> : null}
                  <Press onPress={() => router.push({ pathname: '/ask', params: { text: '', to: `project:${p.id}`, how: 'question' } })} accessibilityLabel={`Start a chat in ${p.name}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14, minHeight: 52 }}>
                    <ProjectMark name={p.name} icon={p.icon} size={30} />
                    <T v="body" style={{ flex: 1, fontWeight: '500' }} numberOfLines={1}>
                      {p.name}
                    </T>
                    <Plus color={color.text3} size={18} />
                  </Press>
                </View>
              ))}
            </Card>
          </View>
        ) : null}
        <ComputersWork />
      </>
    );
  };
  const CALM: Record<Exclude<CategoryKey, 'active'>, { title: string; text: string }> = {
    working: { title: 'No agent at work', text: 'A chat shows here while its agent runs, then goes back to your inbox.' },
    snoozed: { title: 'Nothing for later', text: 'Swipe a chat right to be reminded of it at a time you pick.' },
    settled: { title: 'Nothing settled', text: 'Swipe a chat left once you are done with it. Something new brings it back.' },
  };

  return (
    <Screen>
      <Header
        scrolled={scrolled}
        title="Chats"
        at={work?.at}
        right={
          many ? (
            <Press onPress={() => newMacChat()} accessibilityLabel={`New chat on ${w.your}`} hitSlop={8} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: color.sunken }}>
              <SquarePen color={color.text2} size={18} />
            </Press>
          ) : undefined
        }
      />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" stickyHeaderIndices={sorted ? [1] : undefined} contentContainerStyle={{ paddingTop: 4, paddingBottom: TAB_BAR_H + insets.bottom + 40 }} showsVerticalScrollIndicator={false}>
        <SearchField value={query} onChange={setQuery} />
        {/* Inbox · Working · Later · Settled, held under the header while the list scrolls. */}
        {sorted ? (
          <View style={{ backgroundColor: color.bg, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 8, gap: 8, opacity: q ? 0.4 : 1 }} pointerEvents={q ? 'none' : 'auto'}>
            <Segments value={tab} onChange={(k) => (haptic.tap(), setTab(k))} options={CATEGORY_TABS.map((t) => ({ key: t.key, label: t.label, badge: counts[t.key] }))} />
            <ProjectChips projects={projects} value={project} onChange={setProject} />
          </View>
        ) : (
          <View />
        )}
        <Animated.View key={found ? 'search' : sorted ? tab : 'projects'} entering={FadeIn.duration(160)} style={{ gap: 18, marginTop: 8 }}>
          {found ? (
            found.length ? (
              list(found, { project: true })
            ) : (
              <Calm title="No match" text={`No chat matches “${query.trim()}”.`} />
            )
          ) : !work ? (
            <T v="callout" style={{ paddingHorizontal: 20 }}>
              Loading chats…
            </T>
          ) : sorted ? (
            tab === 'active' ? (
              inbox()
            ) : of(tab).length ? (
              <>
                {list(of(tab), { project: !project })}
                <T v="caption" style={{ textAlign: 'center', paddingHorizontal: 32 }}>
                  {tab === 'working' ? 'Swipe right for Later.' : tab === 'snoozed' ? 'Swipe left to show one now.' : 'Swipe left to put one back in your inbox.'}
                </T>
              </>
            ) : (
              <Calm {...CALM[tab]} />
            )
          ) : (
            <>
              {projects.map((p) =>
                special(p) && !p.conversations.length ? null : (
                  <View key={p.id}>
                    <FoldHead folded={fold.folded(p.id)} onToggle={() => fold.toggle(p.id)} lead={special(p) ? <Folder color={color.text3} size={18} /> : <ProjectMark name={p.name} icon={p.icon} size={22} />} label={p.name} {...(p.conversations.length ? { count: p.conversations.length } : {})} />
                    {fold.folded(p.id) || !p.conversations.length ? null : <View style={{ marginTop: 6 }}>{list(p.conversations)}</View>}
                  </View>
                ),
              )}
              <ComputersWork />
            </>
          )}
        </Animated.View>
      </ScrollView>
      <Options window visible={Boolean(sheet)} onClose={() => setSheet(undefined)} {...(sheet ? { title: sheet.title } : {})} options={sheet ? triageOptions({ category: movedCategory(sheet, moves) }).map((o) => ({ ...TRIAGE_LOOK[o], label: o === 'snooze' ? 'Remind Me Later' : TRIAGE_LOOK[o].label, onPress: () => act(sheet, o) })) : []} />
      <RemindSheet chat={snoozing} onClose={() => setSnoozing(undefined)} />
      <MacChatsSheet window visible={macOpen} onClose={() => setMacOpen(false)} />
    </Screen>
  );
}

/** A group that is not a project (asked of friends, the room). */
const special = (p: Project) => p.id === 'asked' || p.id === 'room';

/** An empty list says so calmly, and what fills it. */
function Calm({ title, text }: { readonly title: string; readonly text: string }) {
  return (
    <View style={{ alignItems: 'center', gap: 6, paddingHorizontal: 40, paddingVertical: 36 }}>
      <Inbox color={color.text3} size={28} />
      <T v="heading" style={{ marginTop: 4 }}>
        {title}
      </T>
      <T v="callout" style={{ textAlign: 'center' }}>
        {text}
      </T>
    </View>
  );
}

/** One project at a time, or all of them: a tap picks one, a second tap goes back to all. */
function ProjectChips({ projects, value, onChange }: { readonly projects: readonly Project[]; readonly value: string | undefined; readonly onChange: (id: string | undefined) => void }) {
  const real = projects.filter((p) => !special(p));
  if (real.length < 2) return null;
  const chip = (id: string | undefined, label: string, lead?: React.ReactNode) => {
    const on = value === id;
    return (
      <Press
        key={id ?? 'all'}
        onPress={() => (haptic.tap(), onChange(on ? undefined : id))}
        haptics={false}
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        accessibilityLabel={label}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingHorizontal: 11, borderRadius: 15, backgroundColor: on ? color.primary : color.card, borderWidth: on ? 0 : StyleSheet.hairlineWidth * 2, borderColor: color.hairline }}
      >
        {lead}
        <T v="caption" c={on ? color.onPrimary : color.text} style={{ fontWeight: '600', fontSize: 13 }} numberOfLines={1}>
          {label}
        </T>
      </Press>
    );
  };
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0, marginHorizontal: -16 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}>
      {chip(undefined, 'All projects')}
      {real.map((p) => chip(p.id, p.name, <ProjectMark name={p.name} icon={p.icon} size={16} />))}
    </ScrollView>
  );
}

/** A search over titles, projects and last lines. */
function SearchField({ value, onChange }: { readonly value: string; readonly onChange: (v: string) => void }) {
  return (
    <View style={{ marginHorizontal: 16, height: 40, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, backgroundColor: color.sunken }}>
      <Search color={color.text3} size={17} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder="Search chats"
        placeholderTextColor={color.text3}
        returnKeyType="search"
        autoCorrect={false}
        clearButtonMode="never"
        accessibilityLabel="Search chats"
        style={{ flex: 1, height: 40, fontSize: 16, color: color.text, outlineStyle: 'none' } as object}
      />
      {value ? (
        <Press onPress={() => onChange('')} accessibilityLabel="Clear the search" hitSlop={10} style={{ width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: color.hairlineStrong }}>
          <X color={color.card} size={13} strokeWidth={2.4} />
        </Press>
      ) : null}
    </View>
  );
}

/**
 * One chat, as a messages inbox shows it: what it's doing as an icon, its title (bold while
 * unread), one line under it, the time on the right and what's new under the time.
 */
function ChatRow({ c, showProject = false, mac = false, onLongPress }: { readonly c: ConvSummary; readonly showProject?: boolean; readonly mac?: boolean; readonly onLongPress?: (() => void) | undefined }) {
  const st = statusIcon(c.needsYou ? 'waiting' : c.status);
  const working = c.status === 'working';
  const sub = [...triageWords(c), c.notOnPr ? notOnPrWords(c.notOnPr) : undefined, c.worktreeOf ? `Worktree of “${c.worktreeOf}”` : undefined, c.worksIn?.length ? `In ${c.worksIn.join(', ')}` : showProject ? c.project : undefined, c.needsYou ? 'Needs you' : undefined, c.fresh ? `${c.fresh} new ${c.fresh === 1 ? 'output' : 'outputs'}` : undefined].filter(Boolean).join(' · ');
  const line = sub || c.last || (mac ? 'Nothing asked yet' : '');
  const signal = c.notOnPr ? <NotOnPrChip gap={c.notOnPr} /> : c.agents ? <AgentDots count={c.agents} /> : c.unread ? <View accessibilityLabel={`${c.unread} unread`} style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: color.info }} /> : null;
  const swiped = useSwiped();
  return (
    <Press onPress={() => !swiped() && router.push(convHref(c.topic))} {...(onLongPress ? { onLongPress, delayLongPress: 350 } : {})} accessibilityLabel={[c.title, c.needsYou ? 'needs you' : working ? 'working' : undefined, c.unread ? `${c.unread} unread` : undefined].filter(Boolean).join(', ')} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14, minHeight: 58 }}>
      <View>
        <IconBadge Icon={mac ? Laptop : st.Icon} tone={mac ? 'plain' : st.tone} size={30} />
        {c.shared ? <View accessible accessibilityLabel={`Shared with ${c.shared === 1 ? 'one person' : `${c.shared} people`}`} style={{ position: 'absolute', right: -2, bottom: -2, width: 10, height: 10, borderRadius: 5, backgroundColor: color.ok, borderWidth: 2, borderColor: color.card }} /> : null}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <T v="body" numberOfLines={1} style={{ flex: 1, fontWeight: c.unread || c.needsYou ? '700' : '500' }}>
            {c.title}
          </T>
          <T v="caption" style={{ fontVariant: ['tabular-nums'] }}>
            {ago(c.lastAt)}
          </T>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 18 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            {working && c.last && !c.needsYou ? (
              <StepTicker step={c.last} size={12.5} />
            ) : (
              <T v="caption" numberOfLines={1} c={c.needsYou ? color.warn : undefined}>
                {line}
              </T>
            )}
          </View>
          {signal}
          {c.harness ? <AgentMarkIcon mark={agentMark(c.harness)} size={14} color={color.text3} muted /> : null}
        </View>
      </View>
    </Press>
  );
}

const matches = (c: ConvSummary, q: string): boolean => !q || [c.title, c.project, c.last].some((s) => s?.toLowerCase().includes(q));
/** An older Mac's summary has no project id; the topic's own prefix names it (`conv:<project>.<chat>`). */
const projectOf = (c: ConvSummary): string | undefined => /^conv:([^.:]+)\./.exec(c.topic)?.[1];

/** What a row says of its category (nothing without one). */
function triageWords(c: ConvSummary): readonly (string | undefined)[] {
  if (c.category === 'snoozed') return [c.snoozedUntil ? `Reminds you ${whenWords(c.snoozedUntil)}` : undefined];
  if (c.category === 'settled') return [settledWords(c.settledWhy)];
  return [c.back ? 'Back' : undefined];
}
