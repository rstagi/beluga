import { THREAD_LIMITS_DEFAULT, THREAD_LIMIT_ROWS, type ThreadLimits } from '@beluga/shared/threads.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Group, Row, Select, Switch } from './settings-controls.js';

/** Settings › Agent › Agent threads: whether your agents' runs get the thread tools. Off, the next run has none. */
export function AgentThreadsSettings() {
  const api = useApi();
  const on = useApp((st) => st.prefs.agentThreads ?? false);
  const move = useApp((st) => st.prefs.moveToWorktree ?? 'auto');
  return (
    <Group title="Agent threads">
      <Row label="When a chat needs to change files" detail="The chat gets a new worktree of the project and goes on there, with the whole conversation. Ask me first shows a card before each one.">
        <Select
          label="When a chat needs to change files"
          value={move}
          onChange={(v) => void api.session.setPrefs({ moveToWorktree: v === 'ask' ? 'ask' : 'auto' })}
          options={[
            { value: 'auto', label: 'Right away' },
            { value: 'ask', label: 'Ask me first' },
          ]}
        />
      </Row>
      <Row label="Let your agents start threads" detail="An agent can start child chats, each with its own agent, for big separate jobs at the same time, and read their results. Only you change this. It applies from the next run.">
        <Switch label="Agent threads" on={on} onChange={(v) => void api.session.setPrefs({ agentThreads: v })} />
      </Row>
    </Group>
  );
}

/** Settings › Agent › Thread limits: how far your agents' threads go. The next thread_start reads them. */
export function ThreadLimitsSettings() {
  const api = useApi();
  const limits = useApp((st) => st.prefs.threadLimits ?? THREAD_LIMITS_DEFAULT);
  const set = (key: keyof ThreadLimits, value: number): void => void api.session.setPrefs({ threadLimits: { ...limits, [key]: value } });
  return (
    <Group title="Thread limits">
      {THREAD_LIMIT_ROWS.map(({ key, label, detail, presets }) => {
        // A number set in settings.json by hand still shows as itself.
        const values = presets.includes(limits[key]) ? presets : [...presets, limits[key]].sort((a, b) => a - b);
        return (
          <Row key={key} label={label} detail={detail}>
            <Select label={label} value={String(limits[key])} onChange={(v) => set(key, Number(v))} options={values.map((n) => ({ value: String(n), label: String(n) }))} />
          </Row>
        );
      })}
    </Group>
  );
}
