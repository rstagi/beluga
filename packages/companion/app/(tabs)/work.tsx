import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FactoryList, useFactories } from '../../components/Factory';
import { PlansList } from '../../components/Plans';
import { Header, Screen, useScrolled } from '../../components/Screen';
import { Segments } from '../../components/Segments';
import { TasksList } from '../../components/Tasks';
import { useSupports, useView } from '../../lib/hooks';
import type { PlansView, TasksView } from '../../lib/link/protocol';
import { TAB_BAR_H } from '../../lib/theme';

/** Work: your plans and your tasks (the chats themselves are in Chats), and the factory you're in (BLG-1543), only when you're in one. */
export default function Work() {
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  const plans = useView<PlansView>('plans');
  const tasksOn = useSupports('tasks');
  const tasks = useView<TasksView>(tasksOn ? 'tasks' : undefined);
  const { tab: wanted } = useLocalSearchParams<{ tab?: string }>();
  const factories = useFactories();
  const [picked, setTab] = useState<'plans' | 'tasks' | 'factory'>(wanted === 'tasks' && tasksOn ? 'tasks' : wanted === 'factory' ? 'factory' : 'plans');
  // Out of every factory now: back to Plans.
  const tab = picked === 'factory' && !factories.length ? 'plans' : picked;
  const waitsForYou = factories.reduce((n, f) => n + f.queue.filter((q) => q.mine && q.state === 'waiting').length, 0);
  const runningPlans = plans?.data.plans.filter((p) => p.state === 'running').length ?? 0;
  const inReview = tasks?.data.projects.reduce((n, p) => n + (p.groups.find((g) => g.status === 'in_review')?.tasks.length ?? 0), 0) ?? 0;

  return (
    <Screen>
      <Header scrolled={scrolled} title="Work" at={(tab === 'tasks' ? tasks : plans)?.at} />
      {tasksOn || factories.length ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <Segments
            value={tab}
            onChange={setTab}
            options={[
              { key: 'plans', label: 'Plans', badge: runningPlans },
              ...(tasksOn ? [{ key: 'tasks' as const, label: 'Tasks', badge: inReview }] : []),
              ...(factories.length ? [{ key: 'factory' as const, label: factories.length === 1 ? factories[0]!.name : 'Factories', badge: waitsForYou }] : []),
            ]}
          />
        </View>
      ) : null}
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ paddingTop: 8, paddingBottom: TAB_BAR_H + insets.bottom + 40 }} showsVerticalScrollIndicator={false}>
        <Animated.View key={tab} entering={FadeIn.duration(160)}>
          {tab === 'tasks' ? <TasksList /> : tab === 'factory' ? <FactoryList /> : <PlansList />}
        </Animated.View>
      </ScrollView>
    </Screen>
  );
}
