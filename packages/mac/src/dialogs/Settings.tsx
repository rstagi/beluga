import { ASSISTANT_TITLE, COMPUTER_WORD } from '@beluga/shared/assistant.js';
import { baseName } from '@beluga/shared/os-path.js';
import { DONE_BUTTON_CHOICES, SHIP_BUTTON_CHOICES, isDoneButton, isShipButton } from '../lib/ship-button.js';
import * as Dialog from '@radix-ui/react-dialog';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { TRUST_INFO, trustOf } from '@beluga/core/trust.js';
import { BRANCH_PREFIX_RE, EFFORTS, type LowPower, START_MODES } from '@beluga/shared/settings-schema.js';
import { MODE_INFO } from '../chat/compose-mode.js';
import { PR_TITLE_RULE_MAX, WORKTREE_NAME_RULE_MAX } from '@beluga/shared/naming.js';
import { WRITING_STYLE_INFO, WRITING_STYLES } from '@beluga/shared/writing-style.js';
import { FETCH_EVERY_CHOICES, FETCH_EVERY_DEFAULT, fetchEveryWords } from '@beluga/shared/background-fetch.js';
import { CLAUDE_AGENT } from '@beluga/protocol.js';
import { LOCAL_RUNTIME } from '@beluga/shared/local-endpoints.js';
import { agentChoiceLabel, agentChoices, agentForChoice, choiceForAgent } from '@beluga/ui/agent-choice.js';
import { EFFORT_INFO, agentEntries, modelInfo, myModel, myRuntime, setMyAgent } from '../chat/ModelPicker.js';
import { HIDEABLE_BUTTONS, TUNNEL_LABELS, TUNNEL_ORDER } from '@beluga/ui/settings-menus.js';
import { Icon } from '../components/Icon.js';
import { Avatar, Button, Dot, cx } from '../components/ui.js';
import { openSheet } from '../lib/sheets.js';
import { runtimeMark } from '@beluga/shared/agent-marks.js';
import type { RuntimeState } from '@beluga/shared/agent-runtimes.js';
import { CopyCommand, LOCAL_MODELS_ID, useAgents } from '../onboarding/AgentsStep.js';
import { fixLabel } from '../onboarding/agent-setup.js';
import { APP_VERSION, inApp, webServed } from '../lib/boot.js';
import { revealInFinder } from '../lib/files.js';
import { type SettingsPane, useApi, useApp, useBeluga, useUi } from '../lib/beluga.js';
import { ACCENTS, type Accent, setPrefs, useChosenPrefs, usePrefs } from '../lib/prefs.js';
import { themeFor } from '../lib/themes.js';
import { useOwnNameField } from '../lib/use-own-name.js';
import { useDocTheme } from '../components/markdown/use-doc-theme.js';
import { ThemeGroups } from './ThemePicker.js';
import { PromptsGroup } from './PromptsSettings.js';
import { foldsForCategories } from '../layout/attention-model.js';
import { ChromeAccessSettings } from '../gateway/ChromeAccessSettings.js';
import { EnvironmentSettings } from './EnvironmentSettings.js';
import { StartersSettings } from './StartersSettings.js';
import { ReportProblemRow } from './ReportProblemRow.js';
import { ContextSettings } from './ContextSettings.js';
import { UsageLimitSettings } from './UsageLimitSettings.js';
import { SubscriptionsSettings } from './SubscriptionsSettings.js';
import { ParallelSettings } from './ParallelSettings.js';
import { HeavyWorkSettings } from './HeavyWorkSettings.js';
import { AgentThreadsSettings, ThreadLimitsSettings } from './AgentThreadsSettings.js';
import { ChatLimitSettings } from './ChatLimitSettings.js';
import { AutopilotWaitSettings } from './AutopilotWaitSettings.js';
import { PlanDefaultsSettings } from './PlanDefaultsSettings.js';
import { ArchiveSettledRow } from './ArchiveSettledRow.js';
import { ConnectionsSettings } from './ConnectionsSettings.js';
import { McpSettings } from './McpSettings.js';
import { ExternalAgentsSettings } from './ExternalAgentsSettings.js';
import { LaunchFlagsSettings } from './LaunchFlagsSettings.js';
import { LocalModelsSettings } from './LocalModelsSettings.js';
import { AcpAgentsSettings } from './AcpAgentsSettings.js';
import { EarningsSettings } from './EarningsSettings.js';
import { NotificationSettings } from './NotificationSettings.js';
import { VoiceSettings } from './VoiceSettings.js';
import { KeyboardSettings } from './KeyboardSettings.js';
import { ExperimentalSettings } from './ExperimentalSettings.js';
import { ClaudeCodePathSettings } from './ClaudeCodePathSettings.js';
import { WebAccessSettings } from './WebAccessSettings.js';
import { Group, Row, Select, Switch } from './settings-controls.js';
import { LOCALES, type LanguagePref, languagePref, setLanguage } from '../i18n/index.js';
import { PANES } from './settings-index.js';
import { DeviceLockSettings, useDeviceLockOffered } from '../factory/device/DeviceLock.js';
import { SettingsSearchField, SettingsSearchResults, useSettingsSearch } from './SettingsSearch.js';
import { MaintainerChip } from './SupportSheets.js';
import s from './settings.module.css';
import { TerminalSettings } from './TerminalSettings.js';
import { FireSettings } from './FireSettings.js';
import { MenuBarSettings } from './MenuBarSettings.js';
import { NetworkSettings } from '../network/NetworkSettings.js';
import { befriend, openFriendCard } from '../network/use-net.js';
import { PhoneSettings } from '../phone/Phone.js';
import { MachinesSettings } from './MachinesSettings.js';
import { AccountSettings } from './AccountSettings.js';
import { AccessSettings } from '../gateway/AccessSettings.js';
import { UpdateAboutRow, UpdateSettingsGroup } from './UpdateSettings.js';
import { TelemetrySettingsGroup } from './TelemetrySettings.js';
import { TracesSettings } from './TracesSettings.js';
import { SlackSettings } from './SlackSettings.js';
import { GITHUB_URL } from '../lib/support.js';
import { openExternal } from '../lib/system.js';
import { shortcutKeys } from '../lib/shortcuts.js';
import { keyPlatform } from '../lib/shortcuts-model.js';
import { cmdReturn, returnName, revealLabel, yourComputer } from '../lib/os-words.js';

/** Your profile picture: friends and people in your groups get it once and keep it (net/mesh/avatars.ts). */
function PictureRow() {
  const api = useApi();
  const me = useApp((st) => st.network.self);
  const on = useApp((st) => st.network.enabled);
  const fallbackName = useApp((st) => st.self?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const run = (b64: string | null): void => {
    setBusy(true);
    setError(undefined);
    api.network['avatar.set'](b64).then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        setError(err instanceof Error ? err.message : String(err));
      },
    );
  };
  const pick = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      run(await squarePicture(file));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const detail = !on ? 'Turn on the Beluga network to share a picture.' : (error ?? 'Friends and people in your groups see it, and keep a copy.');
  return (
    <Row label="Your picture" detail={detail}>
      <span className={s.pictureRow}>
        {me ? <Avatar name={me.name || fallbackName} id={me.peerId} size={32} /> : null}
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/heic" hidden onChange={(e) => void pick(e.target.files?.[0]).finally(() => (e.target.value = ''))} />
        <Button size="small" icon="image" disabled={!on || busy} onClick={() => input.current?.click()}>
          {me?.avatar ? 'Change…' : 'Choose…'}
        </Button>
        {me?.avatar ? (
          <Button size="small" variant="quiet" disabled={busy} onClick={() => run(null)}>
            Remove
          </Button>
        ) : null}
      </span>
    </Row>
  );
}

/** A picture cropped to its middle square and shrunk to 256 px, small enough to send (base64). */
async function squarePicture(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That picture couldn't be opened. Try a PNG or JPEG.");
  });
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(256, side);
  const g = canvas.getContext('2d');
  if (!g) throw new Error("That picture couldn't be drawn");
  g.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type: string, quality: number): Promise<Blob | null> => new Promise((done) => canvas.toBlob(done, type, quality));
  // WebP where the browser writes it (WebKit doesn't: JPEG there), a little rougher until it fits.
  for (const quality of [0.88, 0.78, 0.65, 0.5]) {
    let blob = await encode('image/webp', quality);
    if (blob?.type !== 'image/webp') blob = await encode('image/jpeg', quality);
    if (blob && blob.size <= 90 * 1024) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      return btoa(bin);
    }
  }
  throw new Error('That picture is too big to send, even shrunk');
}

/** Start Beluga when you sign in: the app's own switch (packages/mac/src-tauri/src/sign_in.rs), shown only in the app. */
function SignInRow() {
  const [on, setOn] = useState<boolean>();
  useEffect(() => {
    if (!inApp()) return;
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke<boolean>('start_at_sign_in').then(setOn)).catch(() => undefined);
  }, []);
  if (on === undefined) return null;
  const change = (v: boolean): void => {
    setOn(v);
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke('set_start_at_sign_in', { on: v })).catch(() => setOn(!v));
  };
  return (
    <Row label="Start Beluga when I sign in" detail="Beluga starts without its window, so plans go on after a restart.">
      <Switch label="Start Beluga when I sign in" on={on} onChange={change} />
    </Row>
  );
}

function General() {
  const api = useApi();
  const state = useApp((st) => st);
  const prefs = usePrefs();
  // Your name as you typed it (friends see it so); the room uses its handle (BLG-1229). The field
  // follows it until you type, and saves only what you typed (BLG-1469).
  const nameField = useOwnNameField();
  const saveName = (): void => {
    const next = nameField.commit();
    if (next) void api.session.rename(next);
  };
  return (
    <>
      <Group>
        <Row label="Your name" detail="What friends see in the room.">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveName();
            }}
          >
            <input id="settings-name" aria-label="Your name" className={s.text} value={nameField.value} onChange={(e) => nameField.edit(e.target.value)} onBlur={saveName} />
          </form>
        </Row>
        <PictureRow />
        <Row label="Language" detail="The language of Beluga’s windows and menus. Beluga reloads to switch.">
          <Select<LanguagePref> label="Language" value={languagePref()} options={LOCALES} onChange={setLanguage} />
        </Row>
        <SignInRow />
        <Row label="Friends' requests for your agent" detail="For people you haven't picked a trust level for.">
          <Select
            label="Default policy"
            value={state.policy}
            onChange={(v) => void api.session.setClaudeSharing(v)}
            options={[
              { value: 'ask', label: 'Ask me each time' },
              { value: 'auto', label: 'Allow everyone' },
              { value: 'deny', label: 'Keep it private' },
            ]}
          />
        </Row>
      </Group>
      <Group title="Other AI apps">
        <Row label="Import conversations" detail="Bring in chats from Claude Code, Codex, Gemini CLI, claude.ai, ChatGPT and Gemini. Each one becomes a chat here.">
          <Button size="small" icon="download" onClick={() => openSheet({ kind: 'import_conversation' })}>
            Import…
          </Button>
        </Row>
      </Group>
      {/* A browser runs the build its server serves: the server's Beluga updates, not the page. */}
      {webServed() ? null : <UpdateSettingsGroup />}
      <TelemetrySettingsGroup />
      <Group title="Writing">
        <Row label="Send with" detail={prefs.sendWith === 'enter' ? 'Shift+Return makes a new line.' : 'Return makes a new line.'}>
          <Select
            label="Send with"
            value={prefs.sendWith}
            onChange={(v) => setPrefs({ sendWith: v })}
            options={[
              { value: 'enter', label: returnName() },
              { value: 'cmd-enter', label: cmdReturn(' ') },
            ]}
          />
        </Row>
        <Row label="Send during a turn" detail="Queue waits for the turn to finish. Steer sends to the current turn. The secondary action uses the other choice. Agents that cannot steer always queue.">
          <Select
            label="Send during a turn"
            value={prefs.sendDuringTurn}
            onChange={(v) => setPrefs({ sendDuringTurn: v })}
            options={[
              { value: 'queue', label: 'Queue' },
              { value: 'steer', label: 'Steer' },
            ]}
          />
        </Row>
        <Row label="Suggest your next message" detail="After Claude answers you, the empty message box shows what you may say next. Tab writes it there. Each suggestion is a short request that counts toward your usage.">
          <Switch label="Suggest your next message" on={state.prefs.promptSuggestions} onChange={(v) => void api.session.setPrefs({ promptSuggestions: v })} />
        </Row>
        <Row label="Open files from the chat in">
          <Select
            label="Open files from the chat in"
            value={prefs.chatFiles}
            onChange={(v) => setPrefs({ chatFiles: v })}
            options={[
              { value: 'viewer', label: 'Beluga' },
              { value: 'app', label: 'Their own app' },
            ]}
          />
        </Row>
        <Row label="Show times next to messages">
          <Switch label="Times" on={prefs.timestamps} onChange={(v) => setPrefs({ timestamps: v })} />
        </Row>
        <Row label="The agent's steps once it answers" detail="Folded, the answer stands on its own; Show Steps on the answer opens them again.">
          <Select
            label="Steps"
            value={prefs.doneSteps}
            onChange={(v) => setPrefs({ doneSteps: v })}
            options={[
              { value: 'fold', label: 'Fold them away' },
              { value: 'show', label: 'Keep them showing' },
            ]}
          />
        </Row>
      </Group>
      <EarningsSettings />
    </>
  );
}

const LOW_POWER_OPTIONS: ReadonlyArray<{ value: LowPower; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'battery', label: 'On battery' },
  { value: 'always', label: 'Always' },
];

const IDLE_DAYS: readonly number[] = [0, 1, 3, 7, 14, 30];
const idleWords = (days: number): string => (days === 0 ? 'Never' : `After ${days} day${days === 1 ? '' : 's'}`);

function Appearance() {
  const prefs = useChosenPrefs();
  const api = useApi();
  const lowPower = useApp((st) => st.prefs.lowPower ?? 'off');
  const saving = useApp((st) => st.powerSaving);
  const savingNote = saving ? 'Off while Low Power mode saves power.' : undefined;
  const theme = themeFor(useDocTheme(), prefs);
  const themeAccent = theme.accent !== undefined;
  const daemonPrefs = useApp((st) => st.prefs);
  const idleChoices = [...new Set([...IDLE_DAYS, daemonPrefs.settleIdleDays])].sort((x, y) => x - y);
  // Your folds come back when it's off.
  const turnCategories = (on: boolean): void => {
    setPrefs(foldsForCategories(on, prefs));
    void api.session.setPrefs({ chatCategories: on });
  };
  return (
    <>
      <Group>
        <Row label="Appearance" {...(prefs.appearance === 'system' ? { detail: `Your light theme by day and your dark theme at night, as ${yourComputer()} switches.` } : {})}>
          <Select
            label="Appearance"
            value={prefs.appearance}
            onChange={(v) => setPrefs({ appearance: v })}
            options={[
              { value: 'system', label: 'Match the system' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </Row>
        <Row label="Accent" detail={`Selection, focus and buttons. “System” follows ${yourComputer()}${themeAccent ? `; the one beside it is ${theme.name}’s own` : ''}.`}>
          <div className={s.swatches}>
            {(Object.keys(ACCENTS) as Accent[]).filter((a) => a !== 'theme' || themeAccent || prefs.accent === 'theme').map((a) => (
              <button key={a} type="button" aria-label={a === 'theme' ? `${theme.name}’s own` : a} {...(a === 'theme' ? { title: `${theme.name}’s own` } : {})} aria-pressed={prefs.accent === a} className={cx(s.swatch, prefs.accent === a && s.swatchOn)} style={{ background: a === 'system' ? 'conic-gradient(#3b82f6, #8b5cf6, #e11d48, #d97706, #059669, #3b82f6)' : ACCENTS[a] }} onClick={() => setPrefs({ accent: a })} />
            ))}
          </div>
        </Row>
        <Row label="Style" detail={prefs.look === 'macos' ? 'Round buttons and floating glass panes, as macOS 26 draws its apps.' : 'Softly rounded buttons, with the sidebar and panel the window’s full height.'}>
          <Select
            label="Style"
            value={prefs.look}
            onChange={(v) => setPrefs({ look: v })}
            options={[
              { value: 'beluga', label: 'Beluga' },
              { value: 'macos', label: 'macOS' },
            ]}
          />
        </Row>
      </Group>
      <ThemeGroups />
      <Group title="Low Power">
        <Row
          label="Low Power mode"
          detail={`Beluga does less and shows less to save the battery: no motion or blur, the window redraws a few times a second, terminals skip the GPU, background checks come less often, and idle terminals rest sooner. On battery counts macOS Low Power Mode too.${saving ? ' Saving power now.' : ''}`}
        >
          <Select label="Low Power mode" value={lowPower} onChange={(v) => void api.session.setPrefs({ lowPower: v })} options={LOW_POWER_OPTIONS.map((o) => ({ ...o }))} />
        </Row>
        <Row label="Stay awake while agents work" detail="The display still turns off.">
          <Switch label="Stay awake while agents work" on={daemonPrefs.awakeWhileWorking ?? true} onChange={(v) => void api.session.setPrefs({ awakeWhileWorking: v })} />
        </Row>
      </Group>
      <Group title="Layout">
        <Row label="Text size" detail={`${prefs.textSize} pt · ${[shortcutKeys('zoom-in'), shortcutKeys('zoom-out')].filter(Boolean).join(' and ') || 'Bigger and Smaller Text in the View menu'} work anywhere`}>
          <input className={s.slider} type="range" min={11} max={17} step={1} value={prefs.textSize} onChange={(e) => setPrefs({ textSize: Number(e.target.value) })} />
        </Row>
        <Row label="Density">
          <Select
            label="Density"
            value={prefs.density}
            onChange={(v) => setPrefs({ density: v })}
            options={[
              { value: 'comfortable', label: 'Comfortable' },
              { value: 'compact', label: 'Compact' },
            ]}
          />
        </Row>
        <Row label="Conversation width">
          <Select
            label="Width"
            value={prefs.chatWidth}
            onChange={(v) => setPrefs({ chatWidth: v, chatWidthPicked: true })}
            options={[
              { value: 'narrow', label: 'Narrow' },
              { value: 'wide', label: 'Wide' },
              { value: 'full', label: 'Full window' },
            ]}
          />
        </Row>
        <Row label={`${ASSISTANT_TITLE} in Chats`} detail={`A proposal: every chat with no project can take screenshots, look at this ${COMPUTER_WORD} and start work, and ${ASSISTANT_TITLE}’s chats move into Chats. Off shows them as before.`}>
          <Switch label={`${ASSISTANT_TITLE} in Chats`} on={daemonPrefs.yourMacInChats} onChange={(on) => void api.session.setPrefs({ yourMacInChats: on })} />
        </Row>
        <Row label="Sidebar categories" detail="Sort chats into Inbox, Working, Later and Settled, in place of Unread and Chats.">
          <Switch label="Sidebar categories" on={daemonPrefs.chatCategories} onChange={turnCategories} />
        </Row>
        {daemonPrefs.chatCategories ? (
          <>
            <Row label="New chats in the Inbox" detail="At the bottom, the chat waiting longest is first. What needs you stays on top.">
              <Select
                label="New chats in the Inbox"
                value={daemonPrefs.inboxNewChats}
                onChange={(v) => void api.session.setPrefs({ inboxNewChats: v })}
                options={[
                  { value: 'top', label: 'Top' },
                  { value: 'bottom', label: 'Bottom' },
                ]}
              />
            </Row>
            <Row label="Chat rows" detail="One line each, or two lines with what happened last.">
              <Select
                label="Chat rows"
                value={prefs.categoryRows}
                onChange={(v) => setPrefs({ categoryRows: v })}
                options={[
                  { value: 'one', label: 'One line' },
                  { value: 'two', label: 'Two lines' },
                ]}
              />
            </Row>
            <Row label="Settle when a pull request merges" detail="The chat moves to Settled when its pull request merges.">
              <Switch label="Settle when a pull request merges" on={daemonPrefs.settleOnMerge} onChange={(v) => void api.session.setPrefs({ settleOnMerge: v })} />
            </Row>
            <Row label="Settle idle chats" detail="A chat with no activity for this long moves to Settled. An open pull request stops it.">
              <Select label="Settle idle chats" value={String(daemonPrefs.settleIdleDays)} onChange={(v) => void api.session.setPrefs({ settleIdleDays: Number(v) })} options={idleChoices.map((d) => ({ value: String(d), label: idleWords(d) }))} />
            </Row>
            <ArchiveSettledRow />
          </>
        ) : (
          <Row label="Unread in the sidebar" detail="Conversations that finished or need you, listed at the top while there are any.">
            <Switch label="Unread in the sidebar" on={prefs.unreadSection} onChange={(v) => setPrefs({ unreadSection: v })} />
          </Row>
        )}
        <Row label="Sidebar width">
          <input className={s.slider} type="range" min={200} max={360} step={4} value={prefs.sidebarWidth} onChange={(e) => setPrefs({ sidebarWidth: Number(e.target.value) })} />
        </Row>
        <Row label="Reduce motion" {...(savingNote ? { detail: savingNote } : {})}>
          <Switch label="Reduce motion" on={prefs.reduceMotion} onChange={(v) => setPrefs({ reduceMotion: v })} />
        </Row>
        {keyPlatform() === 'mac' && !webServed() && (
          <Row label="Reduce transparency" detail={savingNote ?? 'A solid sidebar, with no blur behind the window. Lighter on slower Macs.'}>
            <Switch label="Reduce transparency" on={prefs.reduceTransparency} onChange={(v) => setPrefs({ reduceTransparency: v })} />
          </Row>
        )}
      </Group>
      <Group title="Chats side by side">
        <Row label="Project colour on headers" detail="Each chat's header takes a faint tint of its project's colour, so chats from different projects tell apart at a glance.">
          <Switch label="Project colour on headers" on={prefs.splitTint} onChange={(on) => setPrefs({ splitTint: on })} />
        </Row>
        <Row label="Chats without the focus">
          <Select
            label="Chats without the focus"
            value={prefs.splitDim}
            onChange={(v) => setPrefs({ splitDim: v })}
            options={[
              { value: 'off', label: 'As they are' },
              { value: 'subtle', label: 'A little greyed' },
              { value: 'more', label: 'Greyed' },
            ]}
          />
        </Row>
        <Row label="Headers">
          <Select
            label="Headers"
            value={prefs.splitHeader}
            onChange={(v) => setPrefs({ splitHeader: v })}
            options={[
              { value: 'compact', label: 'Compact' },
              { value: 'roomy', label: 'Roomy' },
            ]}
          />
        </Row>
      </Group>
    </>
  );
}

const TONE: Record<RuntimeState, 'ok' | 'warn' | 'muted'> = { ready: 'ok', signed_out: 'warn', missing: 'muted', no_endpoint: 'muted' };

/**
 * Your agents (BLG-507): each one Beluga can run with where it stands on this Mac, and its one fix
 * (Sign In, Get Codex, Set Up…); Check Again asks them all now. The same rows as onboarding's.
 */
function AgentsGroup({ mine }: { mine: string }) {
  const api = useApi();
  const { rows, checking, check, act } = useAgents();
  // Your other subscriptions too (the group below): Terminal says to press it after signing in to one.
  const checkAll = (): void => {
    void check();
    void api.subscriptions.check().catch(() => undefined);
  };
  return (
    <Group title="Your agents">
      {rows.map((row) => (
        <div key={row.id} className={s.row} data-testid={`settings-agent-${row.id}`}>
          <Icon name={runtimeMark(row.id)} size={18} />
          <div className={s.rowText}>
            <div className={s.rowLabel}>
              {row.label}
              {row.id === mine && row.state === 'ready' ? <span className={s.agentYours}> · yours</span> : null}
            </div>
            <div className={s.rowDetail}>
              {row.detail}
              {row.fix === 'install' ? (
                <>
                  {' '}
                  <CopyCommand className={s.agentCommand} runtime={row.id} />
                </>
              ) : null}
            </div>
          </div>
          <div className={s.control}>
            <Dot tone={row.state ? TONE[row.state] : 'muted'} />
            {row.words}
            {row.fix ? (
              <Button size="small" onClick={() => act(row)}>
                {fixLabel(row)}
              </Button>
            ) : null}
          </div>
        </div>
      ))}
      <Row label="Signed in or installed one just now?" detail="Beluga looks again by itself when you come back to the window.">
        <Button variant="quiet" icon="refresh" disabled={checking} onClick={checkAll}>
          {checking ? 'Checking…' : 'Check Again'}
        </Button>
      </Row>
    </Group>
  );
}

/**
 * Your agent (BLG-497): one pick of runtime and model, for every conversation that picked none of
 * its own and for @you; then how hard it thinks (only the levels its model takes) and the rest.
 */
function AgentPane() {
  const api = useApi();
  const macPrefs = usePrefs();
  const { ui } = useBeluga();
  const state = useApp((st) => st);
  const p = state.prefs;
  const runtime = myRuntime(p);
  const model = myModel(p);
  const choices = agentChoices(state.runtimes, state.models);
  // A model its runtime doesn't list (yet) takes every level.
  const efforts = new Set<string>(modelInfo(state, runtime, model)?.efforts ?? EFFORTS);
  const effortOptions = EFFORTS.filter((e) => efforts.has(e) || e === p.effort);
  return (
    <>
      <Group>
        <Row label="Your agent" detail="Runs every new conversation and answers when friends write @you. A conversation can pick another in the box you type in; a project, in its settings.">
          <Select
            label="Your agent"
            value={choiceForAgent({ runtime, label: '', ...(model ? { model } : {}) })}
            onChange={(v) => {
              const ref = agentForChoice(v, state.runtimes);
              setMyAgent(api, ref.runtime, ref.label, ref.model ?? '');
            }}
            options={agentEntries(choices)}
            placeholder={choices.find((c) => c.runtime === runtime)?.group ?? runtime}
          />
        </Row>
        <Row label="Thinking effort" detail={efforts.size < EFFORTS.length ? 'Only the levels this model takes.' : undefined}>
          <Select label="Effort" value={p.effort ?? ''} onChange={(v) => void api.session.setPrefs({ effort: (v || null) as (typeof EFFORTS)[number] | null })} options={[{ value: '', label: 'Auto', description: 'Your agent decides, case by case' }, ...effortOptions.map((e) => ({ value: e, label: EFFORT_INFO[e].label, description: EFFORT_INFO[e].detail, ...(efforts.has(e) ? {} : { disabled: true }) }))]} />
        </Row>
        <Row label="Start new work in" detail="How every new chat and worktree starts. Pick another in the box for that one alone; a chat keeps its own mode.">
          <Select
            label="Start new work in"
            value={p.startMode}
            onChange={(v) => void api.session.setPrefs({ startMode: v })}
            options={START_MODES.filter((m) => m !== 'tasks' || state.plans.enabled || p.startMode === 'tasks').map((m) => ({ value: m, label: MODE_INFO[m].label, description: m === 'tasks' ? `${MODE_INFO[m].hint}. A new chat plans first` : MODE_INFO[m].hint }))}
          />
        </Row>
        <Row label="Writing style" detail="How your agents write their answers, summaries and reports in English. Code, quotes and other languages stay as they are, and your own instructions win.">
          <Select
            label="Writing style"
            value={p.writingStyle}
            onChange={(v) => void api.session.setPrefs({ writingStyle: v })}
            options={WRITING_STYLES.map((s) => ({ value: s, label: WRITING_STYLE_INFO[s].label, description: WRITING_STYLE_INFO[s].description }))}
          />
        </Row>
        <Row label="Ask before running commands" detail="Your own agent. Secrets stay blocked either way.">
          <Switch label="Self approval" on={p.selfApproval === 'ask'} onChange={(v) => void api.session.setPrefs({ selfApproval: v ? 'ask' : 'never' })} />
        </Row>
      </Group>
      <PlanDefaultsSettings />
      <AutopilotWaitSettings />
      <AgentsGroup mine={runtime} />
      <SubscriptionsSettings />
      <LaunchFlagsSettings />
      <McpSettings />
      <ConnectionsSettings />
      <div id={LOCAL_MODELS_ID}>
        <LocalModelsSettings />
      </div>
      <AcpAgentsSettings />
      <Group title="In the chat">
        <Row label="Sub-agents">
          <Select
            label="Sub-agents"
            value={p.subagents}
            onChange={(v) => void api.session.setPrefs({ subagents: v })}
            options={[
              { value: 'full', label: 'Every step' },
              { value: 'compact', label: 'One line each' },
              { value: 'hidden', label: 'Just a count' },
            ]}
          />
        </Row>
      </Group>
      <ContextSettings />
      <UsageLimitSettings />
      <ParallelSettings />
      <HeavyWorkSettings />
      <ChatLimitSettings />
      <AgentThreadsSettings />
      {p.agentThreads ? <ThreadLimitsSettings /> : null}
      <Group title="Scratch folder">
        <Row label="Give your agent a scratch folder" detail="Screenshots, JSON, logs and notes your agent makes while it works go to the workspace’s .beluga/scratch/ folder (kept out of git; never touches other tools’ .context/).">
          <Switch label="Scratch folder" on={p.scratchFolder} onChange={(v) => void api.session.setPrefs({ scratchFolder: v })} />
        </Row>
        <Row label="Show the Scratch tab" detail={`Watch that folder live in the right panel, newest first${shortcutKeys('panel-scratch') ? ` (${shortcutKeys('panel-scratch')})` : ''}.`}>
          <Switch label="Scratch tab" on={macPrefs.scratchTab} onChange={(v) => setPrefs({ scratchTab: v })} />
        </Row>
      </Group>
      <Group title="Chat plans">
        <Row label="A chat can run its own plan" detail="Ask any of your chats, in a project or in none, to turn the conversation into a plan: the chat writes and runs it, and shows it in the Plan tab of the right panel. Close it to open a new one; earlier plans stay there, read-only.">
          <Switch label="Chat plans" on={p.chatPlans} onChange={(v) => void api.session.setPrefs({ chatPlans: v })} />
        </Row>
      </Group>
      <PromptsGroup />
    </>
  );
}

/** Projects you hid from the sidebar, each with Show (it comes back where it was). */
function HiddenProjectsGroup() {
  const api = useApi();
  const hidden = useApp((st) => st.hiddenProjects);
  return (
    <Group title="Hidden projects">
      {hidden.length ? (
        hidden.map((root) => (
          <Row key={root} label={baseName(root) || root} detail={root}>
            <Button onClick={() => void api.workspaces.showProject(root)} aria-label={`Show ${baseName(root) || root}`}>
              Show
            </Button>
          </Row>
        ))
      ) : (
        <Row label="None" detail="Hide a project from its menu in the sidebar; it waits here (and under Hidden Projects) until you show it again.">
          {null}
        </Row>
      )}
    </Group>
  );
}

/** What new worktrees' branches start with: saved when you leave the field, if git would take it. */
function BranchPrefixRow() {
  const api = useApi();
  const saved = useApp((st) => st.prefs.branchPrefix);
  const [value, setValue] = useState(saved);
  useEffect(() => setValue(saved), [saved]);
  const ok = BRANCH_PREFIX_RE.test(value);
  const save = (): void => {
    if (ok && value !== saved) void api.session.setPrefs({ branchPrefix: value });
  };
  return (
    <Row label="Branch prefix" detail={ok ? `New branches look like ${value}fix-login.` : 'Use letters, digits and . _ - / only.'}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input aria-label="Branch prefix" className={s.text} value={value} placeholder="none" spellCheck={false} onChange={(e) => setValue(e.target.value.trim())} onBlur={save} />
      </form>
    </Row>
  );
}

/** How new worktrees are named from their first message, in your words (BLG-1230): saved when you leave the field; empty: no rule. */
function WorktreeNameRow() {
  const api = useApi();
  const saved = useApp((st) => st.prefs.worktreeNameRule) ?? '';
  const [value, setValue] = useState(saved);
  useEffect(() => setValue(saved), [saved]);
  const save = (): void => {
    const next = value.trim().slice(0, WORKTREE_NAME_RULE_MAX);
    if (next !== saved) void api.session.setPrefs({ worktreeNameRule: next || null });
  };
  return (
    <Row label="Worktree names" detail="Your rule for names, like “Start with fix, feat or chore”.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input aria-label="Worktree names" className={s.text} value={value} maxLength={WORKTREE_NAME_RULE_MAX} placeholder="No rule" spellCheck={false} onChange={(e) => setValue(e.target.value)} onBlur={save} />
      </form>
    </Row>
  );
}

/** How your agent titles pull requests, in your words (BLG-1033): saved when you leave the field; empty: no rule. */
function PrTitleRow() {
  const api = useApi();
  const saved = useApp((st) => st.prefs.prTitleRule) ?? '';
  const [value, setValue] = useState(saved);
  useEffect(() => setValue(saved), [saved]);
  const save = (): void => {
    const next = value.trim().slice(0, PR_TITLE_RULE_MAX);
    if (next !== saved) void api.session.setPrefs({ prTitleRule: next || null });
  };
  return (
    <Row label="Pull request titles" detail="Your rule for titles, like “feat(scope): summary”.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input aria-label="Pull request titles" className={s.text} value={value} maxLength={PR_TITLE_RULE_MAX} placeholder="No rule" spellCheck={false} onChange={(e) => setValue(e.target.value)} onBlur={save} />
      </form>
    </Row>
  );
}

/** The branch button's main step for work with no PR yet (BLG-1260). Also in its chevron's Main Button ▸. */
/** The branch button once a worktree's work is merged (BLG-1260). Also a pin in its menu. */
function DoneButtonRow() {
  const api = useApi();
  const pins = useApp((st) => st.prefs.branchPins ?? {});
  const merged: string = pins.merged ?? '';
  const done = isDoneButton(merged) ? merged : 'archive';
  return (
    <Row label="Button after merging">
      <Select
        label="Button after merging"
        value={done}
        onChange={(v) => (isDoneButton(v) ? void api.session.setPrefs({ branchPins: { ...pins, merged: v, closed: v } }) : undefined)}
        options={DONE_BUTTON_CHOICES.map((c) => ({ value: c.value, label: c.value === 'archive' ? `${c.label} (default)` : c.label, description: c.detail }))}
      />
    </Row>
  );
}

/** When done (BLG-973): where new worktrees' work goes when no pick comes with one. A project can set its own (Project Settings). */
function WhenDoneRow() {
  const api = useApi();
  const pick = useApp((st) => st.prefs.whenDone ?? 'branch');
  return (
    <Row label="When done" detail="Where a new worktree’s work goes when its agent finishes.">
      <Select
        label="When done"
        value={pick}
        onChange={(v) => void api.session.setPrefs({ whenDone: v === 'land' ? 'land' : 'branch' })}
        options={[
          { value: 'branch', label: 'On its branch (default)' },
          { value: 'land', label: 'Straight to main' },
        ]}
      />
    </Row>
  );
}

function ShipButtonRow() {
  const api = useApi();
  const pins = useApp((st) => st.prefs.branchPins ?? {});
  const unshipped: string = pins.unshipped ?? '';
  const ship = isShipButton(unshipped) ? unshipped : 'pr';
  return (
    <Row label="Main button" detail="For work with no pull request yet.">
      <Select
        label="Main button"
        value={ship}
        onChange={(v) => (isShipButton(v) ? void api.session.setPrefs({ branchPins: { ...pins, unshipped: v, uncommitted: v } }) : undefined)}
        options={SHIP_BUTTON_CHOICES.map((c) => ({ value: c.value, label: c.value === 'pr' ? `${c.label} (default)` : c.label, description: c.detail }))}
      />
    </Row>
  );
}

/** How often Beluga fetches each project on its own (#479): presets, plus a pace set some other way. */
function FetchEveryRow() {
  const api = useApi();
  const every = useApp((st) => st.prefs.fetchEvery ?? FETCH_EVERY_DEFAULT);
  const choices = FETCH_EVERY_CHOICES.includes(every) ? FETCH_EVERY_CHOICES : [...FETCH_EVERY_CHOICES, every].sort((a, b) => a - b);
  const detail = every === 0 ? 'Projects fetch only when you click Fetch or Update main.' : 'Pick Never if your git keys ask each time.';
  return (
    <Row label="Fetch in the background" detail={detail}>
      <Select
        label="Fetch in the background"
        value={String(every)}
        onChange={(v) => void api.session.setPrefs({ fetchEvery: Number(v) })}
        options={choices.map((m) => ({ value: String(m), label: m === FETCH_EVERY_DEFAULT ? `${fetchEveryWords(m)} (default)` : fetchEveryWords(m) }))}
      />
    </Row>
  );
}

/** Who names chats: any model of an agent that can answer one short question on its own (a local model can't yet). */
function ChatNameModelRow() {
  const api = useApi();
  const p = useApp((st) => st.prefs);
  const runtimes = useApp((st) => st.runtimes);
  const models = useApp((st) => st.models);
  const mine = myRuntime(p);
  const small = mine === CLAUDE_AGENT.runtime || mine === LOCAL_RUNTIME ? 'Haiku (default)' : `${runtimes.find((r) => r.id === mine)?.label ?? mine}’s small model (default)`;
  return (
    <Row label="Model for chat names">
      <Select
        label="Model for chat names"
        value={p.chatNameAgent ? choiceForAgent(p.chatNameAgent) : ''}
        onChange={(v) => void api.session.setPrefs({ chatNameAgent: v ? agentForChoice(v, runtimes) : null })}
        options={[{ value: '', label: small }, ...agentEntries(agentChoices(runtimes, models).filter((c) => c.runtime !== LOCAL_RUNTIME))]}
        placeholder={agentChoiceLabel(p.chatNameAgent, runtimes, models)}
      />
    </Row>
  );
}

function Workspaces() {
  const api = useApi();
  const p = useApp((st) => st.prefs);
  return (
    <>
      <Group>
        <Row label="Run setup in new worktrees" detail="Runs the project’s setup command, like npm install.">
          <Switch label="Auto setup" on={p.autoSetup} onChange={(v) => void api.session.setPrefs({ autoSetup: v })} />
        </Row>
        <WhenDoneRow />
        <BranchPrefixRow />
        <WorktreeNameRow />
        <Row label="Name chats automatically" detail="From your first message, and again if the subject changes. Names you type stay.">
          <Switch label="Name chats automatically" on={p.nameChats} onChange={(v) => void api.session.setPrefs({ nameChats: v })} />
        </Row>
        {p.nameChats ? <ChatNameModelRow /> : null}
        <PrTitleRow />
        <FetchEveryRow />
        <ShipButtonRow />
        <DoneButtonRow />
        <Row label="Update main on its own" detail="Pulls new commits into main when nothing of yours is in the way.">
          <Switch label="Update main on its own" on={p.autoUpdateMain} onChange={(v) => void api.session.setPrefs({ autoUpdateMain: v })} />
        </Row>
        <Row label="Keep open pull requests current" detail="Your agent pushes its commits to the open pull request.">
          <Switch label="Keep open pull requests current" on={p.pushToPr} onChange={(v) => void api.session.setPrefs({ pushToPr: v })} />
        </Row>
        <Row label="Open a pull request when work is ready" detail="Opens a draft when the task moves to In Review.">
          <Switch label="Open a pull request when work is ready" on={p.prOnReview} onChange={(v) => void api.session.setPrefs({ prOnReview: v })} />
        </Row>
        <Row label="Friends may start work here" detail="You approve each request.">
          <Switch label="Friend worktrees" on={p.friendWorktrees === 'ask'} onChange={(v) => void api.session.setFriendWorktrees(v ? 'ask' : 'off')} />
        </Row>
      </Group>
      <HiddenProjectsGroup />
      <Group title="Toolbar buttons">
        {HIDEABLE_BUTTONS.map(([id, label]) => (
          <Row key={id} label={label}>
            <Switch label={label} on={!p.hiddenButtons.includes(id)} onChange={(v) => void api.session.setPrefs({ hiddenButtons: v ? p.hiddenButtons.filter((b) => b !== id) : [...p.hiddenButtons, id] })} />
          </Row>
        ))}
      </Group>
    </>
  );
}

function People() {
  const api = useApi();
  const { client, ui } = useBeluga();
  const state = useApp((st) => st);
  const others = state.peers.filter((p) => p.peerId !== state.selfId);
  const remembered = Object.entries(state.remembered).filter(([id]) => !others.some((p) => p.peerId === id));
  return (
    <>
      <NetworkSettings />
      <AccessSettings />
      <ChromeAccessSettings />
      <Group title="Edits outside shared folders">
        <Row label="When a request wants to edit outside your shared folders" detail="A friend’s request, or an agent outside Beluga. Always on the card covers that one folder, for that person, until Beluga quits. Secrets stay blocked either way.">
          <Select
            label="Edits outside shared folders"
            value={state.prefs.outsideEdits}
            onChange={(v) => void api.session.setPrefs({ outsideEdits: v })}
            options={[
              { value: 'ask', label: 'Ask me', description: 'Allow once, Always for that folder, or Deny' },
              { value: 'never', label: 'Never', description: 'Refused: share the folder to allow edits there' },
            ]}
          />
        </Row>
      </Group>
      {/* Trust is shown here and set on each friend's card (BLG-202). */}
      <Group title="In the room">
        {others.length ? (
          others.map((p) => {
            const friend = state.network.friends.some((f) => f.peerId === p.peerId);
            return (
              <Row key={p.peerId} label={p.name} detail={`${TRUST_INFO[trustOf(state, p.peerId)].label}. ${friend ? 'Change it on their card.' : 'Add them as a friend to set it.'}`}>
                <Avatar name={p.name} id={p.peerId} size={20} />
                {friend ? (
                  <Button
                    variant="quiet"
                    onClick={() => {
                      ui.patch({ settings: undefined });
                      openFriendCard(client, p.peerId);
                    }}
                  >
                    Their Card…
                  </Button>
                ) : p.guest || state.guests[p.peerId] ? null : (
                  <Button variant="quiet" onClick={() => void befriend(client, p.peerId, p.name)}>
                    Add as Friend
                  </Button>
                )}
              </Row>
            );
          })
        ) : (
          <div className={s.note}>Nobody else is here yet.</div>
        )}
      </Group>
      {remembered.length ? (
        <Group title="Remembered from before">
          {remembered.map(([id, r]) => (
            <Row key={id} label={r.name} detail={TRUST_INFO[r.trust].label}>
              <Button variant="quiet" onClick={() => void api.people.forget(id)}>
                Forget
              </Button>
            </Row>
          ))}
        </Group>
      ) : null}
      <Group title="Remote access">
        <Row label="How friends reach you" detail="Takes effect for the next invite.">
          <Select label="Tunnel" value={state.prefs.tunnel} onChange={(v) => void api.session.setPrefs({ tunnel: v })} options={TUNNEL_ORDER.map((t) => ({ value: t, label: TUNNEL_LABELS[t] }))} />
        </Row>
        {state.isHost ? (
          <Row label="Take new people" detail={state.roomOpen ? 'Anyone with the link can come in (or knock).' : 'Closed: nobody new can join, even with the link.'}>
            <Switch label="Room open" on={state.roomOpen} onChange={(v) => void api.session.setRoomOpen(v)} />
          </Row>
        ) : null}
        <Row label="Invite link">
          <Button onClick={() => void api.session.copyInvite()}>Copy</Button>
          {state.isHost ? (
            <Button variant="quiet" onClick={() => void api.session.newInviteLink()}>
              New link
            </Button>
          ) : null}
        </Row>
      </Group>
    </>
  );
}

function About() {
  const { client, ui } = useBeluga();
  const home = useApp((st) => st.home);
  const logPath = `${home}/.beluga/logs/daemon.log`;
  return (
    <>
      <Group>
        <Row label="The Beluga app">{APP_VERSION}</Row>
        {webServed() ? null : <UpdateAboutRow />}
        <Row label="Beluga (the part that runs your room)">{client.daemonVersion}</Row>
        <Row label="Windows attached" detail="Beluga windows connected to the room right now.">
          {client.clients}
        </Row>
        <Row label="Log" detail="~/.beluga/logs/daemon.log">
          <Button size="small" onClick={() => void client.api.local.openFolder(logPath)}>
            Open in Console
          </Button>
          <Button size="small" variant="quiet" onClick={() => void revealInFinder(client, logPath)}>
            {revealLabel()}
          </Button>
        </Row>
        <ReportProblemRow />
      </Group>
      <Group title="Support Beluga">
        <Row label="Beluga is free, and a passion project" detail={
            <>
              Built and maintained by <MaintainerChip />. Stars are how other developers find it.
            </>
          }>
          <Button size="small" icon="star" onClick={() => void openExternal(GITHUB_URL)}>
            Star on GitHub
          </Button>
        </Row>
      </Group>
    </>
  );
}

const BODY: Record<SettingsPane, () => ReactNode> = {
  general: General,
  account: AccountSettings,
  appearance: Appearance,
  claude: AgentPane,
  starters: StartersSettings,
  traces: TracesSettings,
  notifications: NotificationSettings,
  workspaces: Workspaces,
  terminal: TerminalSettings,
  fire: FireSettings,
  menubar: MenuBarSettings,
  environment: EnvironmentSettings,
  people: People,
  phone: PhoneSettings,
  external: ExternalAgentsSettings,
  slack: SlackSettings,
  computers: MachinesSettings,
  factory: DeviceLockSettings,
  voice: VoiceSettings,
  keyboard: KeyboardSettings,
  advanced: Advanced,
  experimental: ExperimentalSettings,
  about: About,
};

function Advanced() {
  return (
    <>
      <ClaudeCodePathSettings />
      <WebAccessSettings />
    </>
  );
}

/** The app's own panes a browser has no use for (it has no menu bar icon). */
const APP_ONLY: ReadonlySet<SettingsPane> = new Set(['menubar']);

/** Beluga's settings: this window's look on the left panes, Beluga's shared settings on the rest. */
export function Settings() {
  const pane = useUi((u) => u.settings);
  return pane ? <SettingsWindow pane={pane} /> : null;
}

/**
 * The window, with the search above the panes (BLG-740): opened, the field has focus; ⌘F comes
 * back to it, Esc clears it, and a second Esc closes the window.
 */
function SettingsWindow({ pane }: { pane: SettingsPane }) {
  const { ui } = useBeluga();
  // Factory › Device Lock (BLG-1585): only in the app on a factory's own computer.
  const deviceLock = useDeviceLockOffered();
  const panes = useMemo(() => PANES.filter((p) => !(webServed() && APP_ONLY.has(p.id)) && (p.id !== 'factory' || deviceLock)), [deviceLock]);
  const scroll = useRef<HTMLDivElement>(null);
  const search = useSettingsSearch(panes, pane, (id) => ui.patch({ settings: id }), scroll);
  const Body = BODY[pane];
  // Opened from the welcome (Set Up… on Your agents): over it, not hidden behind it.
  const overWelcome = document.querySelector('[data-welcome]') ? '' : undefined;
  return (
    <Dialog.Root open onOpenChange={(v) => (v ? undefined : ui.patch({ settings: undefined }))}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} data-over-welcome={overWelcome} />
        <Dialog.Content
          className={s.window}
          data-settings-window=""
          data-over-welcome={overWelcome}
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            search.field.current?.focus();
          }}
          onEscapeKeyDown={(e) => {
            if (!search.query) return;
            e.preventDefault();
            search.clear();
          }}
        >
          <nav className={s.nav}>
            <Dialog.Title className={s.title}>Settings</Dialog.Title>
            <SettingsSearchField search={search} />
            {panes.map((p) => (
              <button
                key={p.id}
                type="button"
                className={cx(s.navItem, p.id === pane && !search.showing && s.navOn, search.showing && !search.matched.has(p.id) && s.navDim)}
                onClick={() => {
                  ui.patch({ settings: p.id });
                  search.browse();
                }}
              >
                <Icon name={p.icon} size={14} />
                {p.label}
              </button>
            ))}
          </nav>
          <div className={s.body}>
            <div className={s.bodyHead}>
              <h2 className={s.paneTitle}>{search.showing ? 'Search' : PANES.find((p) => p.id === pane)?.label}</h2>
              <Dialog.Close className={s.close} aria-label="Close">
                <Icon name="x" size={12} />
              </Dialog.Close>
            </div>
            <div ref={scroll} className={s.scroll}>
              {search.showing ? <SettingsSearchResults search={search} panes={panes} /> : <Body />}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
