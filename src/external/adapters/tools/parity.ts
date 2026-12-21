import type { MethodRow, Scope } from './method-tool.js';
import { THIS_COMPUTER } from '../../../shared/assistant.js';

/**
 * What the UI could do and no tool reached (B2-94, decision mcp-parity): Plastic and project set-up,
 * worktree steps, your other computers, and what was refused only as the owner's. Class is in TOOL_ACCESS;
 * a gated row asks once at every level.
 */

const chat: Scope = { on: 'chat', arg: 'chat' };
const channel: Scope = { on: 'channel', arg: 'channel' };
const project: Scope = { on: 'project', arg: 'project' };
const board: Scope = { on: 'board', arg: 'board' };
const none: Scope = { on: 'none' };
const shipped: Scope = { on: 'nothing_private' };
/** About the whole computer, past any one project: only a grant that reaches everything. */
const everything: Scope = { on: 'custom', resolve: (_args, grant) => ({ target: '', inScope: grant.projects === 'all' }) };

export const PARITY_ROWS: readonly MethodRow[] = [
  // ---- adding and setting up a project (Plastic, Dev Drive, cloning, naming)
  { name: 'plastic_workspace_info', method: 'projects.plasticToAdd', params: ['path'], scope: none, description: 'Whether a folder is a Plastic workspace with no git yet: true means project_add makes it a Plastic project, whose tasks use Plastic.' },
  { name: 'plastic_branches_at', method: 'projects.plasticBranches', params: ['path'], scope: none, description: 'A Plastic workspace\'s branch now and its server\'s branches, newest first, by the workspace folder: the choices for project_set_worked_on.' },
  { name: 'project_set_worked_on', method: 'projects.setWorkedOn', params: ['project', 'branch'], scope: project, description: 'A Plastic project\'s worked-on branch: new tasks start from it and merge into it. branch null: the main folder\'s branch.' },
  { name: 'project_keep', method: 'projects.keep', params: ['project'], scope: project, writes: true, description: 'Keep a scratch project an agent made for work that fit no project: from then on it is a project like any other.' },
  { name: 'project_set_tasks_use', method: 'projects.setTasksUse', params: ['project', 'use'], scope: project, description: 'What a Plastic project\'s tasks use: plastic (Plastic workspaces, no git) or git (git worktrees, with git kept in Beluga\'s folder).' },
  { name: 'project_set_pending_changes', method: 'projects.setPendingChanges', params: ['project', 'on'], scope: project, wants: 'set {project}\'s new Plastic tasks to keep their work as pending changes in the main folder: {on}', description: 'A Plastic project\'s default for new tasks: on keeps their work as pending changes in the main folder, off gives each its own branch. start_task (then) picks it for one task. A person is asked each time.' },
  { name: 'project_dev_drive_plan', windowsOnly: true, method: 'projects.devDrivePlan', params: ['project'], scope: project, description: `What Beluga would do to put a project on a Dev Drive on ${THIS_COMPUTER} (Windows): it's on one already, use the one there is, make one (where, which letter, how big), or why it can't.` },
  { name: 'project_dev_drive_chat', windowsOnly: true, method: 'projects.devDriveChat', params: ['project'], scope: project, wants: 'start a chat on your computer that makes a Dev Drive and moves {project} onto it', description: 'Start the chat that makes a Dev Drive and moves the project onto it, with the owner. Returns its chat id. A person is asked each time.' },
  { name: 'project_make_dev_drive', windowsOnly: true, method: 'projects.makeDevDrive', params: ['project'], scope: project, wants: 'make a Dev Drive for {project} (Windows asks an administrator once)', description: 'Make the Dev Drive that project_dev_drive_plan names. Windows asks an administrator once. A person is asked each time.' },
  { name: 'project_move_to_dev_drive', windowsOnly: true, method: 'projects.moveToDevDrive', params: ['project', 'stop'], scope: project, wants: 'move {project} onto the Dev Drive (programs to close: {stop})', description: 'Move a project onto its Dev Drive, keeping its path. Without stop, it answers inUse when agents or programs hold the folder; stop (their pids) closes them. A person is asked each time.' },
  { name: 'project_clone', method: 'projects.clone', params: ['url', 'parent'], scope: none, description: 'Clone a git address (https or ssh) into a folder (unset: the code folder) and add it as a project. existed: it was here already.' },
  { name: 'project_origin', method: 'projects.origin', params: ['project'], scope: project, description: 'A project\'s git origin (none: it has none).' },
  { name: 'project_copy_choice', method: 'projects.copyChoice', params: ['project'], scope: project, description: 'How a project\'s new worktrees are made (instant, full, cached, lean, turns), and why.' },
  { name: 'project_set_copy', method: 'projects.setCopy', params: ['project', 'mode', 'team'], scope: project, description: 'How a project\'s new worktrees are made from now on. team: write it in its beluga.json for everyone. auto clears it.' },
  { name: 'project_set_naming', method: 'projects.setNaming', params: ['project', 'rules', 'team'], scope: project, description: 'A project\'s naming rules: branch prefix, pull request title, task worktree name (null clears one). team: in its beluga.json.' },
  { name: 'github_my_repos', method: 'projects.myRepos', params: [], scope: everything, description: 'The owner\'s GitHub repositories (through gh), most recently pushed first, with here when one is a project already. Clone one with project_clone.' },
  { name: 'revenuecat_disconnect', method: 'revenuecat.disconnect', params: ['project'], scope: project, wants: 'forget {project}\'s RevenueCat key', description: 'Forget a project\'s RevenueCat key. A person is asked each time.' },
  { name: 'revenuecat_refresh', method: 'revenuecat.refresh', params: ['project'], scope: project, wants: 'count RevenueCat revenue again for {project}', description: 'Count a project\'s RevenueCat revenue again now. A person is asked each time.' },
  { name: 'revenuecat_set_apps', method: 'revenuecat.setApps', params: ['project', 'apps'], scope: project, wants: 'count {project}\'s revenue from these RevenueCat apps: {apps}', description: 'Count a project\'s revenue from exactly these RevenueCat apps (by id). A person is asked each time.' },

  // ---- a worktree's steps
  { name: 'plastic_review', method: 'git.plasticReview', params: ['chat'], scope: chat, writes: true, description: 'Request or update a Plastic code review: the task is checked in to its own child branch, with a code review on it in Plastic.' },
  { name: 'plastic_agent_review', method: 'git.agentReview', params: ['chat'], scope: chat, writes: true, description: 'Ask an agent whether a Plastic task\'s branch should ship: { verdict: ship or hold, line }, or null when it could not tell.' },
  { name: 'worktree_fork_carry', method: 'sharing.forkCarry', params: ['chat', 'picks'], scope: chat, description: 'What forks of a worktree would bring besides its commits, Scratch and conversation: git-ignored paths and their size. picks tries a choice without keeping it.' },
  { name: 'worktree_fill_in', method: 'workspaces.fillIn', params: ['chat'], scope: chat, writes: true, description: 'Give a code-only worktree the folders it left out.' },
  { name: 'worktree_take_turn', method: 'workspaces.takeTurn', params: ['chat'], scope: chat, writes: true, description: 'Turns in the main folder: this task gets the main folder now, and whoever had it parks their work. Returns whether it did.' },
  { name: 'worktree_give_turn_back', method: 'workspaces.giveTurnBack', params: ['chat'], scope: chat, writes: true, description: 'Turns in the main folder: the task that holds it gives it back (its work is parked for its next turn).' },
  { name: 'worktree_set_straight_to_main', method: 'workspaces.setLandOnBase', params: ['chat', 'on'], scope: chat, writes: true, description: 'Straight to main on or off for a worktree: on, each finished turn of its agent lands on its base in the main folder.' },
  { name: 'worktree_finish', method: 'workspaces.finish', params: ['chat'], scope: chat, writes: true, description: 'Run the project\'s own last step for a worktree (beluga.json planDone): move its tasks, or ask its agent.' },
  { name: 'worktree_leave_preview', method: 'workspaces.leavePreview', params: ['chat'], scope: chat, description: 'What deleting or archiving a worktree would close: its servers and ports, processes, Docker containers and terminals.' },
  { name: 'worktree_delete_loss', method: 'workspaces.deleteLoss', params: ['chat'], scope: chat, description: 'The work that deleting a worktree would drop: uncommitted files and commits pushed nowhere.' },
  { name: 'plastic_binary_sides', method: 'workspaces.binarySides', params: ['chat'], scope: chat, description: 'A Plastic task\'s files that are not text and changed both in the task and on the branch it merges into: each side\'s size and time.' },
  { name: 'computer_heavy_work', method: 'session.heavyWork', params: [], scope: everything, description: 'What this computer\'s tests and builds get: how many may run at once, and what runs now.' },
  { name: 'worktree_ports', method: 'workspaces.ports', params: ['chat'], scope: chat, description: 'The ports a worktree\'s processes listen on now: port, pid, name, host.' },
  { name: 'chat_schedules', method: 'sentinel.forChat', params: ['channel'], scope: channel, description: 'A chat\'s schedules: the sentinels whose chat step wakes it (channel: ws:<chat id>).' },
  { name: 'chat_plans', method: 'plans.ofHome', params: ['channel'], scope: channel, description: 'Every plan of a chat, closed and done ones too, newest first (channel: ws:<chat id>).' },
  { name: 'chat_link_resolve', method: 'chats.resolve', params: ['ref'], scope: none, wants: 'look up the chat link {ref}', description: 'What a chat link (<owner>/<channel>) points at. A person is asked each time.' },
  { name: 'chat_link_snapshot', method: 'chats.snapshot', params: ['ref'], scope: none, wants: 'copy the conversation of your chat {ref}', description: 'A copy of one of the owner\'s chats by its link, to send with a message. A person is asked each time.' },
  { name: 'files_read_range', method: 'files.readRange', params: ['location', 'range'], scope: none, wants: 'read part of a file from a share: {location}', description: 'Read one piece of a file from a share: length bytes from offset, ended on a line. A person is asked each time.' },
  { name: 'board_set_pipeline', method: 'board.setPipeline', params: ['board', 'stages'], scope: board, description: 'A board\'s own pipeline: its stages in order, each a name on a status (empty: the built-in one). Not on a synced board.' },
  { name: 'board_set_finish', method: 'board.setFinish', params: ['board', 'finish'], scope: board, description: 'What a board\'s task does when its worktree is done: merge, or review.' },
  { name: 'acp_agents', method: 'acp.agents', params: [], scope: everything, description: 'The ACP agents added to Beluga, and whether each is ready.' },
  { name: 'acp_catalog', method: 'acp.catalog', params: [], scope: shipped, description: 'The ACP agents Beluga knows how to add (a person adds one in Settings).' },
  { name: 'acp_search', method: 'acp.search', params: ['query'], scope: shipped, description: 'Search the ACP agents Beluga knows how to add.' },

  // ---- what was the owner's alone: one card each time
  { name: 'agent_stop_all_runs', method: 'session.stopAgent', params: [], scope: none, wants: 'stop your agent\'s runs, also ones this agent did not start', description: 'Stop the owner\'s agent, its runs that this agent did not start too. beluga_chat_interrupt stops one of its own. A person is asked each time.' },
  { name: 'thread_stop_any', method: 'threads.stop', params: ['thread'], scope: none, wants: 'stop the thread {thread}, which this agent did not start', description: 'Stop one child thread, also one this agent did not start. A person is asked each time.' },
  { name: 'thread_stop_all_in', method: 'threads.stopAll', params: ['chat'], scope: none, wants: 'stop every thread running under the chat {chat}', description: 'Stop all running threads of a chat; its own turn goes on. A person is asked each time.' },
  { name: 'inbox_mark_read', method: 'inbox.read', params: ['which'], scope: none, wants: 'mark as read in your inbox: {which}', description: 'Mark inbox items read (channel, or one id). A person is asked each time.' },
  { name: 'inbox_mark_unread', method: 'inbox.unread', params: ['id'], scope: none, wants: 'mark inbox item {id} unread', description: 'Mark an inbox item unread. A person is asked each time.' },
  { name: 'inbox_clear', method: 'inbox.clear', params: ['which'], scope: none, wants: 'clear your inbox: {which}', description: 'Clear the inbox, or one item. A person is asked each time.' },
  { name: 'attachment_read', method: 'attachments.read', params: ['owner', 'file'], scope: none, wants: 'read the image {file} from a message', description: 'An image linked in a message (owner peer id, file name). A person is asked each time.' },
  { name: 'friends_search', method: 'network.friends.search', params: ['query'], scope: none, wants: 'look for {query} among your friends\' friends', description: 'Friends of the owner\'s friends whose names match. A person is asked each time.' },
  { name: 'friends_ask_through', method: 'network.friends.askThrough', params: ['via', 'person', 'name'], scope: none, wants: 'ask {name}, a friend of a friend, to be your friend', description: 'Ask a friend of a friend, passed on by the friend in via. A person is asked each time.' },
  { name: 'assistant_scratch', method: 'assistant.scratch', params: ['chat'], scope: none, wants: 'read the scratch folder of your computer\'s own chats', description: `The scratch folder of one chat with ${THIS_COMPUTER}'s own assistant (chat: its id; left out, the chat open now). A person is asked each time.` },
  { name: 'assistant_new_chat', method: 'assistant.newChat', params: [], scope: none, wants: 'start a new chat with your computer\'s own assistant', description: `Start a new chat with ${THIS_COMPUTER}'s own assistant. A person is asked each time.` },
  { name: 'assistant_ask', method: 'assistant.ask', params: ['question'], scope: none, wants: 'ask your computer\'s own chats: {question}', description: `Ask a question across your chats, in a read-only Ask chat with ${THIS_COMPUTER}'s own assistant. A person is asked each time.` },
  { name: 'assistant_sources', method: 'assistant.sources', params: ['chat'], scope: none, wants: 'read the sources of your computer\'s own Ask chat {chat}', description: `The chats an Ask chat with ${THIS_COMPUTER}'s own assistant read for its answer. A person is asked each time.` },
  { name: 'assistant_open_chat', method: 'assistant.openChat', params: ['chat'], scope: none, wants: 'open your computer\'s own chat {chat}', description: `Open one of the chats with ${THIS_COMPUTER}'s own assistant. A person is asked each time.` },
  { name: 'assistant_delete_chat', method: 'assistant.deleteChat', params: ['chat'], scope: none, wants: 'delete your computer\'s own chat {chat} for good', description: `Delete one of the chats with ${THIS_COMPUTER}'s own assistant for good. A person is asked each time.` },
  { name: 'stats_get', method: 'stats.get', params: [], scope: none, wants: 'read your usage numbers in every project', description: 'The Usage tab\'s numbers, across every project. A person is asked each time.' },
  { name: 'stats_leaderboard', method: 'stats.leaderboard', params: [], scope: none, wants: 'read your usage leaderboard', description: 'The Usage tab\'s leaderboard. A person is asked each time.' },
  { name: 'handoff_note', method: 'remote.handoffNote', params: ['worktree', 'to'], scope: none, wants: 'have your agent write a handoff note in {worktree}', description: 'Have the owner\'s agent write a handoff note for whoever the worktree is shared with. A person is asked each time.' },

  // ---- your other computers
  { name: 'computers_list', method: 'machines.list', params: [], scope: everything, description: 'The owner\'s other computers and their state.' },
  { name: 'computers_devices', method: 'machines.devices', params: [], scope: everything, description: 'Every device that may drive this computer, and the computers it drives.' },
  { name: 'computers_placement', method: 'machines.placement', params: [], scope: everything, description: 'Which computer each project and worktree is on.' },
  { name: 'computers_left_behind', method: 'machines.leftBehind', params: ['ipc'], scope: everything, description: 'The computers that an update to app protocol ipc would leave unable to connect.' },
  { name: 'computers_settings_sync', method: 'machines.settingsSync', params: [], scope: everything, description: 'What settings this computer takes from the others.' },
  { name: 'computers_editor', method: 'machines.editor', params: [], scope: everything, description: 'The editor that opens a file on another computer.' },
  { name: 'computers_ports', method: 'machines.ports', params: [], scope: everything, description: 'The ports open on the owner\'s other computers.' },
  { name: 'computers_forwards', method: 'machines.forwards', params: [], scope: everything, description: 'What is forwarded from the owner\'s other computers now.' },
  { name: 'computers_ssh_hosts', method: 'machines.ssh.hosts', params: [], scope: everything, description: 'The hosts in ~/.ssh/config that could become one of the owner\'s computers.' },
  { name: 'computer_set_look', method: 'machines.look', params: ['device', 'look'], scope: none, wants: 'rename or change the icon of your computer {device}: {look}', description: 'A computer\'s name and icon. A person is asked each time.' },
  { name: 'computer_forget', method: 'machines.forget', params: ['device'], scope: none, wants: 'forget your computer {device} everywhere', description: 'Forget one of the owner\'s computers everywhere. A person is asked each time.' },
  { name: 'computer_update', method: 'machines.update', params: ['device', 'when'], scope: none, wants: 'update Beluga on your computer {device} ({when})', description: 'Update Beluga on another computer: ask, when-idle or now. A person is asked each time.' },
  { name: 'computer_share_port', method: 'machines.share', params: ['worktree', 'port'], scope: none, wants: `share ${THIS_COMPUTER}'s port {port} with the worktree {worktree} on another computer`, description: `Share ${THIS_COMPUTER}'s localhost port with a worktree on another computer. A person is asked each time.` },
  { name: 'computer_unshare_port', method: 'machines.unshare', params: ['worktree', 'port'], scope: none, wants: 'stop sharing port {port} with the worktree {worktree}', description: 'Stop sharing a localhost port with a worktree on another computer. A person is asked each time.' },
  { name: 'computer_set_stand_in', method: 'machines.standIn', params: ['device', 'allow'], scope: none, wants: 'set whether your computer {device} is on your friends network too: {allow}', description: 'Let a computer without the app on the owner\'s friends network as one more of their computers, always on (allow true), or no longer (false). A person is asked each time.' },
  { name: 'computers_settings_sync_clear', method: 'machines.settingsSync.clear', params: [], scope: none, wants: 'stop taking settings from your other computers', description: 'Stop taking settings from the owner\'s other computers. A person is asked each time.' },
];

/** The tools in PARITY_ROWS that ask once at every level. */
export const PARITY_GATED = new Set(PARITY_ROWS.filter((r) => r.wants).map((r) => r.name));
