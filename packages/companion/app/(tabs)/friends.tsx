import { router } from 'expo-router';
import { Hash } from 'lucide-react-native';
import { ScrollView, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { chatHref } from '../../components/Conv';
import { Header, Screen, useScrolled } from '../../components/Screen';
import { Avatar, Card, Hairline, IconBadge, Press, T } from '../../components/ui';
import { ago, useComputerWords, useView } from '../../lib/hooks';
import type { ChatsView, PeopleView } from '../../lib/link/protocol';
import { color, ink, TAB_BAR_H, tint } from '../../lib/theme';

const ORDER = { online: 0, away: 1, dnd: 2, offline: 3 } as const;
const WORD = { online: 'Online', away: 'Away', dnd: 'Busy', offline: 'Offline' } as const;

/** Friends: the people you work with (who's online first), then your DMs and channels with them. */
export default function Friends() {
  const w = useComputerWords();
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  const peopleView = useView<PeopleView>('people');
  const chatsView = useView<ChatsView>('chats');
  const people = [...(peopleView?.data.people ?? [])].sort((a, b) => ORDER[a.presence] - ORDER[b.presence]);
  const chats = chatsView?.data.chats ?? [];
  const loading = !peopleView && !chatsView;
  return (
    <Screen>
      <Header scrolled={scrolled} title="Friends" at={chatsView?.at ?? peopleView?.at} />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ paddingTop: 4, paddingBottom: TAB_BAR_H + insets.bottom + 40 }} showsVerticalScrollIndicator={false}>
        {loading ? (
          <T v="callout" style={{ paddingHorizontal: 20 }}>
            Loading your friends…
          </T>
        ) : !people.length && !chats.length ? (
          <View style={{ paddingHorizontal: 32, paddingTop: 48, alignItems: 'center', gap: 6 }}>
            <T v="heading">No friends yet</T>
            <T v="callout" style={{ textAlign: 'center' }}>
              {`Add friends in Beluga on ${w.your}. They and your chats with them show up here.`}
            </T>
          </View>
        ) : null}

        {people.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 6, paddingHorizontal: 12, paddingBottom: 14 }}>
            {people.map((p) => (
              <Press key={p.peerId} onPress={() => router.push(`/person/${encodeURIComponent(p.peerId)}`)} accessibilityLabel={`${p.name}, ${WORD[p.presence]}`} style={{ width: 70, alignItems: 'center', gap: 6, paddingVertical: 4 }}>
                <Avatar name={p.name} size={52} presence={p.presence} />
                <T v="caption" c={p.presence === 'offline' ? color.text3 : color.text} numberOfLines={1} style={{ fontWeight: '500', maxWidth: 66 }}>
                  {p.name}
                </T>
              </Press>
            ))}
          </ScrollView>
        ) : null}

        {chats.length ? (
          <View>
            <T v="eyebrow" style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
              Messages
            </T>
            <Card style={{ marginHorizontal: 16, overflow: 'hidden' }}>
              {chats.map((c, i) => (
                <Animated.View key={c.topic} entering={FadeIn.duration(180)}>
                  {i ? <Hairline style={{ marginLeft: 72 }} /> : null}
                  <Press onPress={() => router.push(chatHref(c.topic))} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14 }}>
                    {c.kind === 'group' ? <IconBadge Icon={Hash} tone="sky" size={44} square /> : <Avatar name={c.name} size={44} />}
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <T v="body" numberOfLines={1} style={{ flex: 1, fontWeight: c.unread ? '700' : '500' }}>
                          {c.name}
                        </T>
                        <T v="caption">{ago(c.lastAt)}</T>
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <T v="callout" numberOfLines={1} style={{ flex: 1 }} c={c.unread ? color.text : color.text2}>
                          {c.last}
                        </T>
                        {c.unread ? (
                          <View style={{ minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, backgroundColor: tint.sky, alignItems: 'center', justifyContent: 'center' }}>
                            <T v="caption" c={ink.sky} style={{ fontWeight: '800', fontSize: 11 }}>
                              {c.unread}
                            </T>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  </Press>
                </Animated.View>
              ))}
            </Card>
          </View>
        ) : people.length ? (
          <T v="callout" style={{ paddingHorizontal: 20, paddingTop: 8 }}>
            No messages yet. Tap a friend to write to them.
          </T>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
