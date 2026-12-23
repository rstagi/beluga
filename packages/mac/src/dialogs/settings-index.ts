import type { IconName } from '../components/Icon.js';
import { EDITABLE_PROMPTS } from '@beluga/shared/editable-prompts.js';
import { ASSISTANT_TITLE } from '../../../../src/shared/assistant.js';
import { takeTurnsLabel, thisComputer, trayName } from '../lib/os-words.js';
import type { PaneInfo, SettingEntry, SettingsPane } from '../lib/settings-search.js';
// Relative, not @beluga/ui: the root's tests and typecheck read this file too.
import { HIDEABLE_BUTTONS } from '../../../../src/ui/settings-menus.js';
import { EXPERIMENTS, EXPERIMENT_INFO } from '../../../../src/shared/experiments.js';
import { TRACE_PROVIDERS } from '../../../../src/shared/trace-destinations.js';

/** Settings' panes, in sidebar order, with other words people use for them. */
export const PANES: ReadonlyArray<PaneInfo<SettingsPane> & { icon: IconName; keywords?: string }> = [
  { id: 'general', label: 'General', icon: 'gear', keywords: 'profile' },
  { id: 'account', label: 'Account', icon: 'person', keywords: 'account file sign out sign in switch log out save backup passphrase identity' },
  { id: 'appearance', label: 'Appearance', icon: 'eye', keywords: 'look themes colors colours display' },
  { id: 'claude', label: 'Agent', icon: 'spark', keywords: 'claude codex model ai' },
  { id: 'starters', label: 'Starter Prompts', icon: 'fileText', keywords: 'prompt prompts system prompt first message instructions rules every chat worktree project always send' },
  { id: 'traces', label: 'Traces', icon: 'pulse', keywords: 'observability opentelemetry otel otlp telemetry export monitoring tracing' },
  { id: 'notifications', label: 'Notifications', icon: 'bell', keywords: 'alerts sounds' },
  { id: 'workspaces', label: 'Workspaces', icon: 'branch', keywords: 'worktrees projects git' },
  { id: 'terminal', label: 'Terminal', icon: 'terminal', keywords: 'shell console xterm' },
  { id: 'fire', label: 'Fire & Confetti', icon: 'flame', keywords: 'flames effects celebration' },
  { id: 'menubar', label: trayName(), icon: 'laptop', keywords: 'menu bar tray status icon whale' },
  { id: 'environment', label: 'Environment', icon: 'lock', keywords: 'env .env variables secrets api keys' },
  { id: 'people', label: 'People & access', icon: 'people', keywords: 'friends trust network permissions' },
  { id: 'phone', label: 'Phone', icon: 'phone', keywords: 'android iphone mobile companion' },
  { id: 'external', label: 'External agents', icon: 'bot', keywords: 'mcp grokbot claude code codex pairing code token oauth remote' },
  { id: 'computers', label: 'Your Computers', icon: 'server', keywords: 'machines servers mac mini aws cloud ssh remote linux pair' },
  { id: 'factory', label: 'Factory', icon: 'factory', keywords: 'device lock tailscale company domain firewall harden unlock' },
  { id: 'voice', label: 'Voice', icon: 'mic', keywords: 'dictation speech microphone talk transcribe' },
  { id: 'keyboard', label: 'Keyboard', icon: 'command', keywords: 'shortcuts keys hotkeys bindings' },
  { id: 'advanced', label: 'Advanced', icon: 'wrench', keywords: 'web access browser claude code path' },
  { id: 'experimental', label: 'Experimental', icon: 'flask', keywords: 'labs beta early preview features try' },
  { id: 'about', label: 'About', icon: 'globe', keywords: 'version logs support' },
  { id: 'slack', label: 'Slack', icon: 'slack', keywords: 'slack bot mention team workspace channel app' },
];

type Entry = SettingEntry<SettingsPane>;

/** Shown with agent threads on (see SettingsSearch). */
export const THREAD_LIMITS_GROUP = 'Thread limits';

/** The rows of one group of a pane: `[label, detail?, keywords?]`. */
const rows = (pane: SettingsPane, group: string | undefined, list: ReadonlyArray<readonly [string, string?, string?]>): Entry[] =>
  list.map(([label, detail, keywords]) => ({ pane, label, ...(group ? { group } : {}), ...(detail ? { detail } : {}), ...(keywords ? { keywords } : {}) }));

/** A group as a whole (its rows aren't `Row`s, or are made from data). */
const group = (pane: SettingsPane, label: string, detail?: string, keywords?: string): Entry => ({ pane, label, isGroup: true, ...(detail ? { detail } : {}), ...(keywords ? { keywords } : {}) });

/**
 * Every setting the search finds (BLG-740), by pane and in the pane's order. Kept by hand next to
 * the panes; tests/mac-settings-search.test.ts fails when a pane gains a row or group missing
 * here, or loses one listed here. Labels are the panes' own words, so the jump finds the row
 * (Row and Group carry data-setting anchors made from them).
 */
export const SETTINGS: readonly Entry[] = [
  // General
  ...rows('general', undefined, [
    ['Your name', 'What friends see in the room.', 'profile display name'],
    ['Your picture', 'Friends and people in your groups see it.', 'avatar photo profile image'],
    ['Language', 'The language of Beluga’s windows and menus. Beluga reloads to switch.', 'language locale chinese english translation 语言 中文 简体'],
    ['Start Beluga when I sign in', 'Beluga starts without its window, so plans go on after a restart.', 'login startup autostart boot restart launch background'],
    ["Friends' requests for your agent", "For people you haven't picked a trust level for.", 'default policy trust sharing allow private'],
  ]),
  ...rows('general', 'Other AI apps', [['Import conversations', 'Bring in chats from Claude Code, Codex, Gemini CLI, claude.ai, ChatGPT and Gemini.', 'import bring in migrate move conversations sessions history chatgpt openai codex gemini google takeout claude.ai export']]),
  group('general', 'Updates', 'Update automatically, check for updates.', 'update upgrade version new release'),
  ...rows('general', 'Updates', [
    ['Update automatically', 'Install new versions as they come.', 'auto update upgrade'],
    ['Check for updates', 'At launch and every few hours.', 'update version check now'],
  ]),
  group('general', 'Usage statistics', 'Off, Essential or On.', 'telemetry analytics privacy statistics share data improve'),
  ...rows('general', 'Usage statistics', [
    ['Share usage statistics', 'Off sends nothing; Essential only the essentials; On how you use Beluga.', 'telemetry analytics privacy notice gdpr share data level'],
    ['Install ID', 'The random ID your statistics go under: copy it for a privacy request, or reset it.', 'telemetry install id identifier reset copy privacy gdpr request delete data'],
  ]),
  ...rows('general', 'Writing', [
    ['Send with', 'Return or Command-Return sends a message.', 'enter return send message newline new line keyboard'],
    ['Send during a turn', 'Queue waits for the turn to finish. Steer sends to the current turn.', 'queue steer enter return send message running busy interrupt default'],
    ['Open files from the chat in', undefined, 'file viewer path click open default app editor external'],
    ['Show times next to messages', undefined, 'timestamps time clock'],
    ["The agent's steps once it answers", 'Fold them away, or keep them showing.', 'fold steps tools collapse expand show steps'],
  ]),
  ...rows('general', 'Earnings', [['Show earnings in', 'Every total from Stripe and RevenueCat, in the sidebar and the Usage view.', 'currency money stripe revenuecat usd eur dollars']]),

  // Account (BLG-1346)
  group('account', 'Your account', 'Save My Account…, Sign Out… and Forget This Account….', 'account file save backup sign out log out passphrase identity key'),
  group('account', 'Accounts on this computer', 'The other accounts kept here, each with Switch.', 'switch accounts sign in another account'),
  ...rows('account', 'Accounts on this computer', [['No other accounts', 'Sign out, then sign in with another account file.', 'switch']]),
  // Appearance
  ...rows('appearance', undefined, [
    ['Appearance', 'Match the system, light or dark.', 'dark mode light mode night theme system'],
    ['Accent', 'Selection, focus and buttons.', 'color colour highlight tint'],
    ['Style', 'Beluga’s own look, or macOS 26’s round buttons and glass panes.', 'look shape corners rounded round capsule pill buttons liquid glass macos native panes'],
  ]),
  group('appearance', 'Light theme', 'The window’s colours by day.', 'theme day colors colours palette latte'),
  group('appearance', 'Dark theme', 'The window’s colours at night.', 'theme night colors colours palette oled black'),
  ...rows('appearance', 'Low Power', [
    ['Low Power mode', 'Beluga does less and shows less to save the battery.', 'battery energy save power performance slow'],
    ['Stay awake while agents work', 'The display still turns off.', 'sleep awake caffeinate lid power idle'],
  ]),
  ...rows('appearance', 'Chats side by side', [
    ['Project colour on headers', 'Each chat’s header takes a faint tint of its project’s colour.', 'split side by side panes header tint color colour project'],
    ['Chats without the focus', 'As they are, a little greyed, or greyed.', 'split side by side panes dim grey gray greyed focus'],
    ['Headers', 'Compact or roomy.', 'split side by side panes header compact roomy height'],
  ]),
  ...rows('appearance', 'Layout', [
    ['Text size', 'Bigger and smaller text, everywhere.', 'font size zoom bigger smaller scale'],
    ['Density', 'Comfortable or compact.', 'compact comfortable spacing'],
    ['Conversation width', 'Narrow, wide or the full window.', 'chat width narrow wide full'],
    ['Unread in the sidebar', 'Conversations that finished or need you, at the top.', 'unread finished section'],
    ['Sidebar categories', 'Sort chats into Inbox, Working, Later and Settled, in place of Unread and Chats.', 'inbox working later remind snoozed snooze settled settle triage chats'],
    ['New chats in the Inbox', 'At the top, or at the bottom so the one that waited longest is first. Shows when Sidebar categories is on.', 'inbox order sort oldest newest first fifo queue top bottom waiting'],
    ['Chat rows', 'One line each, or two lines with what happened last. Shows when Sidebar categories is on.', 'one line two lines compact expanded rows second line preview dense sidebar inbox'],
    ['Settle when a pull request merges', 'The chat moves to Settled when its pull request merges. Shows when Sidebar categories is on.', 'auto settle merge merged pr automatic'],
    ['Settle idle chats', 'A chat with no activity moves to Settled. Shows when Sidebar categories is on.', 'auto settle idle inactive days automatic'],
    ['Archive settled chats', 'A chat in Settled for this many days is archived. 0 means never. Shows when Sidebar categories is on.', 'auto archive settled old days automatic clean up'],
    ['Sidebar width', undefined, 'sidebar size'],
    ['Reduce motion', undefined, 'animation motion accessibility'],
    ['Reduce transparency', 'A solid sidebar, with no blur behind the window.', 'blur vibrancy translucent solid accessibility'],
  ]),

  // Agent
  ...rows('claude', undefined, [
    ['Your agent', 'Runs every new conversation and answers when friends write @you.', 'model runtime claude codex default opus sonnet'],
    ['Thinking effort', 'How hard your agent thinks.', 'reasoning think effort max high low'],
    ['Start new work in', 'How every new chat and worktree starts: Act, Plan First or Advanced Planning.', 'mode act plan first planning advanced tasks default new chat worktree'],
    ['Writing style', 'How your agents write their answers, summaries and reports in English: Plain English, Strict or Off.', 'writing style voice tone plain english simplified technical english ste asd-ste100 concise readable prose'],
    ['Ask before running commands', 'Your own agent. Secrets stay blocked either way.', 'approval permission self approval bash'],
  ]),
  ...rows('claude', 'Autopilot', [['Wait for your answer', 'How long Autopilot waits for your answer to a question or plan before your agent carries on without it.', 'autopilot question plan timeout unanswered skip wait minutes step by step check-ins']]),
  group('claude', 'Your agents', 'Each agent Beluga can run, and how to set it up.', 'sign in install login claude code codex'),
  ...rows('claude', 'Your agents', [['Signed in or installed one just now?', 'Check Again looks for your agents now.', 'check again refresh']]),
  // agent-wording: claude (the providers that can hold several accounts, by name)
  group('claude', 'Subscriptions', 'Several Claude or Codex accounts, and which one is the default.', 'subscription account accounts sign in login work personal multiple second switch default claude codex'),
  group('claude', 'Launch flags', 'Your own flags for claude and codex.', 'args arguments cli flags dangerously skip permissions'),
  ...rows('claude', 'Launch flags', [
    ['Claude Code', 'Your own flags for claude.', 'flags arguments cli'],
    ['Codex', 'Your own flags for codex.', 'flags arguments cli'],
  ]),
  group('claude', 'MCP servers', 'The servers your agent uses.', 'mcp tools servers connectors'),
  group('claude', 'MCP servers through Beluga', 'One sign-in for all your agents.', 'mcp server gateway connection account sign in oauth tools own connections'),
  ...rows('claude', 'Local models', [['Run on your own models', 'Ollama or another server on your computer.', 'ollama lm studio local llm offline']]),
  group('claude', 'ACP agents', 'Antigravity, Cursor, Gemini CLI and other Agent Client Protocol agents, added by you.', 'acp agent client protocol antigravity cursor gemini qwen kimi goose grok kiro registry'),
  ...rows('claude', 'ACP agents', [
    ['Agents that speak ACP', 'One you add is in the agent box you type in.', 'acp antigravity cursor gemini add'],
    ['Add an agent', 'Beluga’s own list: Antigravity, Cursor, Gemini CLI, Qwen Code…', 'add antigravity cursor gemini qwen kimi goose install'],
    ['ACP Registry', 'Search and install an agent from agentclientprotocol.com.', 'registry install download search browse'],
    ['A command of yours', 'Any program that speaks ACP, by its command.', 'command custom local own add'],
  ]),
  ...rows('claude', 'In the chat', [['Sub-agents', 'Every step, one line each, or just a count.', 'subagents task tool agents']]),
  ...rows('claude', 'Context', [
    ['Context meter', 'How full each conversation is, beside the send button.', 'context window tokens usage'],
    ['Auto-compact when the context is nearly full', 'Your agent summarizes and carries on.', 'compact compaction summarize context'],
    ['Compact at', 'How full a conversation gets before it compacts.', 'compact threshold percent context'],
  ]),
  ...rows('claude', 'Usage limits', [
    ['Continue when your usage limit resets', 'Beluga tells your agent to continue once your limit resets.', 'usage limit rate limit reset resume continue automatically auto quota session'],
    ['Continue on Opus when Fable hits its limit', 'Only for Fable’s own limit, until it resets.', 'usage limit fable opus model switch fallback weekly'],
    ['Skipped this session', 'Nothing continues on its own until the limit resets.', 'usage limit skip session resume continue'],
    ['Chats it’s off in', 'Chats that wait for you to press Continue.', 'usage limit chats off resume continue'],
  ]),
  ...rows('claude', 'Working at once', [['Conversations your agent works in at once', 'Past it, a message waits its turn.', 'parallel concurrency limit queue simultaneous runs']]),
  ...rows('claude', 'Tests and builds', [
    [takeTurnsLabel(), 'Tests, builds and type checks wait for a free turn: Auto, Gentle, Fast, Custom or Off.', 'heavy tests builds typecheck memory cpu workers swap slow parallel vitest'],
    ['At once', 'Custom: test or build runs at the same time.', 'heavy runs parallel limit'],
    ['Workers each', 'Custom: workers each run uses.', 'heavy workers threads cores'],
    ['Now', 'What is running and waiting right now.', 'heavy tests builds running waiting queue status'],
  ]),
  ...rows('claude', 'Open chats', [['Chats kept at once', `How many chats ${ASSISTANT_TITLE} and Sentinel keep as tabs.`, 'chat limit tabs sentinel']]),
  ...rows('claude', THREAD_LIMITS_GROUP, [
    ['Levels of threads', 'How deep a chat’s threads go.', 'thread depth child sub-agent limit'],
    ['Working at once in one chat’s tree', 'Threads working under one chat.', 'thread running tree limit'],
    ['Kept in one chat’s tree', 'Threads under one chat that are not archived.', 'thread archived tree limit'],
    ['Working at once on this computer', 'Threads working in all your chats.', 'thread running mac computer limit'],
  ]),
  ...rows('claude', 'Scratch folder', [
    ['Give your agent a scratch folder', 'Screenshots, logs and notes go to .beluga/scratch/.', 'scratch screenshots logs notes'],
    ['Show the Scratch tab', 'Watch that folder live in the right panel.', 'scratch tab panel'],
  ]),
  ...rows('claude', 'Chat plans', [['A chat can run its own plan', 'The chat writes and runs a plan in its Plan tab.', 'plan chat close earlier plans tab']]),
  ...rows('claude', 'Prompts', EDITABLE_PROMPTS.map((p): [string, string, string] => [p.name, p.detail, `prompt prompts instructions system edit reset ${p.id.replaceAll('-', ' ')}`])),

  // Starter Prompts (BLG-1510): a group per place; projects' are made from your projects.
  group('starters', 'Everywhere', 'Prompts for every new chat and worktree, in every project.', 'starter prompt all projects global system prompt'),
  group('starters', 'Chats', 'Prompts for new chats outside a project.', 'starter prompt chat'),

  // Traces: one row per tool, made from shared/trace-destinations.ts (Ratel first).
  ...TRACE_PROVIDERS.map((p): Entry => ({ pane: 'traces', label: p.name, keywords: `${p.by ?? ''} ${p.keywords ?? ''} opentelemetry otel traces observability`.trim() })),

  // Notifications
  ...rows('notifications', undefined, [
    ['Desktop notifications', 'The bell in the toolbar lists everything either way.', 'alerts banners notify'],
    ['Show on-screen popups when something needs me', 'A card in the corner of the screen, on top of other apps.', 'popup pop-up overlay corner card'],
    ['See the pop-up', 'A pretend request in the corner of the screen.', 'preview popup test'],
    ['Show the card above the message box', 'What your agent asks in a chat. Off: a small chip opens it.', 'ask card question plan approval mute hide chip attention'],
    ['Mute chats in Later', 'A chat put off with Remind Me Later stays quiet till its time, its agent’s asks too.', 'later snooze remind mute quiet defer'],
    ['Only when Beluga isn’t in front', 'Stay quiet while you’re using Beluga.', 'focus background away'],
  ]),
  ...rows('notifications', 'Sound', [
    ['Sounds', undefined, 'sound chime audio mute'],
    ['Notification sound', undefined, 'sound chime audio tone'],
    ['Volume', undefined, 'sound loud quiet audio'],
    ['Test notification', 'Send one now to see it arrive.', 'try test notification'],
  ]),
  ...rows('notifications', undefined, [['Do Not Disturb', 'Pause desktop notifications for a while.', 'dnd quiet mute silence snooze focus']]),
  group('notifications', 'Tell me when', 'Which events notify you.', 'events notify alerts'),
  ...rows('notifications', 'Tell me when', [
    ['Your agent needs you', 'A question, a plan, or an approval.', 'question approval needs you'],
    ['Your agent finished', 'In a conversation you’re not looking at.', 'done finished complete'],
    ['Your agent finished where I’m looking', 'A long run of yours ending.', 'done finished long run'],
    ['Mentions and messages', 'Someone writes @you.', 'mention dm message'],
    ['People come and go', 'Someone joins, leaves, invites you, or hands work to you.', 'join leave invite'],
    ['Background tasks', 'Background work or a new worktree’s setup finishes.', 'background setup'],
    ['Sentinels', 'A sentinel’s run ends or fails.', 'sentinel watcher'],
    ['Problems', 'Errors, merge conflicts, failed setups.', 'errors failures conflicts'],
    ['Pull requests', 'Opened, checks finished, reviewed.', 'pr github checks review'],
    ['Plans: milestones only', 'A plan tells you when a milestone passes, fails or waits for you.', 'plan milestones'],
  ]),

  // Workspaces
  ...rows('workspaces', undefined, [
    ['Run setup in new worktrees', 'The project’s setup command runs in each new worktree.', 'npm install setup command auto setup'],
    ['Branch prefix', 'What new worktrees’ branches start with.', 'git branch name prefix naming rule worktree'],
    ['Name chats automatically', 'A small, fast model names each new chat from your first message.', 'chat title name naming automatic auto generate haiku summary rename'],
    ['Model for chat names', 'Which model writes the name of a new chat.', 'chat title name naming model haiku agent'],
    ['Pull request titles', 'A rule your agent follows when it titles a pull request.', 'pr title naming rule conventional commits format'],
    ['Fetch in the background', 'How often Beluga fetches each project’s remote on its own, or never.', 'git fetch remote origin interval minutes ssh key vault password prompt popup off'],
    ['Update main on its own', 'After a fetch finds new commits, main fast-forwards by itself.', 'auto automatic update pull fast-forward main default branch behind origin sync'],
    ['Keep open pull requests current', 'Your agent pushes its commits to an open pull request when its turn ends.', 'push pr pull request git agent commits'],
    ['Button after merging', 'What the branch button does once a worktree’s work is merged: Archive, Delete or Continue After Merge.', 'archive delete continue merged done button default primary branch'],
    ['Main button', 'What the branch button does for work with no pull request: Create PR, or merge into main.', 'main button create pr squash merge push origin default primary branch'],
    ['Open a pull request when work is ready', 'When a worktree’s task moves to In Review, your agent opens a draft pull request.', 'auto pr pull request draft create review task automatic'],
    ['Friends may start work here', 'They ask to start a worktree or hand work to you.', 'friend worktrees'],
  ]),
  group('workspaces', 'Hidden projects', 'Projects you hid from the sidebar.', 'hide show unhide project sidebar'),
  group('workspaces', 'Toolbar buttons', 'Which buttons show in the toolbar.', 'toolbar buttons hide show'),
  ...rows(
    'workspaces',
    'Toolbar buttons',
    HIDEABLE_BUTTONS.map(([, label]) => [label, 'A toolbar button.', 'toolbar button hide show'] as const),
  ),

  // Terminal
  ...rows('terminal', 'Shell', [
    ['Shell', 'The shell new terminals run.', 'zsh bash fish shell'],
    ['Path', 'The shell’s own path.', 'shell path binary'],
    ['Login shell', undefined, 'login profile zprofile'],
    ['Extra arguments', undefined, 'shell args arguments flags'],
  ]),
  ...rows('terminal', undefined, [
    ['Font', 'The terminal’s font.', 'terminal font family monospace typeface'],
    ['Size', 'The terminal’s font size.', 'terminal text zoom'],
    ['Line height', undefined, 'terminal spacing line height'],
    ['Cursor', 'Block, bar or underline.', 'terminal cursor caret block bar underline'],
    ['Blinking cursor', undefined, 'terminal cursor blink'],
    ['Scrollback', 'Lines a terminal keeps.', 'terminal history lines buffer'],
    ['Option key as Meta', undefined, 'alt option meta key'],
  ]),
  group('terminal', 'In this window', 'The terminal at the bottom of the window.', 'dock toggle terminal shortcut'),
  ...rows('terminal', 'In this window', [['Start a shell automatically', 'A shell starts when a chat or project opens, or waits for you.', 'auto start shell terminal open chat project placeholder launch']]),
  group('terminal', 'Colours', 'The terminal’s colour theme.', 'terminal theme colors colours palette'),
  ...rows('terminal', 'Bring your terminal’s look', [
    ['Import from', 'Your terminal app’s font and colours.', 'import iterm ghostty terminal app theme'],
    ['Colours', 'The colours brought in.', 'import colors theme'],
  ]),
  ...rows('terminal', 'Advanced', [
    ['Use Claude Code’s own terminal', 'Conversations as Claude Code’s own screen.', 'terminal view tui claude code'],
    ['Open conversations as', 'A chat or a terminal.', 'chat terminal view default'],
  ]),
  ...rows('terminal', 'Keys in the terminal view', [['The terminal’s keys come first', 'Keys go to the terminal before Beluga.', 'keys shortcuts terminal keyboard']]),

  // Fire & Confetti
  group('fire', 'What’s on', 'Fire around the message box, or none.', 'fire on off enable flames'),
  ...rows('fire', 'What’s on', [['Where', 'Only on Max effort, or always.', 'max effort model']]),
  group('fire', 'Start from', 'Presets for the fire.', 'preset fire style'),
  ...rows('fire', 'When and how', [
    ['When it burns', undefined, 'fire burn when typing working'],
    ['Color the box', 'A rim in the fire’s colours.', 'border rim colour box'],
    ['Style', undefined, 'fire style look'],
  ]),
  group('fire', 'While typing', 'How fast it flares and calms.', 'typing timing speed'),
  group('fire', 'The flames', 'Height, size and speed of the flames.', 'flames height size speed'),
  ...rows('fire', 'Extras', [
    ['Flare when you type fast', 'It burns orange for a moment.', 'temper flare fast typing'],
    ['As you type', 'What flies from the caret.', 'confetti sparks particles caret'],
    ['Deleting pops into pixels', 'What you delete bursts into little pixels.', 'delete pixels burst backspace'],
  ]),
  group('fire', 'Colors', 'The fire’s colours.', 'colours palette fire colors'),

  // Menu bar
  group('menubar', 'Start from', 'Presets for the icon.', 'preset icon'),
  ...rows('menubar', 'The number', [
    ['Counts', 'What the number beside the whale counts.', 'badge count number'],
    ['Reads as', 'It hides at zero.', 'badge number format'],
  ]),
  ...rows('menubar', 'The spout', [
    ['When the whale spouts', undefined, 'whale spout animation'],
    ['Try it', undefined, 'test preview spout'],
  ]),

  // Environment
  group('environment', 'Projects', 'Each project’s own variables, beside its .env: open one from its row.', 'env variables scope project api keys .env.example worktree'),
  ...rows('environment', 'Your agent', [
    ['Read .env files without asking', 'Your agent reads a project’s .env without a request.', 'dotenv secrets read env files'],
    ['Run commands that name credential files without asking', 'Commands that mention SSH keys, npm or cloud logins run without a card.', 'credentials keys ssh npmrc aws secrets commands blocked'],
  ]),
  ...rows('environment', 'Database', [['Postgres for your agent’s views', 'The database your agent’s views read.', 'postgres database sql supabase database url']]),

  // People & access
  ...rows('people', 'Friends', [
    ['Talk with friends directly', 'The Beluga network.', 'network p2p peer friends online'],
    ['Add a friend', undefined, 'friend invite code link qr'],
    ['Who can ask your agent in chats', undefined, 'chats ask agent permission'],
    ['Who sees your usage', undefined, 'usage limits privacy share'],
    ['Say when you’ve seen a message', 'Friends see Seen under their message.', 'seen read receipts delivered privacy'],
    ['Friends of friends can find you', 'They can find you by name through a friend you share.', 'find search friends of friends discover privacy'],
    ['Help friends find your friends', 'Your computer answers their searches, never with your whole list.', 'find search friends of friends discover privacy'],
  ]),
  group('people', 'What your friends’ agents can do here', 'What each trust level allows.', 'trust capabilities permissions access folders ask me for'),
  group('people', 'Rules for people’s requests', 'Answers you gave once and for all.', 'rules allow always decline'),
  group('people', 'Your Chrome', 'Projects your agent uses Chrome in without asking, and your answers.', 'chrome browser claude in chrome always allow decline answers privacy'),
  ...rows('people', 'Edits outside shared folders', [['When a request wants to edit outside your shared folders', 'Ask me, or never.', 'edit write outside shared folders permission allow always ask refuse blocked']]),
  group('people', 'In the room', 'Who’s here and how much you trust them.', 'peers trust room people'),
  group('people', 'Remembered from before', 'People you set a trust level for.', 'forget trust remembered'),
  ...rows('people', 'Remote access', [
    ['How friends reach you', 'The tunnel for the next invite.', 'tunnel tailscale cloudflare ngrok relay remote'],
    ['Take new people', 'Anyone with the link can come in.', 'room open closed join knock'],
    ['Invite link', undefined, 'invite copy link new link'],
  ]),

  // External agents
  ...rows('external', undefined, [
    ['Let other agents connect', 'Turn on the MCP server for agents outside Beluga.', 'mcp server listener on off'],
    ['Pause all agents', 'Refuses every agent and keeps their grants.', 'pause refuse'],
    ['MCP URL', 'The address to give an MCP client.', 'url copy address'],
  ]),
  group('external', 'Connect an agent', 'Make a pairing code: what it may do, and where.', 'pair pairing code connect'),
  ...rows('external', 'Connect an agent', [
    ['For a remote agent', 'A hosted agent, or one on another computer.', 'remote hosted tailscale public'],
    ['What it may do', 'Its level: ask each time, trusted or full trust.', 'level trust'],
    ['Full trust for this code', 'An explicit choice for a remote agent.', 'remote full warning'],
    ['All projects and chats', 'Or choose what it reaches.', 'projects reach scope'],
    ['Your chats with no project', 'Chats outside any project.', 'chats standalone'],
    ['Direct messages', 'It reads and sends yours.', 'dm messages friends'],
    ['Groups', 'It reads and sends in your groups.', 'groups'],
    ['Pairing code', 'Works once, for 10 minutes.', 'code'],
  ]),
  group('external', 'Connected agents', 'Each agent with a grant: stop or revoke it.', 'revoke stop agents grants'),
  ...rows('external', 'Connected agents', [['Stop all agents', 'Ends their runs now. Their grants stay.', 'stop all']]),
  group('external', 'Activity', 'What agents did, and who decided.', 'audit log activity'),
  ...rows('external', 'Activity', [['Show', 'All, allowed, asked or refused.', 'filter']]),

  // Slack
  ...rows('slack', 'Set up Slack', [
    ['Create the Slack app', 'Slack opens with Beluga’s app filled in. One app per team.', 'slack app manifest create bot new'],
    ['Paste its two tokens', 'The Bot User OAuth Token and the App-Level Token.', 'slack token xoxb xapp bot app level oauth connect'],
  ]),
  ...rows('slack', 'Join from Slack', [['Have a Connect link from Slack?', 'Mention @Beluga in Slack: it sends you one.', 'slack connect link join teammate mention']]),
  ...rows('slack', 'Connected', [
    ['Slack workspace', 'Listening, standing by, or what went wrong.', 'slack team status listening standby disconnect'],
    ['Mentions', 'On, or paused on all your computers for a while.', 'slack pause stop off disable temporarily resume mentions access'],
    ['You in Slack', 'Linked from your first mention or direct message.', 'slack user me link dm'],
  ]),
  ...rows('slack', 'Where mentions go', [
    ['Default project', 'For a mention that names no project.', 'slack channel project mention default'],
    // Only while you're in a factory (BLG-1540): your computers, the factory, or ask each time.
    ['Run mentions on', 'Where your mentions run: your computers or a factory you’re in.', 'slack mention run on factory server computer where'],
  ]),
  group('slack', 'Update the Slack app', 'The team’s app needs a newer manifest for reactions, images and files.', 'slack update manifest permissions scopes reinstall files reactions'),
  group('slack', 'Recent mentions', 'The last mentions this Beluga took.', 'slack mentions history recent'),
  group('slack', 'Connect to Slack?', 'Confirm a Connect link a teammate’s Beluga sent you.', 'slack connect confirm link teammate'),

  // Phone
  group('computers', 'Where new work runs', 'This computer, one of yours, or the least busy.', 'run new work machine best available'),
  ...rows('computers', 'Where new work runs', [
    ['Run New Work On', 'Worktrees, runs, plans and sentinels you start.', 'here best available machine computer'],
    ['Let My Other Devices Run Work Here', 'Your other Macs and PCs can start work on this one.', 'peers other macs pcs devices drive remote allow work here'],
  ]),
  group('computers', 'Copied from another computer', 'A copy of Beluga stays offline as you until you choose.', 'copy copied migration assistant time machine restore backup this mac is me offline'),
  group('computers', 'When you quit Beluga', 'Keep running for your other devices and your phone, or stop fully.', 'keep running quit close background login service launchd reachable stay up'),
  // Factory › Device Lock (BLG-1585): only in the app on a factory's own computer.
  ...rows('factory', 'Device Lock', [
    ['Device Lock', 'Lock this factory to your company’s Tailscale, at this device.', 'device lock tailscale company domain'],
    ['Company domain', 'Members whose Tailscale login is at this domain get in.', 'domain company login'],
    ['Tailscale here', 'Whether this device is on the tailnet, and as whom.', 'tailscale tailnet connected'],
    ['Problem', 'Something the lock file on this device needs.', 'problem lock file'],
    ['Not this screen', 'The app changes the lock only on the device’s own screen; a terminal there works with sudo.', 'remote desktop ssh screen'],
    ['On this system', 'The command to run where the app has no administrator prompt.', 'sudo command terminal'],
  ]),
  ...rows('computers', 'When you quit Beluga', [['Keep Running', 'On for a computer of yours; off stops Beluga fully when you quit.', 'quit background login service stop fully']]),
  group('computers', 'Env files sent without asking', 'Projects whose .env files go to your computers.', 'env dotenv secrets ask again always'),
  group('computers', 'What factories take without asking', 'Files and commands a factory’s agent may use here.', 'factory factories always files commands ask again allow'),
  ...rows('computers', 'Your settings', [['Your settings on every computer', 'They follow you by themselves; a conflict is said here.', 'sync settings conflicts same everywhere secrets keep in sync']]),
  group('computers', 'Your computers', 'Add one over SSH or with a code; rename, icon, Update It, Forget, Be Me While My Devices Sleep.', 'add ssh link code fingerprint rename icon forget update health friends network be me while my devices sleep server mac mini identity friends'),
  ...rows('computers', 'Your computers', [['Keep the Same .env Files and Variables', 'Your Macs and PCs with the app keep .env files and your variables in step, with no ask.', 'env dotenv variables secrets sync same devices']]),
  group('phone', 'On the cable', 'A phone plugged into this computer.', 'usb cable adb plugged'),
  group('phone', 'Your phones', 'Paired phones, and Remove.', 'devices paired remove'),
  ...rows('phone', undefined, [
    ['Over Wi‑Fi', 'How your phone reaches this computer.', 'wifi wi-fi network lan'],
    ['From other networks', 'Away from home.', 'relay remote away cellular'],
  ]),
  group('phone', 'Let your agent use your phone', 'Look at the screen, tap, type, install a build.', 'adb control android automation'),
  ...rows('phone', 'Let your agent use your phone', [
    ['How it works', undefined, 'phone agent control'],
    ['Let your agent use this phone', undefined, 'phone agent control allow'],
    ['Wireless debugging', 'Pair the phone for adb over Wi‑Fi.', 'adb wireless debugging developer'],
    ['Beluga Link', 'The phone’s small add-on app.', 'accessibility link app'],
  ]),
  group('phone', 'Pair a phone', 'Show the code to pair a new phone.', 'pair qr code android iphone companion app'),
  ...rows('phone', 'Pair a phone', [['The Beluga app', 'Your phone gets its own key.', 'app download install']]),

  // Voice
  ...rows('voice', 'Writing it down', [
    ['Microphone', 'The microphone you speak into.', 'microphone mic input device airpods headset usb'],
    ['Model', 'The model that writes down what you say.', 'claude anthropic whisper parakeet speech model transcribe'],
    ['Language', 'The language you speak.', 'language english turkish auto'],
  ]),
  ...rows('voice', 'Talk shortcut', [
    ['Shortcut', 'The key you hold to talk.', 'talk push to talk hotkey key'],
    ['From any app', 'The shortcut works wherever you are, and writes where you’re typing.', 'global system wide anywhere pill widget overlay paste clipboard'],
    ['Words in the pill', 'Your last words glide by as you speak.', 'subtitle captions teleprompter live words'],
    ['Send right away', 'Written down, it’s sent.', 'auto send message'],
  ]),

  // Advanced
  ...rows('advanced', 'Claude Code', [['Use Claude Code from PATH', 'Run the claude you installed instead of Beluga’s copy.', 'claude code path installed own binary download disk']]),
  ...rows('advanced', 'Web access', [
    ['Open Beluga in a browser', 'Use Beluga from a browser.', 'web browser remote access'],
    ['Reached from', 'This computer, your network, or anywhere.', 'local network tunnel internet'],
    ['Address', 'Where the browser opens Beluga.', 'url address link'],
    ['Let a browser in', 'A link that works once, for 10 minutes.', 'link browser login'],
  ]),
  ...rows('claude', 'Agent threads', [
    ['When a chat needs to change files', 'The chat gets a worktree of the project right away, or asks you first.', 'move worktree chat change files ask project'],
    ['Let your agents start threads', 'Child chats, each with its own agent, for parallel work.', 'threads child sub-agent family orchestrate parallel'],
  ]),

  // Experimental: one group per experiment, its switch the row (made from shared/experiments.ts).
  ...EXPERIMENTS.flatMap((id) => rows('experimental', EXPERIMENT_INFO[id].title, [[EXPERIMENT_INFO[id].title, EXPERIMENT_INFO[id].summary, `${id} experimental early ${EXPERIMENT_INFO[id].keywords}`]])),

  // About
  ...rows('about', undefined, [
    ['The Beluga app', 'Its version.', 'version build'],
    ['Updates', 'Check Now, and when Beluga last looked.', 'update upgrade version check now'],
    ['Beluga (the part that runs your room)', 'The daemon’s version.', 'daemon version'],
    ['Windows attached', 'Beluga windows connected to the room right now.', 'clients windows'],
    ['Log', '~/.beluga/logs/daemon.log', 'logs console daemon log debug'],
    ['Report a Problem', undefined, 'bug report issue feedback'],
  ]),
  ...rows('about', 'Support Beluga', [['Beluga is free, and a passion project', 'Star it on GitHub.', 'star github support sponsor']]),
];
