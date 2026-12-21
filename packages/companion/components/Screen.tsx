import { router } from 'expo-router';
import { Bell, ChevronLeft, CircleCheck, CircleX, Info, MoonStar, RefreshCw, Smartphone, Trash2, TriangleAlert, X } from 'lucide-react-native';
import { type ReactNode, useState } from 'react';
import { type NativeScrollEvent, type NativeSyntheticEvent, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { asOf, useLink, useOutbox, useToasts, useComputerWords } from '../lib/hooks';
import { store } from '../lib/store';
import { color, spring } from '../lib/theme';
import { Card, IconBadge, Press, T, type Tone } from './ui';
import { WhySheet } from './WhySheet';

/**
 * Has the content scrolled under the header? For the header's hairline: a solid header, and a
 * divider only once something passes under it (no fades).
 */
export function useScrolled(): { scrolled: boolean; onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void } {
  const [scrolled, setScrolled] = useState(false);
  return { scrolled, onScroll: (e) => setScrolled(e.nativeEvent.contentOffset.y > 2) };
}

/** A screen: the warm background and the safe area. */
export function Screen({ children, style }: { readonly children: ReactNode; readonly style?: ViewStyle }) {
  return <View style={[{ flex: 1, backgroundColor: color.bg }, style]}>{children}</View>;
}

/**
 * For a screen with no header (Home): the status bar keeps a solid strip of the background, so
 * what scrolls up never runs under the clock, and a hairline shows once it has.
 */
export function StatusShade({ scrolled }: { readonly scrolled?: boolean }) {
  const insets = useSafeAreaInsets();
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: insets.top, backgroundColor: color.bg, zIndex: 2 }}>
      {scrolled ? <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(160)} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: color.hairline }} /> : null}
    </View>
  );
}

/** A screen's title, a back button when it isn't a tab, and what sits at the right ("•••"). */
export function Header({ title, subtitle, back, right, eyebrow, at, scrolled, lead, meta, below }: { readonly title: string; readonly subtitle?: string; readonly back?: boolean; readonly right?: ReactNode; readonly eyebrow?: string; /** When the view shown arrived (for "as of"). */ readonly at?: number; /** Content has scrolled under it: a hairline divider shows. */ readonly scrolled?: boolean; /** Before the title (a project's mark). */ readonly lead?: ReactNode; /** One quiet line under the title (where it is, what it's doing). */ readonly meta?: ReactNode; /** Inside the header, under its row and above its hairline (a conversation's context line). */ readonly below?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: insets.top + 6, paddingBottom: below ? 0 : 8, backgroundColor: color.bg, zIndex: 2 }}>
      <View style={{ paddingHorizontal: back ? 12 : 20 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 10 }}>
        {back ? (
          <Press onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} accessibilityLabel="Back" hitSlop={12} style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginRight: -4 }}>
            <ChevronLeft color={color.text} size={26} strokeWidth={1.9} />
          </Press>
        ) : null}
        {lead}
        <View style={{ flex: 1 }}>
          {eyebrow ? (
            <T v="caption" numberOfLines={1}>
              {eyebrow}
            </T>
          ) : null}
          <T v={back ? 'heading' : 'title'} numberOfLines={1} style={back ? { fontSize: 17, fontWeight: '700' } : null}>
            {title}
          </T>
          {meta ? (
            typeof meta === 'string' ? (
              <T v="caption" numberOfLines={1}>
                {meta}
              </T>
            ) : (
              meta
            )
          ) : null}
        </View>
        {right}
      </View>
      {subtitle ? (
        <T v="callout" style={{ marginTop: 4 }}>
          {subtitle}
        </T>
      ) : null}
      <AwayBand at={at} />
      </View>
      {below ? <View style={{ paddingTop: 8 }}>{below}</View> : null}
      {scrolled ? <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(150)} pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: color.hairlineStrong }} /> : null}
    </View>
  );
}

/**
 * Your Mac asleep or out of reach: the last views stay, marked "as of 10:42", and what you do waits
 * in the outbox until it answers. Also: a Mac (or app) too old to talk to.
 */
export function AwayBand({ at }: { readonly at?: number }) {
  const w = useComputerWords();
  const link = useLink();
  const outbox = useOutbox();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState(false);
  const [, setTick] = useState(0);
  if (link.outdated) {
    return (
      <Animated.View entering={FadeIn.duration(180)} style={{ marginTop: 12 }}>
        <Card tone="butter" r={18} style={{ padding: 12, flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <TriangleAlert color={color.warn} size={18} />
          <T v="callout" c={color.warn} style={{ flex: 1, fontWeight: '500' }}>
            {link.outdated === 'mac' ? `Update Beluga on ${w.your}` : 'Update the app'}
          </T>
        </Card>
      </Animated.View>
    );
  }
  const retrying = link.phase === 'dialing' && link.diagnosis?.auto === true;
  const away = link.phase === 'asleep' || retrying || (link.phase === 'closed' && outbox.length > 0) || (link.phase === 'refused' && link.diagnosis !== undefined);
  // Said in words when we know why (no internet, a network that won't connect, the Mac away…).
  const d = link.phase === 'closed' ? undefined : link.diagnosis;
  // Closed with ×: gone on every screen until the link's state changes (then it says the new state).
  const key = `${link.phase}|${d?.title ?? ''}`;
  if (!away || awayHidden === key) return null;
  const meta = [d?.auto ? (retrying ? 'Connecting…' : 'Trying again by itself') : undefined, at ? asOf(at) : undefined, outbox.length ? `${outbox.length} waiting` : undefined].filter(Boolean).join(' · ');
  return (
    <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut} layout={LinearTransition.duration(180)} style={{ marginTop: 8 }}>
      <View style={{ borderRadius: 16, backgroundColor: color.sunken, paddingVertical: 6, paddingLeft: 12, paddingRight: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Press haptics={false} onPress={() => (outbox.length ? setOpen((o) => !o) : d ? setWhy(true) : undefined)} accessibilityLabel={`${d?.title ?? `${w.Title} asleep`}. ${meta}`} style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <MoonStar color={color.text2} size={15} />
            <T v="caption" c={color.text} numberOfLines={1} style={{ flexShrink: 1, fontWeight: '600' }}>
              {d?.title ?? `${w.Title} asleep`}
            </T>
            {meta ? (
              <T v="caption" numberOfLines={1} style={{ flexShrink: 1 }}>
                {meta}
              </T>
            ) : null}
          </Press>
          {d?.action === 'pair-again' ? (
            <Press
              onPress={async () => {
                await store.signOut();
                router.replace('/pair');
              }}
              accessibilityLabel="Pair again"
              hitSlop={6}
              style={{ height: 28, paddingHorizontal: 10, borderRadius: 14, backgroundColor: color.card, flexDirection: 'row', alignItems: 'center', gap: 5 }}
            >
              <Smartphone color={color.text} size={13} />
              <T v="caption" c={color.text} style={{ fontWeight: '600' }}>
                Pair again
              </T>
            </Press>
          ) : (
            <Press onPress={() => store.retry()} accessibilityLabel="Try again" hitSlop={6} style={{ height: 28, paddingHorizontal: 10, borderRadius: 14, backgroundColor: color.card, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <RefreshCw color={color.text} size={13} />
              <T v="caption" c={color.text} style={{ fontWeight: '600' }}>
                Retry
              </T>
            </Press>
          )}
          <Press
            onPress={() => {
              awayHidden = key;
              setTick((n) => n + 1);
            }}
            accessibilityLabel="Hide"
            hitSlop={6}
            style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}
          >
            <X color={color.text3} size={15} />
          </Press>
        </View>
        {open && outbox.length ? (
          <Animated.View entering={FadeIn} style={{ marginTop: 8, marginBottom: 4, marginRight: 8, gap: 6 }}>
            {outbox.map((o) => (
              <View key={o.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <T v="caption" style={{ flex: 1 }} numberOfLines={1}>
                  {o.call.label}
                </T>
                <Press onPress={() => store.discard(o.id)} accessibilityLabel="Discard" hitSlop={8}>
                  <Trash2 color={color.text2} size={15} />
                </Press>
              </View>
            ))}
          </Animated.View>
        ) : null}
      </View>
      <WhySheet diagnosis={d} visible={why} onDismiss={() => setWhy(false)} onRetry={() => store.retry()} window />
    </Animated.View>
  );
}

/** The away line closed with ×, for this state of the link (module-wide: every header reads it). */
let awayHidden: string | undefined;

const TOAST_ICON = { ok: CircleCheck, error: CircleX, warn: Bell, info: Info } as const;
const TOAST_TONE: Record<string, Tone> = { ok: 'mint', error: 'rose', warn: 'butter', info: 'sky' };

/** In-app notices (a nudge while linked, a queued action, an answer sent). */
export function Toasts() {
  const toasts = useToasts();
  const insets = useSafeAreaInsets();
  return (
    // Under the header's row (back, title, •••), never over it: a toast never hides the way back.
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { paddingTop: insets.top + 58, alignItems: 'center' }]}>
      {toasts.map((t) => (
        <Animated.View key={t.id} entering={FadeIn.duration(180)} exiting={FadeOut.duration(200)} layout={LinearTransition.duration(180)} style={{ width: '92%', marginBottom: 8 }}>
          <Press
            onPress={() => {
              store.dismissToast(t.id);
              if (t.topic?.startsWith('conv:')) router.push(`/conv/${encodeURIComponent(t.topic.slice(5))}`);
              else if (t.topic?.startsWith('chat:')) router.push(`/chat/${encodeURIComponent(t.topic.slice(5))}`);
              else if (t.topic?.startsWith('sentinel:')) router.push(`/sentinel/${encodeURIComponent(t.topic.slice(9))}`);
            }}
          >
            <Card r={18} style={{ paddingVertical: 10, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <IconBadge Icon={TOAST_ICON[t.tone ?? 'info']!} tone={TOAST_TONE[t.tone ?? 'info'] ?? 'sky'} size={30} />
              <T v="callout" c={color.text} numberOfLines={2} style={{ flex: 1 }}>
                {t.text}
              </T>
              {t.action ? (
                <Press
                  onPress={() => {
                    store.dismissToast(t.id);
                    t.action!.run();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={t.action.label}
                  hitSlop={8}
                  style={{ height: 32, paddingHorizontal: 14, borderRadius: 16, justifyContent: 'center', backgroundColor: color.sunken }}
                >
                  <T v="caption" c={color.text} style={{ fontWeight: '700' }}>
                    {t.action.label}
                  </T>
                </Press>
              ) : null}
            </Card>
          </Press>
        </Animated.View>
      ))}
    </View>
  );
}
