# Every way in, and where the Mac app shows it

The Mac app drives Beluga's core through `src/ipc/api.ts`. This page lists every way in and where you find it in the app. `tests/parity.test.ts` fails when a command, a UI action, a menu or an API method exists without a row here.

Columns: **Core** is the API method or intent it uses; **Mac** is where you find it.

## Slash commands

| Command | Core | Mac |
|---|---|---|
| `/invite` | the Mac's message boxes route it themselves (`src/shared/invite-route.ts`, `lib/invite-command.ts`); elsewhere `session.submit` → `runCommand` | `/invite` alone: the Add a Friend sheet (link, code, QR) · `/invite @ata` adds ata to what's on screen: a channel (`network.groups.addMember`), a DM (offers “New channel with you, X and Y”, the New Channel sheet), a project or worktree (`sharing.shareWithFriend` once it exists, through `lib/share-with-friend.ts`; until then a friend in your room gets the worktree through the room, otherwise the room's share sheet opens with a note) · `/invite @` completes your friends' names, in the chat box and in a DM's or channel's box · Sidebar › Friends + · File › Invite… · ⌘K › Add a friend… (one entry for inviting and adding a friend) |
| `/schedule` | the Mac's message box turns into a schedule itself (`chat/schedule-mode.tsx`, BLG-1023) → `sentinel.create` (one chat step to this chat) then `sentinel.pause` (off: it starts on, you made it); elsewhere `session.submit` → `runCommand` says where it works | `/schedule [prompt]` in a worktree, project or Your Mac chat, or the box's mode menu › Schedule: a banner says when it sends: at the When chip's preset (In an hour … Every weekday morning), or at a time the message starts with ("in 10 minutes check the build", `chat/schedule-words.ts`) which becomes the When as you type the Space after it (`chat/schedule-detect.ts`; esc gives the words back, a second esc leaves the schedule); Custom… opens the Schedule a Message sheet (`chat/ScheduleSheet.tsx`: Once, at a date and time or in N minutes, hours or days; Repeats); the sentinel has one chat step to this chat (docs/sentinel.md §13) · the chat's Info › Schedules › +, which turns the box into a schedule |
| `/overview` | `session.submit` → `runCommand` | typed in the composer · Sidebar › Overview · Go › Overview (⌘1) |
| `/room` | `session.submit` → `runCommand` | typed in the composer · Sidebar › Channels › Group chat and ⌘K › In this room › Group chat, while someone else is in the room (alone it goes Home: the room's chat is no place of its own, BLG-871) |
| `/new` | `session.submit` → `runCommand` | typed in the composer · Sidebar project ••• › New worktree (no chat)… · File › New Worktree (No Chat)… (⌘⇧N) · ⌘K › New worktree (no chat) in … (a chat's agent makes its own worktrees: work_in_project) |
| `/chat` | `session.submit` → `runCommand` | typed in the composer · Sidebar project + · File › New Chat (⌘N: in a project, a new chat on its main folder; elsewhere a chat of its own) · ⌘K › New chat in … |
| `/review` | `session.submit` → `runCommand` | typed in the composer · the right panel's Changes tab (⌥⌘2; a diff opens in full with ⌘↩) |
| `/pr` | `session.submit` → `runCommand` | typed in the composer · Toolbar PR · ⌘K |
| `/run` | `session.submit` → `runCommand` | typed in the composer · Toolbar Run (shows the terminal, keeps the keyboard in the message box) · the panel's Terminal tab ▶ · person sheet “Run a command…” |
| `/terminal` | `session.submit` → `runCommand` | typed in the composer · the right panel's Terminal tab (⌥⌘5) or the drawer under the chat (⌘J, Settings › Terminal picks which) · Go › Terminal (⌘6) |
| `/setup` | `session.submit` → `runCommand` | typed in the composer · the panel terminal's Commands… |
| `/handoff` | `session.submit` → `runCommand` | typed in the composer · Toolbar ⋯ › Share… › Send a Copy… · ⌘K “Send Someone a Copy…” (Hand off lives in Share, BLG-967) |
| `/model` | `session.submit` → `runCommand` | typed in the composer (`/model codex:gpt-5` picks another agent: a live conversation is handed off) · Composer agent picker (runtimes as groups, BLG-446) |
| `/search` | `session.submit` → `runCommand` | typed in the composer · Sidebar › Search · ⌘⇧F |
| `/usage` | `session.submit` → `runCommand` | typed in the composer · Sidebar › Usage (⌘5) |
| `/inbox` | `session.submit` → `runCommand` | typed in the composer · toolbar bell (notification centre) · the right panel's Info › Notifications · Go › Inbox · ⌘K › Notifications |
| `/shell` | `session.submit` → `runCommand` (`/shell fish`, `default`, `login on\|off`, `args …`) | typed in the composer · Settings › Terminal › Shell |
| `/env` | `session.submit` → `runCommand` (`/env KEY=value`, `KEY=` removes, `project KEY=value`) | typed in the composer · Settings › Environment |
| `/btw` | the Mac's composer calls `session.btw` itself (the answer shows above the box, never in the chat); elsewhere `session.submit` → `runCommand` | typed in the composer: `/btw ` turns the box into a side question, ↩ asks · the answer card's ✕ or esc closes it (`session.btwDismiss`) |
| `/compact` | `session.submit` → `runCommand` | typed in the composer · Toolbar ⋯ › Compact |
| `/visualize` | `session.submit` → `runCommand` (`/graph` too): your words in the chat, the agent asked for a `beluga-graph` | typed in the composer · ⌘K › Draw This as a Graph; the graph is drawn (docs/graphs.md) |
| `/merge` | `session.submit` → `runCommand` | typed in the composer · Toolbar Merge (the main button when ready) · Workspace › Merge (⇧⌘M) |
| `/commit` | `session.submit` → `runCommand` | typed in the composer · Toolbar Commit · Workspace › Commit (⇧⌘C) |
| `/fork` | `session.submit` → `runCommand` | typed in the composer · Toolbar ⋯ › Fork |
| `/finder` | `session.submit` → `runCommand` | typed in the composer · Toolbar ⋯ › Finder · the panel's Info › Finder · Files › Show in Finder |
| `/archive` | `session.submit` → `runCommand` | typed in the composer · Toolbar ⋯ › Archive · Usage row Archive |
| `/restore` | `session.submit` → `runCommand` | typed in the composer · Archived row › Restore |
| `/delete` | `session.submit` → `runCommand` | typed in the composer · Archived row › Delete |
| `/project` | `session.submit` → `runCommand` | typed in the composer · Sidebar Projects + · File › Add Project… |
| `/copy` | `session.submit` → `runCommand` | typed in the composer · Hover on an answer › Copy · ⌘K |
| `/follow` | `session.submit` → `runCommand` | typed in the composer · Person sheet › Follow |
| `/unfollow` | `session.submit` → `runCommand` | typed in the composer · Person sheet › Stop following |
| `/open` | `session.submit` → `runCommand` | typed in the composer · Files · links in chat |
| `/get` | `session.submit` → `runCommand` | typed in the composer · Viewer › Download |
| `/close` | `session.submit` → `runCommand` | typed in the composer · Viewer › Close |
| `/stop` | `session.submit` → `runCommand` | typed in the composer · ⌘K › Stop your agent everywhere (stopping in one conversation: `host.stopRun`, Mac only) |
| `/policy` | `session.submit` → `runCommand` | typed in the composer · Settings › General |
| `/trust` | `session.submit` → `runCommand` | typed in the composer · a friend's card (their conversation › Info › Trust, the one place it's set) · the room's new-person trust card · a request's “Trust them instead” |
| `/untrust` | `session.submit` → `runCommand` | typed in the composer · a friend's card › Trust |
| `/people` | `session.submit` → `runCommand` | typed in the composer · Sidebar › Friends (your room's people are friend rows, or Not friends yet) · the room part of your card at the sidebar's foot |
| `/share` | `session.submit` → `runCommand` | typed in the composer · File › Share a Folder… |
| `/unshare` | `session.submit` → `runCommand` | typed in the composer · Share a Folder… › Stop sharing |
| `/settings` | `session.submit` → `runCommand` | typed in the composer · Beluga › Settings… (⌘,) |
| `/name` | `session.submit` → `runCommand` | typed in the composer · Settings › General › Your name |
| `/theme` | `session.submit` → `runCommand` | typed in the composer · Settings › Appearance |
| `/zoom` | `session.submit` → `runCommand` | typed in the composer · ⌘+ / ⌘− / ⌘0 · View menu |
| `/clear` | `session.submit` → `runCommand` | typed in the composer · /clear in the composer (sheet) |
| `/plan` | `session.submit` → `runCommand` | typed in the composer · Composer Act/Plan chip (⇧Tab) |
| `/remove` | `session.submit` → `runCommand` | typed in the composer · Person sheet › Remove |
| `/newlink` | `session.submit` → `runCommand` | typed in the composer · Settings › People › New link |
| `/lock` | `session.submit` → `runCommand` | typed in the composer · Settings › People › Take new people |
| `/help` | `session.submit` → `runCommand` | typed in the composer · ⌘K (Help › Keys and Commands opens Settings › Keyboard) |
| `/quit` | `session.submit` → `runCommand` | typed in the composer · Beluga › Quit (⌘Q) · tray |

## UI actions (`UiAction`, in `src/ui/workspace-models.ts`)

| Action | Mac |
|---|---|
| `open_ws` | click (`runUiActionWith`); a project's main checkout opens its home instead (or the chat its old conversation became) |
| `toggle_project` | click (`runUiActionWith`) |
| `toggle_fold` | click (`runUiActionWith`) |
| `agents_menu` | click (`runUiActionWith`) |
| `toggle_group` | click (`runUiActionWith`) |
| `toggle_archive` | click (`runUiActionWith`) |
| `project_menu` | click (`runUiActionWith`) |
| `archived_menu` | click (`runUiActionWith`) |
| `new_worktree` | click (`runUiActionWith`) |
| `new_chat` | click (`runUiActionWith`): a new, separate chat every time (in a project, on its main folder) |
| `add_project` | click (`runUiActionWith`) |
| `view` | click (`runUiActionWith`) |
| `close_tab` | click (`runUiActionWith`) |
| `ws` | click (`runUiActionWith`) |
| `review_file` | click (`runUiActionWith`) |
| `plan_toggle` | click (`runUiActionWith`) |
| `plan_full` | click (`runUiActionWith`) |
| `open_shared` | click (`runUiActionWith`) |
| `knock` | click (`runUiActionWith`) |
| `shell_open` | click (`runUiActionWith`) |
| `shell_run` | click (`runUiActionWith`) |
| `shared_menu` | click (`runUiActionWith`) |
| `answer` | click (`runUiActionWith`) |
| `question_at` | click (`runUiActionWith`): ‹ and › on a question card of several; the phone's card has them too (`NeedsYou.group`) |
| `inbox` | click (`runUiActionWith`) |
| `model_menu` | click (`runUiActionWith`) |
| `template` | click (`runUiActionWith`) |
| `templates_menu` | click (`runUiActionWith`) |
| `trust` | click (`runUiActionWith`) |
| `trust_later` | click (`runUiActionWith`) |
| `search_hit` | click (`runUiActionWith`) |
| `term_tab` | click (`runUiActionWith`) |
| `term_new` | click (`runUiActionWith`) |
| `ws_more` | click (`runUiActionWith`) |
| `open_link` | click (`runUiActionWith`) |
| `paste_image` | click (`runUiActionWith`) |
| `none` | click (`runUiActionWith`) |

## Menus and dialogs (`MenuKind`, from `menuSpec`)

| Menu | Mac |
|---|---|
| `welcome` | sheet |
| `settings` | Settings window |
| `model` | model picker / sheet |
| `inbox` | notification centre under the toolbar bell: the same filters and groups, click to go there, hover for read/unread and ×, Mark all read, Clear all |
| `person` | the room card (`RoomPeerCard`), beside their row in Friends (a friend in your room, or Not friends yet) or the room popover's people: Message / Ask Your Agent / Run / Follow / Files buttons, their trust as a line with “Change in their card…” (a friend: their conversation's Info, the one place trust is set) or “Add as a friend”, Remove with an alert; you are your account card (name, who may use your agent), from the room popover. Right-click: Trust (read-only), Change in Their Card… / Add as Friend, and the same actions |
| `confirm` | sheet |
| `project` | sheet and right-click menu |
| `archived` | sheet and right-click menu |
| `agents` | sheet |
| `ws_share` | Share sheet (BLG-1086): Add a friend… (one pick adds them, able to chat); everyone with access, each with an access popup (Can see / Can chat / Can fork / Remove access: forks only for a friend over the network, in a worktree) and, beside Can fork, a With secrets switch; ••• › Invite by Link… (or Add a Friend…), Write a Handoff Note, What Forks Bring…; for a worktree, Send a Copy… opens its other page, one pick and Send (what Hand off was, BLG-967; `takeOver` opens on it) |
| `shared` | sheet (Chat / Files / Changes, who's in it, Leave… with an alert; the people button on its toolbar) and right-click menu |
| `clear` | sheet |
| `invite_person` | sheet: workspaces with Invite buttons, Work here / Follow |
| `share_folder` | Share a Folder sheet: the Open panel (or a path), your projects, who sees it (everyone or only some people), the agent may edit, what you share now with Stop Sharing |
| `share_who` | the Share a Folder sheet with the folder filled in |
| `pr` | sheet |
| `scripts` | sheet |
| `templates` | sheet |
| `remote_ws` | sheet |
| `ws_more` | sheet |
| `invite_link` | Invite People sheet (the room's own links: the room popover's Invite, the room panel; `/invite` and File › Invite… add a friend instead): Invite to popup, They can (Watch / Prompt / Edit), link checkboxes, Copy Invite Link (Return, says Copied), how they join, people waiting, active links with Copy and Revoke |
| `guest_add` | the guest's card: Add ▾ beside the projects they're in |

## API methods

| Method | Mac |
|---|---|
| `session.submit` | ✓ |
| `session.copyInvite` | ✓ |
| `session.copyLastAnswer` | ✓ |
| `session.copyText` | ✓ |
| `session.setPrefs` | ✓ |
| `session.heavyWork` | ✓ |
| `session.heavyRunNow` | ✓ the chat's waiting strip under a running step, and Settings › Working at once › Now (BLG-1427) |
| `session.setPlanMode` | ✓ · external agents: `chat_set_plan_mode` (Plan First); `plan_here` is Advanced Planning (B2-68) |
| `session.setAutopilot` | ✓ the composer's mode menu › Full Autopilot (BLG-981), and its Autopilot chip to turn it off; a plan's own conversation switches its plan; the phone's conversation ⋯ › Full Autopilot (1.58) · external agents: refused, as Full Autopilot answers approvals for you |
| `session.setBuildWith` | ✓ the composer's mode menu › Builder ▸ under Plan First and Advanced Planning (BLG-982; only with another usable agent, and a “Built by …” chip beside the mode with × to undo, BLG-1023): the agent in the chat plans, the picked one builds once you approve (Plan First hands the chat over; Advanced Planning makes it the plan's builder); the banner and the plan card say who builds. Mac only for now · external agents: `chat_set_build_with` (B2-68) |
| `session.compact` | ✓ (context meter › Compact now) |
| `session.btw` | ✓ (`/btw` in the composer: the side-question card above the box) |
| `session.btwDismiss` | ✓ (the side-question card's ✕, or esc) |
| `session.react` | ✓ hover a person's message in the group chat or a worktree's chat › the smiley-plus button (quick row, More for every emoji); click a chip under it to add or take back yours |
| `session.dismissTaskRun` | ✓ a task-run notice's row in the chat › the × at its end (the phone: its × too); the task and its turn stay as they are |
| `session.setClaudeSharing` | ✓ |
| `session.rename` | ✓ |
| `session.zoom` | ✓ |
| `session.shareFolder` | ✓ · `sync`: Share a Folder's They can › Add, change and remove (a synced folder) |
| `session.unshareFolder` | ✓ |
| `session.follow` | ✓ |
| `session.clearChat` | ✓ |
| `session.removePerson` | ✓ |
| `session.newInviteLink` | ✓ |
| `session.setRoomOpen` | ✓ |
| `session.setFriendWorktrees` | ✓ |
| `session.setAccess` | ✓ |
| `session.runOnPeerByHand` | ✓ |
| `session.stopAgent` | ✓ |
| `session.quit` | ✓ |
| `session.serveFolder` | ✓ |
| `session.localLocation` | ✓ |
| `session.testNotification` | ✓ |
| `session.retryConnection` | ✓ Retry now in the connection status |
| `host.answerApproval` | ✓ (a big file's card, BLG-1294: Transmit <size> file · Always from <name> below 2 GB · Decline; over 2 GB the size is typed first) |
| `host.cancelTransfer` | ✓ Cancel (✕) on a file coming or going, in the transfers stack (bottom right) |
| `host.promote` | ✓ |
| `host.sendNext` | ✓ Send Now on a queued message (runs it next, never interrupting) |
| `host.steerNow` | ✓ Send now on a steered message the agent hasn't read yet · ⇧⌥↩ (stops its step, your message is next) |
| `host.cancelSteer` | ✓ Cancel on a steered message the agent hasn't read yet (taken back, its words back in the box) |
| `host.stopRun` | ■ Stop beside Queue/Steer · ⌘. · Conversation › Stop the Agent · Stop on a running answer |
| `threads.stop` | Right panel › Threads › Stop on a running thread; on the phone, a chat's ••• › Threads › Stop |
| `threads.stopAll` | Right panel › Threads › ••• › Stop All Running; on the phone, a chat's ••• › Threads › Stop all running |
| `host.cancelQueued` | ✓ |
| `host.reorderQueued` | ✓ queue tray ↑ ↓ |
| `inbox.read` | ✓ |
| `inbox.unread` | ✓ |
| `inbox.clear` | ✓ (all, or × on one) |
| `questions.answer` | ✓ |
| `questions.pick` | ✓ |
| `people.setTrust` | ✓ |
| `people.dismissPrompt` | ✓ |
| `needs.dismiss` | ✓ Dismiss in a waiting item's right-click menu (the bell's Waiting for you); on the phone, Dismiss on a needs-you card |
| `people.forget` | ✓ |
| `sharing.invite` | ✓ |
| `sharing.remove` | ✓ |
| `sharing.leave` | ✓ |
| `sharing.shareWithFriend` | ✓ project ••• › Share with… (pick friends and a role) · `/invite @friend` in a project or worktree · a team project's conversation ••• › Share with Team ▸ (a teammate, or Everyone on the Team: that one worktree, live) |
| `sharing.unshareFriend` | ✓ Share with… › No access · a team project's conversation ••• › Stop Sharing (or untick a teammate under Share with Team ▸) |
| `sharing.leaveProject` | ✓ a shared project's ••• › Leave Project |
| `sharing.copyProject` | ✓ a shared project's ••• › Copy to This Mac Again (it copies by itself when shared whole). A Plastic project: a Plastic workspace from its server, on its owner's branch (code only when theirs is) — see [plastic.md](plastic.md#sharing) |
| `sharing.scratch` | ✓ a friend's worktree's Scratch tab |
| `sharing.earlier` | ✓ scrolling back in a friend's worktree |
| `sharing.runHere` | ✓ a friend's worktree's "Runs on" chip › This Mac. A Plastic task: a task of yours on a new branch at their task's newest changeset |
| `sharing.fork` | ✓ a friend's worktree's header › Fork to My Mac (a sheet: what comes over, what stays behind, a name), Getting <project>… while a project not on this Mac yet is cloned or copied first, then Open My Fork. A Plastic task: a new branch at its changeset (found by its GUID), with what isn't checked in yet applied from a shelve |
| `sharing.forkCarry` | ✓ a worktree's Share › When someone forks it › What Forks Bring… (what git ignores, the secret-looking files in a pick, the files that would go, size and warnings) |
| `sharing.setForkCarry` | ✓ What Forks Bring › Save |
| `invites.create` | ✓ |
| `invites.revoke` | ✓ |
| `invites.copyLink` | ✓ |
| `invites.letIn` | ✓ |
| `invites.decline` | ✓ |
| `invites.change` | ✓ |
| `invites.remove` | ✓ |
| `remote.requestWorktree` | ✓ |
| `remote.handoff` | ✓ the Share sheet's Send a Copy… › Send to … (a Plastic task: checked in, they take over its branch, yours is archived; one with no branch of its own, pending changes or Straight to `P`: its pending work goes as a shelve, nothing checked in) |
| `remote.canHandOff` | ✓ the Share sheet, when someone is picked in Send a Copy: who can't take it and why |
| `remote.handoffNote` | ✓ the Share sheet's ••• › Write a Handoff Note: in the chat and as `.beluga/scratch/HANDOFF.md` |
| `diff.load` | ✓ |
| `diff.select` | ✓ |
| `shell.run` | ✓ the search field over a shared workspace's Files (find + grep) |
| `shell.openEntry` | – (the Files tab opens files directly) |
| `files.browseTo` | ✓ |
| `files.enter` | ✓ |
| `files.up` | ✓ |
| `files.loadDir` | ✓ |
| `files.open` | ✓ |
| `files.openSpec` | ✓ |
| `files.download` | ✓ · `to`: Save… dialog |
| `files.downloadSpec` | ✓ |
| `files.closeViewer` | ✓ |
| `files.readImage` | ✓ |
| `files.readImageFile` | ✓ images in the Markdown reader (`![](diagram.png)` next to the file); PDFs drawn page by page in Files, Changes and the reader; videos (MP4, M4V, MOV, WebM, up to 64 MB) played inline in the reader with play, pause and seek |
| `files.version` | ✓ (no surface of its own) a picture in a chat answer or the Markdown reader is read again when its file was rewritten since it was kept, so a screenshot re-taken to the same name shows the new one |
| `files.localImage` | ✓ (no surface of its own) a picture a chat answer names by its path on this Mac is read in one trip, and not read again while it has not changed |
| `workspaces.scratch` | ✓ the panel's Scratch tab: the workspace's `.beluga/scratch/` and `.context/` folders, newest first, live, with how many files there are and how much they hold; the preview shows the newest until you pick one, and a file scrolled to its end (or Follow the End) follows what's written to it; drawn in outline (moving while the agent works) until something lands; the sort menu puts what can be looked at first (pictures, videos, PDFs, web pages; BLG-111), web pages are drawn in a sandboxed frame (no scripts), and full size ← → steps through the viewable files in that order, stopping at the ends; the images and files you sent the agent are copied into `.beluga/scratch/sent/` as it gets the message, and listed apart under From Your Agent · Sent by You (BLG-771; never on the new-file dot or the phone's outputs; an archive throws them away, deleting a chat its own `sent/<chat>/`) |
| `files.read` | ✓ a changed file as itself in Changes (Markdown formatted), without moving the Files tab's open file |
| `files.readRange` | ✓ (no surface of its own) a file read in pieces: a changed file's first screen, the rest of a big file as you scroll the reader, and the file under the pointer read ahead (on a computer, answered from this Mac's cache) |
| `files.searchContent` | ✓ the Files tab's search box on Contents: lines by file (ripgrep, else Node), Match Case / Whole Word / Regular Expression; a line opens the file there |
| `files.searchNames` | ✓ the Files tab's search box on Names: every file in the folder whose path matches (ripgrep's list, else git's), Match Case / Whole Word / Regular Expression; shown as a tree, a file opens |
| `files.save` | ✓ Edit in a file's header (files open read-only), then Save or ⌘S; asks before overwriting a change made since |
| `files.formatter` | ✓ whether a file's Format button is on (the project's Prettier), and why not in its tooltip |
| `files.format` | ✓ Format (the wand) in a file's header: the project's Prettier lays out the text you're editing (Save writes it) |
| `files.places` | ✓ the sidebar in Files mode: Places (Desktop, Documents, Downloads, iCloud Drive, home, Applications), the star on the one Files opens at |
| `files.listLocal` | ✓ Files: any folder of this Mac, with Name, Date Modified and Size, read again every few seconds; ••• › Show Hidden Files |
| `files.setStartFolder` | ✓ Files' folder ••• › Open Here When Files Starts (Desktop until you pick one) |
| `files.newFolder` | ✓ Files' New Folder (+) button: made, then named in place |
| `files.renameLocal` | ✓ a row's right-click › Rename: the name edited in place |
| `files.trashLocal` | ✓ a row's right-click › Move to Trash, or ⌘⌫ |
| `files.copyInto` | ✓ Files' Copy Files Here… button, and files dropped from Finder onto the list |
| `files.putInto` | ✓ a friend's synced folder in Files: Add Files…, or files dropped from Finder onto it |
| `files.newRemoteFolder` | ✓ a friend's synced folder in Files: New Folder (+) |
| `files.removeRemote` | ✓ a friend's synced folder in Files: a row's right-click › Move to Trash (to their Trash) |
| `sync.link` | ✓ a friend's synced folder in Files: Sync to This Mac… (the folder picked, or a folder of its name in it) |
| `sync.unlink` | ✓ the sync card's ••• › Stop Syncing (the files here stay) |
| `sync.pause` | ✓ the sync card's ••• › Pause Syncing / Resume Syncing |
| `sync.now` | ✓ the sync card's Sync Now button |
| `sync.shares` | — not on a screen yet: your account's shares and which of your computers keep each (BLG-1485) |
| `sync.keepHere` | — not on a screen yet: keep one of your synced shares on this computer too (BLG-1485) |
| `sync.leaveHere` | — not on a screen yet: stop keeping a share on this computer, your other computers keep it (BLG-1485) |
| `companion.pair.start` | ✓ the sidebar footer's phone mark › Pair a Phone…: a one-time pairing (QR and code, 10 minutes, one phone) |
| `companion.pair.approve` | ✓ the Phone popover's “Pair Kayra's Pixel 9?” with the four-picture fingerprint › Pair |
| `companion.pair.cancel` | ✓ the Phone popover's Cancel while a pairing is open (a waiting phone hears no) |
| `companion.devices.remove` | ✓ the Phone popover › a phone › Remove (its link drops at once, its key is refused from then on) |
| `machines.pair.start` | – on the computer: `beluga pair --computer` prints its link, code and QR (one app, 10 minutes, BLG-774) |
| `machines.pair.status` | – on the computer: `beluga pair --computer` follows it (the app waiting, its four pictures, joined); the join sheet warns from its `ownFriends` that this computer's own friends move with you (BLG-1477) |
| `machines.pair.cancel` | – on the computer: Ctrl+C in `beluga pair --computer` |
| `machines.pair.allow` | ✓ on the new device: the welcome's I Already Use Beluga › Allow, after the four pictures (BLG-1398) |
| `machines.pair.decline` | ✓ on the new device: the welcome's I Already Use Beluga › Not Me |
| `machines.nearby.list` | ✓ Add “name”? pops up by itself when a new device of yours on this network opens I Already Use Beluga |
| `machines.nearby.add` | ✓ Add “name”? › Add…, then pick the four pictures it shows |
| `machines.invite.start` | ✓ Add a Computer › Show a Code Here (BLG-1404) |
| `machines.invite.status` | ✓ Add a Computer › Show a Code Here: who typed it, then Join |
| `machines.invite.cancel` | ✓ Add a Computer › Show a Code Here Instead › Back |
| `machines.invite.use` | ✓ on the new device: I Already Use Beluga › Type a Code from Your Other Device |
| `machines.join.start` | ✓ Settings › Your Computers › Add a Computer… › the code box › Add (also `beluga computers add <link or code>`) |
| `machines.join.approve` | ✓ Settings › Your Computers › Add a Computer… › Join, after the four pictures (also `beluga computers add`'s Add? [y/N]) |
| `machines.join.cancel` | ✓ Settings › Your Computers › Add a Computer… › Cancel (also `beluga computers add`'s no or Ctrl+C) |
| `machines.ssh.hosts` | ✓ Settings › Your Computers › Add a Computer… › ••• › Add Over SSH…: your hosts to pick from |
| `machines.ssh.factorySetup` | ✓ Settings › Your Computers › Add a Computer… › ••• › Set Up a Factory… › a host › Set It Up: Beluga installed there when missing, `beluga factory setup --json` run there, the admin's invite link and code shown with Join as Admin (BLG-1566) |
| `machines.ssh.pair` | ✓ Settings › Your Computers › Add a Computer… › ••• › Add Over SSH… › Add: Beluga installed and started there when missing, the pictures checked over SSH and here (also `beluga connect you@host --pair`) |
| `machines.update` | ✓ Settings › Your Computers › a computer on an older version › Update It, and the update sheet's Update … First |
| `machines.appUpdate.report` | ✓ No screen of its own: the window of a device with the app reports its updater's progress when your other device asked it to update (BLG-1433) |
| `machines.leftBehind` | ✓ the update sheet (Beluga … is ready) warns which computers that update would leave unable to connect |
| `machines.look` | ✓ Settings › Your Computers › a computer (This Mac too) › its name (rename in place) and its icon; the phone renames from a computer's section |
| `machines.here` | ✓ Settings › Your Computers › This Mac's own row (its name and icon) |
| `machines.placement` | ✓ Settings › Your Computers › Run New Work On: where new work goes now, and why |
| `machines.list` | ✓ Settings › Your Computers: each computer's icon, name, kind and region, online or offline, its load and health with fixes (also `beluga computers`) |
| `machines.reach` | ✓ Runs on: sending to a computer that looked asleep or offline reaches it first ("Reaching …" on the starting page), and Try Again there |
| `machines.devices` | – `beluga computers` on a computer: the apps and phones that may drive it (docs/machines.md) |
| `machines.secrets` | ✓ Settings › Your Computers › a computer › ••• › Keep My Secrets in Sync With… (asked once for it) / Stop Syncing My Secrets |
| `machines.settingsSync` | ✓ Settings › Your Computers › Your Settings: they follow you to every computer, and a conflict is said |
| `machines.settingsSync.clear` | ✓ Settings › Your Computers › Your Settings › a conflict's Got It |
| `machines.standIn` | ✓ Settings › Your Computers › Add a Computer… asks once for a computer without the app ("Let it be one of your computers on your friends network?"), and a computer › ••• › Be Me While My Devices Sleep |
| `machines.outbox` | ✓ a conversation on a computer that's offline: each message you sent shows as Waiting for <computer> above the box |
| `machines.outbox.add` | – the phone's New Task on a computer it can't reach: it waits in this Mac's outbox and goes when the computer is back (1.71) |
| `machines.outbox.cancel` | ✓ a waiting message's Cancel; on the phone, Home › Waiting to Send › Cancel (1.69) |
| `machines.copy` | ✓ Settings › Your Computers › Copied From Another Computer: this Beluga is a copy, held offline as you |
| `machines.copy.keepHere` | ✓ Settings › Your Computers › Copied From Another Computer › This Mac Is Me |
| `machines.copy.makeMine` | ✓ the copy's sheet over the window › Make It One of My Devices (and Settings › Your Computers › Copied From Another Computer); `beluga computers make-mine`; on the phone, its Needs You item where the phone reaches it (1.69) |
| `machines.copy.startFresh` | ✓ the copy's sheet over the window › Start Fresh; `beluga computers start-fresh`; on the phone, its Needs You item (1.69) |
| `machines.keepRunning` | ✓ Settings › Your Computers › When You Quit Beluga: whether this Mac keeps running for your other devices, and why |
| `machines.keepRunning.set` | ✓ Settings › Your Computers › When You Quit Beluga › Keep Running (on, off: stops fully when you quit) |
| `machines.desktop.start` | ✓ A Linux computer's page › Desktop tab (beside Terminal) › Start Desktop (BLG-1535) |
| `machines.desktop.stop` | ✓ A Linux computer's page › Desktop tab › ••• › Stop Desktop (BLG-1535) |
| `machines.desktop.status` | ✓ A Linux computer's page › Desktop tab: the picture, who controls it, Slow or Reconnecting (BLG-1535) |
| `machines.desktop.control` | ✓ A Linux computer's page › Desktop tab › View Only / Control (BLG-1535) |
| `machines.ssh.authorize` | ✓ Settings › Your Computers › a computer › ••• › Open SSH in Terminal / Copy SSH Command: this Mac's key (your id_ed25519.pub, or one Beluga makes) is let into ~/.ssh/authorized_keys there, named whose it is (BLG-1531) |
| `machines.ssh.here` | ✓ the same: asked on the computer for the user Beluga runs as, its host keys and whether its SSH server answers |
| `machines.ssh.status` | ✓ Settings › Your Computers › a computer › •••: Open SSH in Terminal once ~/.ssh/config includes Beluga's hosts, else Let ssh Use Beluga's Hosts |
| `machines.ssh.setUp` | ✓ Settings › Your Computers › a computer › ••• › Open SSH in Terminal / Copy SSH Command / Let ssh Use Beluga's Hosts: writes ~/.ssh/beluga/config and its known_hosts; Open in Editor on any computer of yours |
| `machines.ssh.proxy` | ✓ `beluga ssh-proxy <name>.beluga`, which ssh runs for `ssh <name>.beluga` (~/.ssh/beluga/config) |
| `machines.models.useHere` | ✓ Settings › Your Computers › a computer › Use Its Models Here (and Settings › Claude › Local models): its Ollama through a port on this Mac, as an endpoint named after it (BLG-1532); a factory's own local runners, on by default, with the switch in its pane under Its Models on This Mac (BLG-1626) |
| `machines.models.stop` | ✓ the same switch, off: the endpoint goes and the port closes |
| `machines.models.list` | ✓ the same: which computers' models are used here, with each one's address |
| `machines.models.key` | ✓ the same › ••• › Copy Key, for your own scripts and tools |
| `machines.forget` | ✓ Settings › Your Computers › a computer › ••• › Forget (also `beluga computers forget <name>` on any of your devices) |
| `machines.ready.start` | ✓ a new worktree, plan or sentinel sent to a computer that doesn't have the project: Getting … ready, on the new worktree (BLG-787, BLG-788); a Plastic project (`plastic:<rep>`, with its branch and code-only flag) is made there with cm |
| `machines.ready.status` | ✓ the same, each step as it goes (folder, clone, tools, setup) and any error in plain words |
| `machines.ready.install` | ✓ the same: Install Them, after what's missing there is named |
| `machines.bring.next` | – asked of a factory by a member's computer: whether it needs the project their message tagged, when it can't clone it |
| `machines.bring.put` | – sent to a factory by a member's computer: that project, a piece at a time; the size sent shows on the message's card |
| `machines.bring.mine` | ✓ (no surface of its own) Continue On, back from a factory: finds the project here that was sent there |
| `machines.setup.start` | ✓ Settings › Your Computers › a computer with gh or Claude not ready › Set Up (BLG-1408); the phone's computer section › Set Up |; a Linux computer's Desktop tab › Set Up Desktop (BLG-1534)
| `machines.setup.status` | ✓ the same, each step under the computer's row as it goes (install, then each sign-in), with a sign-in's link and code |
| `machines.setup.paste` | ✓ the same: Claude's sign-in › Paste the code › Send; the phone's Needs You › Send Code |
| `machines.setup.stop` | ✓ the same: Stop under the steps; the phone's Needs You › Stop |
| `machines.ports` | – asked by your app over a computer's link every few seconds (BLG-802): each worktree's dev servers there; on a factory, only the servers of the member's own work (BLG-1702) |
| `machines.forwards` | ✓ a worktree on a computer or a factory › the panel's Background tab › Ports: each server with Open at localhost:<port>, and which port when the same was taken |
| `machines.share` | ✓ a worktree on a computer › the panel's Background tab › Share a Port from This Mac: a port and Share |
| `machines.unshare` | ✓ a worktree on a computer › Background › a port shared from this Mac › Unshare |
| `machines.upload.put` | – asked by your app over a computer's link (BLG-793): one piece of a file you dropped on a chat there, written into its uploads |
| `machines.upload.send` | ✓ a file dropped from Finder on a chat that runs on a computer: sent there a piece at a time, its progress in the box (BLG-793) |
| `machines.upload.walk` | ✓ (no surface of its own) a folder dropped or pasted on a chat on a computer: its files here, keys, env files and .git left out, within 500 files and 512 MB (BLG-1436) |
| `machines.upload.folder` | ✓ that folder's files, once sent, put back together there: it waits in the box as a folder chip by its path there (BLG-1436) |
| `machines.upload.place` | – asked by your app over a computer's link (BLG-1436): the files it sent moved into one folder in its uploads |
| `machines.upload.check` | ✓ (no surface of its own) files dropped on a chat on a computer, checked first: an env file asks (Send Once or Don't Send, its name only), a key or a credential folder's file is refused with why (BLG-854) |
| `machines.download.piece` | – asked by your app over a computer's link (BLG-794): a piece of a file there for Download |
| `machines.exec` | – asked by your agent on another device of yours over its link (BLG-1414): one command run there for its run_on |
| `threads.turn` | – asked by the computer whose chat started a thread here (BLG-1683, over its link): how that thread's latest turn stands, so its answer reaches the parent chat there |
| `machines.copies.ready` | – asked by your computer, or a member's, before it runs a worktree's command here (run_on_place): the project got ready, and which of the worktree's commits and files are here already, so only the rest is sent |
| `machines.copies.run` | – the same: the command run in that worktree's copy here, its output and artifacts sent back. The copy stays ready for a rerun for an hour (the Worktrees page says whose copy it is), or until its owner deletes it when kept |
| `machines.copies.remove` | – the same: the asker's own copies of one worktree deleted here, when its chat is archived or deleted there, or by hand |
| `machines.runs.remove` | ✓ A chat's Info panel, Ran elsewhere: Delete on a run whose copy is still on that place. Also Delete Copy on the bell's row about a kept copy whose chat was put away (phone too) |
| `machines.runs.leave` | ✓ Leave It There on the bell's row about a kept copy whose chat was put away (phone too) |
| `machines.runThere` | – asked by your agent on another device of yours over its link (BLG-1668, run_on_place): a copy of its worktree run here in a short-lived worktree, its output and artifacts sent back, the worktree removed unless kept |
| `machines.ask` | – asked by your agent on another device of yours over its link (BLG-1420): a chat of its own there takes its ask_person |
| `machines.ask.wait` | – asked by your agent on another device of yours over its link (BLG-1420): that chat's answer, once it's in |
| `machines.ask.stop` | – asked by your agent on another device of yours over its link (BLG-1420): that chat stops, because its asker cancelled |
| `machines.download.fetch` | – a file of a computer into ~/Downloads/Beluga (BLG-794); Show in Finder now shows its copy here instead (`machines.download.copy`, BLG-1417) |
| `machines.download.copy` | ✓ (no surface of its own) a file of a chat on another computer, copied to this one when you open it big (from the moment the button goes down on it, BLG-1775), Copy Path, Open or Show in Finder; nothing is copied before that (BLG-1417, BLG-1424); offline with nothing kept says so |
| `machines.download.preview` | ✓ (no surface of its own) a picture a chat on another computer shows, drawn from a small preview made there and kept here; the whole file does not move for it (BLG-1424) |
| `machines.download.thumb` | – asked by your app over a computer's link (BLG-1424): a small preview of a picture there, or "same" with no bytes |
| `machines.editor` | ✓ (no surface of its own) which editor Open in Editor uses for a computer's folder over Remote-SSH: VS Code or Cursor (BLG-794) |
| `machines.here` | ✓ (no surface of its own) this computer's own kind, so Runs on, its menu and the sidebar draw This Mac as a laptop or a desktop (BLG-1441) |
| `machines.env.here` | – asked by your app over a computer's link when a worktree is made there (BLG-800): the project and the env file names its folder has; from a factory's member: the names their own worktree has |
| `machines.env.receive` | – your app sends the env files you said to send over the computer's link; written 0600 there; from a factory's member: into their own worktrees only |
| `machines.env.decide` | ✓ a worktree made on a computer, in its conversation (a factory chat's too) and on the project's page: the env file names, Send Once, Don't Send, ••• › Always for This Project |
| `machines.env.always` | ✓ Settings › Your Computers › Env files sent without asking |
| `machines.env.forget` | ✓ Settings › Your Computers › Env files sent without asking › Ask Again |
| `machines.typed` | – the message box: tells this computer which words you typed, before they go to a factory |
| `machines.factoryAsks.always` | ✓ Settings › Your Computers › What factories take without asking (projects, commands, tools) |
| `machines.factoryAsks.forget` | ✓ Settings › Your Computers › What factories take without asking › Ask Again |
| `companion.phone.use` | ✓ Settings › Phone › Let your agent use this phone: Off · Ask each time · Use · Full (BLG-150) |
| `companion.phone.pairAdb` | ✓ Settings › Phone › Connect, once the phone shows a Wireless-debugging pairing code (runs `adb pair`) |
| `companion.phone.wifi` | ✓ Settings › Phone › Over Wi‑Fi: Use over Wi‑Fi while the phone is on a cable (turns on its Wireless debugging, reached through the link), or Turn Off (BLG-187) |
| `companion.phone.setUpLink` | ✓ Settings › Phone › Beluga Link › Set Up Beluga Link, while the phone lacks Link and adb reaches it (a cable or Wireless debugging): installs it and turns on its Accessibility (BLG-391) |
| `companion.phone.pairCable` | ✓ Settings › Phone › On the cable › Pair over the Cable, when Beluga is on the plugged-in phone but it isn't paired with this Mac (BLG-190) |
| `companion.phone.settings` | ✓ Settings › Phone › On the cable › Open on the Phone, while USB debugging is off: the phone shows its Developer options, or About phone (BLG-190) |
| `companion.phone.act` | ✓ the Your phone page's live mirror (full size, from the Phone tab’s ⤢ in Your Mac’s panel, BLG-196, BLG-292): click to tap, drag to swipe, the hardware-key buttons, the type line (BLG-171) |
| `companion.phone.macros` | ✓ the Your phone page's Macros strip: the saved flows (BLG-175) |
| `companion.phone.macroRun` | ✓ the Your phone page's Macros strip › Run |
| `companion.phone.macroDelete` | ✓ the Your phone page's Macros strip › a macro's × |
| `companion.older` | – the phone only: older turns of a conversation (or messages of a chat) as you scroll up (docs/companion.md) |
| `companion.ask` | – the phone only: Ask your Mac (a question in a project, as New Chat does, or a message in a conversation, Your Mac's `conv:mac:assistant` included), with photos and files the phone sent (`put`) |
| `companion.post` | – the phone only: a message in a friends' chat with files from the phone |
| `companion.askPerson` | – the phone only: ask a friend's agent yourself, as from their card in Requests (their approval and trust rules apply) |
| `companion.keepAwake` | Settings › Phone › Keep this Mac awake (the phone's Settings has the same switch) |
| `companion.defaultAgent` | Usage › a provider's card › Make default (the phone's usage cards have the same chip) |
| `companion.signOut` | – the phone only: Sign Out removes that phone's own certificate (the Mac's Remove is `companion.devices.remove`) |
| `companion.openOnMac` | – the phone only: ••• › Open on your Mac brings this window to the front on that conversation, plan or task (the window's `raise` capability and a navigate intent) |
| `companion.icon` | – the phone only: a project's icon, small, by the checksum its views carry (the Mac shows `projects.icon`) |
| `companion.mergeCheck` | – the phone only: the Merge sheet's checks (the Mac's own: `git.mergePreview` and its review) |
| `companion.merge` | – the phone only: Merge from a worktree's •••, the Mac's own merge (`workspaces.merge`), its progress in the conversation |
| `companion.resolve` | – the phone only: Ask Your Agent to resolve, as the Mac's Solve merge conflict (`workspaces.askClaudeToMerge`) |
| `companion.branchStep` | – the phone only: the branch band's steps in a worktree's conversation (Archive, Continue After Merge, Squash and Merge, Fix Checks…, Push, Re-run Failed Checks…), as the Mac's toolbar branch control does them; for Archive and Delete, also what happens to the chat's threads |
| `companion.viewFetch` | – the phone only: a live view's rows in a conversation, run here as `view.fetch` runs them for the window |
| `companion.draftTask` | – the phone only: New task by describing it, the agent's draft shown before it's added (the Mac's describe-to-create is `board.create`) |
| `companion.addTask` | – the phone only: the draft added as a task |
| `companion.files.list` | – the phone only: a worktree's folder, read-only, through the companion's file gate (the Mac's Files tab reads the folder itself) |
| `companion.files.find` | – the phone only: a worktree's files by name (the Mac's Files tab filters its tree) |
| `companion.files.read` | – the phone only: a page of a worktree's file, read-only, secrets refused |
| `companion.terminals` | – the phone only: a worktree's terminals, as the terminal dock's tabs list them |
| `companion.termOpen` | – the phone only: a worktree's shell (or a new one) for the phone to stream, the session the dock shows (`terminals.shell`, `terminals.global`) |
| `companion.termClose` | – the phone only: ends a worktree's terminal for every screen, as the dock's × (`terminals.close`) |
| `companion.subAgent` | – the phone only: a sub-agent's sheet, its activity in words and the report it gave back (the Mac's sub-agent page reads its transcript itself) |
| `companion.gone` | – the phone only: which conversations it saved files from were archived or deleted on the Mac, so it removes those files (the Mac archives and deletes them itself) |
| `companion.voice` | – the phone only: Settings › Voice, which of the Mac's voice models are here or coming (the Mac app has no microphone) |
| `companion.voicePrepare` | – the phone only: Settings › Voice, get a model on the Mac now |
| `companion.transcribe` | – the phone only: the Ask sheet's microphone, On your Mac: the recording written down here and deleted |
| `external.status` | Settings › External agents, and `beluga mcp status` |
| `external.setEnabled` | Settings › External agents, and `beluga mcp on` / `off` |
| `external.setRoute` | Settings › External agents › On your tailnet and Public address, and `beluga mcp on --tailscale` / `--public` |
| `external.pairingCode` | Settings › External agents › Make a code, and `beluga mcp pair` |
| `external.localToken` | `beluga mcp token`, with its card on the Mac |
| `external.agents` | Settings › External agents: the list, and `beluga mcp agents` |
| `external.revoke` | Settings › External agents › Revoke, and `beluga mcp revoke` |
| `external.resume` | Settings › External agents › Resume, and `beluga mcp resume` |
| `external.stopAgent` | The driven-by strip, Settings › External agents › Stop, the phone's External agents, and `beluga mcp stop <id>` |
| `external.stopAll` | Settings › External agents › Stop All, the phone's External agents, and `beluga mcp stop --all` |
| `external.setPaused` | Settings › External agents › Pause All, and `beluga mcp pause` / `unpause` |
| `external.activity` | Settings › External agents › Activity, the phone's External agents, and `beluga mcp activity` |
| `voice.models` | Settings › Voice: the models on this Mac, here or coming |
| `voice.prepare` | Settings › Voice › Get now |
| `voice.load` | – asked by a call's window now and then: how busy this Mac is, to decide who writes down whose words (BLG-718) |
| `voice.claude` | Settings › Voice › Model: whether Claude Code can write down what you say here |
| `voice.claudeWarm` | One Claude kept open, not listening, while you use it to speak (and on pointing at the composer's microphone), so speaking starts at once |
| `voice.claudeStart` | The composer's microphone and the talk shortcut, when Claude writes it down |
| `voice.claudeWords` | The words so far, in the strip over the message box |
| `voice.claudeStop` | Done, ↩ or letting go of the talk shortcut |
| `voice.claudeCancel` | esc, or Cancel in the strip |
| `voice.transcribe` | The composer's microphone beside Send, and the talk shortcut (Settings › Voice) |
| `calls.start` | A DM's, channel's or room's header › the phone button: rings everyone in it (BLG-706, BLG-716) |
| `calls.join` | The incoming call card's Join, the floating card's Join, the call strip's Join on a call going on; the phone's Needs you › Answer on Mac |
| `calls.leave` | The call strip's red Leave, the sidebar's call pill and the floating card's Leave |
| `calls.decline` | The incoming call card's and the floating card's Decline; the phone's Needs you › Decline |
| `calls.set` | The call strip's Mute, Camera and Share buttons (and the window says it's still in the call every few seconds) |
| `calls.signal` | – sent by the call's window on its own: WebRTC setup for the others' windows |
| `calls.bridge` | – asked by the call's window for each line: a local port whose packets go through the friends' link, the path of last resort when no direct or relayed one works (BLG-1237) |
| `calls.ice` | – asked by the call's window as a call starts and before its TURN logins expire: relay servers for when a direct path fails (BLG-1232) |
| `calls.notes` | – sent by the call's window as you leave: your own words, written down on this Mac, for the others who were in it (BLG-715) |
| `calls.forgetNotes` | A call's notes box in the chat › ••• › Forget These Notes |
| `calls.list` | – the shared state's `network.calls` is what screens show; this answers the CLI and tests |
| `terminalImport.detect` | Settings › Terminal › Import from… (Ghostty, iTerm2, Terminal, Alacritty, kitty, WezTerm, Warp), and the welcome's “Coming from another terminal?” step |
| `workspaces.open` | ✓ |
| `workspaces.load` | Overview › Archived › Read Conversation (read-only, stays in the Overview) |
| `workspaces.refresh` | ✓ |
| `workspaces.newWorktree` | ✓ |
| `workspaces.newChat` | ✓ |
| `workspaces.startChat` | ✓ New chat composer: starts on the first message with the selected Act/Plan mode; its title is the message's first 40 characters |
| `workspaces.startWorktree` | ✓ (→ the new worktree's id; `plan`: its agent plans first; `tasks`: Advanced Planning, its conversation is a draft plan's home (the home composer's new worktree mode menu); `quiet`: the window stays put; `agent`: who works it, from the home composer's Create Worktree ▾ › Start with ▸ (BLG-506); `land`: Straight to main, both new-worktree boxes' When done (BLG-973); `copy`: a full copy, an instant copy or one with caches, both new-worktree boxes' Copy, shown where an instant copy can be made (BLG-1051, BLG-1066). The phone's Ask › a project › Worktree, with Plan first, since 1.5, and its agent chip (1.35); Your Mac's `start_worktree`) |
| `workspaces.branches` | New worktree › Based on popup (a Plastic project: the server's branches, the worked-on branch first) |
| `workspaces.takeOver` | work another device of yours asked for (BLG-1340), on the computer that runs it: its conversation's Take Over Here (BLG-1342) makes it this computer's own; on the phone, the conversation's Take Over Here (1.69) |
| `workspaces.fork` | ✓ (`copy`: an instant or a full copy, else the project's New worktrees setting; an instant fork keeps everything, BLG-1051). A Plastic task: a new task on a branch at its changeset, with its pending files |
| `workspaces.editPrompt` | Edit on your own message (hover, or right-click › Edit Message) › the message opens in place: Rewind Here or New Fork, then ↩. A Plastic task goes back to the message's changeset (what came after moves to an `-undone` branch) |
| `workspaces.continueInWorktree` | Work in a Project… › sheet: Task, Based on, Agent (BLG-506: one that can't resume the conversation starts fresh, handed it, and the sheet says so), Name: the chat gets a new worktree of that project and keeps its conversation. Mac: ⋯ › Work in a Project… › sheet: Project (the chat's own first), Task, Based on, Agent, Name (`project`) |
| `workspaces.archive` | ✓ a worktree that did nothing (no commit or changeset of its own, nothing uncommitted or pending, no pull request or review) loses its branch too, in git and on the Plastic server; the archived row and its sheet say so, and that Restore makes it again (B2-58). The phone's Archive step and the MCP tool `archive_worktree` follow the same rule |
| `workspaces.moveCheck` | ✓ a worktree's ⋯ › Continue On ▸ (a computer), and its Runs on chip with your next message, or a chat's place chip in its box: it waits for its agent's turn to end, and lists its threads, which go first |
| `workspaces.movePack` | ✓ a worktree's ⋯ › Continue On ▸ or Runs on chip, on the computer it's on (its branch pushed, or bundled over the link; changes not committed as a patch, its scratch folder, its agent's session, a chat's own files, its pictures and pastes, its steps) |
| `workspaces.moveChunk` | ✓ a worktree's ⋯ › Continue On ▸ (your app fetches it in pieces) |
| `workspaces.moveReceive` | ✓ a worktree's ⋯ › Continue On ▸, on the computer it goes to |
| `workspaces.copyPack` | ✓ another member's chat or worktree on a factory: its ⋯ › Copy to This Mac (its conversation, branch, changes and files; the original stays as it is) |
| `workspaces.moveLand` | ✓ a worktree's ⋯ › Continue On ▸: a worktree there on its branch with its conversation (the .env ask follows, as for any new one); its agent resumes its session, or gets the conversation replayed, and its threads are linked to it again. A Plastic task: its branch from the server; one with no branch (pending changes, Straight to P): its pending work from a shelve |
| `workspaces.moveDone` | ✓ a worktree's ⋯ › Continue On ▸: the old one archived with its threads once the new one is there, and Kept when files of it could not go (Continued on … in its details) |
| `workspaces.moveUndo` | ✓ a worktree's ⋯ › Continue On ▸: a new one whose move didn't finish is archived again |
| `workspaces.restore` | ✓ a branch the archive removed is made again where it started (`-2` when the name was taken; the branch button shows the new name); a Plastic changeset that is gone: the error says so, and Restore again starts from the newest (B2-58) |
| `workspaces.archivePlan` | ✓ the Archive dialog says how much space it frees. A Plastic task: it lists the files checked in on its branch first and the changesets not merged yet (B2-85) |
| `workspaces.deletePlan` | ✓ the Delete dialog says how many commits were never pushed or merged, and leads with Archive (the phone's Delete step says it too); the Overview's Delete for picked rows names each worktree that would lose some. A Plastic task: the changesets not merged, which stay on its branch while the task goes (B2-85) |
| `workspaces.deleteLoss` | ✓ each Delete dialog names the threads that would lose work, uncommitted files (an archived one's too) and commits pushed nowhere, or says that Beluga could not check one |
| `workspaces.leavePreview` | ✓ the Delete and Archive dialogs list what closes with it: servers (their ports open at a click), Docker containers, other processes and terminals |
| `workspaces.freeSpace` | ✓ Free Up Space on a worktree: clears its dependencies, builds and caches |
| `workspaces.setStay` | ✓ Keep / Stop Keeping on a row of the Worktrees page, and on your own row on a factory in the sidebar: Beluga never puts a kept one away by itself |
| `workspaces.lostFolders` | ✓ Worktrees page: the line under the list about folders that no project or chat knows (on a factory, admins) |
| `workspaces.removeLostFolders` | ✓ that line's Remove…, after it names them (each is checked again first) |
| `workspaces.takeTurn` | ✓ A task waiting for its turn in the main folder: the banner above its message box › Take It Now (BLG-1068) |
| `workspaces.giveTurnBack` | ✓ The task holding the main folder: the banner above its message box › Give It Back (BLG-1068) |
| `workspaces.fillIn` | ✓ Inspector › Copy › Bring Them In, on a code-only worktree: the folders it left out come in (BLG-1063); on a code-only Plastic task, the art comes in |
| `workspaces.remove` | ✓ also the Overview's picked rows (⌘-click, Shift-click or ⌘A, live or archived), deleted together after one question that names any unpushed commits (⌘⌫ or the bar's Delete…) |
| `workspaces.commit` | ✓ |
| `workspaces.merge` | ✓ the merge sheet (Squash and Merge into main…). With `push`: the branch control's Squash, Merge and Push to origin/main…, the same sheet as its confirmation, then Push main (never forced). The phone doesn't offer the push one yet. A Plastic-mode task: `cm merge … --to` on the Plastic server, then the main folder updates |
| `workspaces.land` | ✓ Straight to main (BLG-973): the branch control's Land on main Now (a worktree that goes straight to main, with work waiting); for a Plastic task in pending changes mode, Put in the Main Folder; the phone's branch step `land`. A Plastic task with a branch: what is pending is checked in, then its branch merges on the server (an external agent: `plastic_land`) |
| `workspaces.checkInPending` | ✓ a Plastic task in pending changes mode: the branch control's Check In… (asks the comment; it opens with your own unsent text, else the agent's message from `set_checkin_message`, else the task's name, with Use the Agent’s Message when the agent's is newer; a check-in clears it), which checks in from the main folder the files the task put there; the phone's branch step `checkin_pending` (the comment is the draft its hint shows, else the task's name); an external agent: `plastic_checkin` on that task — see [plastic.md](plastic.md#pending-changes-mode) |
| `workspaces.setCheckInDraft` | ✓ Check In… keeps what you typed when you close it without checking in (Cancel), and before it checks in; the phone and an external agent don't edit it |
| `workspaces.setLandOnBase` | ✓ the branch control's Straight to main (last in its menu, a worktree with work and no PR) and Stay on Its Branch (Work on a Branch for a git worktree made Straight to main, which has no branch until then: B2-164; and for a Plastic Straight to P task, its pending work along: B22-102; refused while its agent is in a turn); the phone's branch steps `land_on` / `land_off` |
| `workspaces.prepareRemoval` | ✓ |
| `workspaces.applyEnvBack` | ✓ (and Copy to Main Folder on a worktree's env bar; Archive/Delete's “Also remove … there” takes removed keys out too) |
| `workspaces.keepEnvHere` | ✓ a worktree's env bar ••• › Keep in This Worktree Only (project page, worktree) |
| `workspaces.saveEnvInBeluga` | ✓ Save in Beluga on a worktree's env bar, and Archive/Delete's “Save them in Beluga” |
| `workspaces.checkEnv` | ✓ when a project's page or a worktree opens |
| `workspaces.ports` | – the ports a worktree's servers listen on, for forwarding a computer's to this Mac (the Ports tab is BLG-802) |
| `workspaces.askClaudeToReview` | ✓ |
| `workspaces.askClaudeToMerge` | ✓ a Plastic task merges by itself when the agent's turn ends; the MCP tool `merge_worktree` with `handleConflicts` does the same, and with `force` also for uncommitted files in the main folder that the merge would overwrite (kept); on Plastic, `force` starts an agent's update of a main folder that couldn't follow the merge for its own changed files |
| `workspaces.binarySides` | Resolve Conflicts… on a Plastic task: each file that isn't text and changed on both sides, each evil twin and each divergent move (B22-95) shows both sides (size, date, or where each moved it) with **Keep the task's** and **Keep the branch's**; the picks go with `workspaces.askClaudeToMerge`. Not on the phone for a task (it says to pick on the computer, B22-73); a plan's binary files are picked from its Needs You card (`plans.pass` / `plans.mergeLocal`, B22-90) |
| `workspaces.finish` | ✓ the branch control's lead step when Project Settings › When a plan is ready is Move its tasks (Move Task to In Review/Done) or Ask the agent (Ask Your Agent to Finish…); Merge into main here makes Merge into main Here… lead instead of Create PR; the phone's branch step `finish` |
| `workspaces.fixFailedStep` | ✓ A branch step that didn't go (BLG-1428): the alert says what it said, and Fix with Your Agent asks the worktree's agent in its chat (Push main and Update main go to a sync chat, `git.askClaude`). Mac only: the phone's branch steps answer in words |
| `workspaces.compact` | ✓ |
| `workspaces.openInFinder` | ✓ |
| `workspaces.setGroup` | ✓ |
| `workspaces.renameGroup` | ✓ (group row › Rename) |
| `workspaces.rename` | ✓ (chat or worktree row context menu › Rename…; inline edit, Enter or clicking away saves, Escape cancels; a worktree’s own branch takes the name unless it’s pushed, and a name with a / is that exact branch) |
| `workspaces.regenerateTitle` | ✓ (chat row context menu › Regenerate title; uses recent chat content, keeps the agent session, and protects the result as a manual name; errors leave the old title) |
| `workspaces.ungroup` | ✓ (group row › Ungroup / Delete Group) |
| `workspaces.arrange` | drag projects and groups in the sidebar, Move Up / Move Down (⌃⌘↑/↓), Move to Group ▸ |
| `workspaces.newGroup` | Projects + › New Group, right-click › New Group, Move to Group ▸ New Group… |
| `workspaces.showProject` | Hidden Projects in the sidebar, Settings › Workspaces, the Add Projects sheet's Show |
| `workspaces.hideProject` | ✓ |
| `workspaces.cleanAgentWorktrees` | ✓ |
| `workspaces.otherOrigins` | who made each worktree made outside Beluga (picks the right conversation; never shown as a tool's name) |
| `workspaces.otherActivity` | worktrees made outside Beluga listed after a project's own, most recently active first (5, then Show N more) |
| `workspaces.worktreeInfo` | the page a worktree from another tool shows when it has no conversation (or About This Worktree) |
| `workspaces.showConversation` | that page › Earlier conversations › Show |
| `workspaces.outsideConversations` | Settings › General › Other AI apps › Import…: one list of Claude Code's, Codex's and Gemini CLI's (the project's folder and the folders inside it; Choose Another Folder…) |
| `workspaces.importOutside` | no Mac control since BLG-1597 (imports come in as chats); kept for external agents and older Macs |
| `workspaces.exportConversations` | that sheet › Add Export File… (its chats join the list) |
| `workspaces.importChat` | that sheet › Bring In as a Chat (one brought in already: Open Its Chat) |
| `workspaces.importAll` | that sheet › Bring In All (each conversation as a chat of the project) |
| `workspaces.removeOther` | that page › Remove Worktree… (asks first; keeps the branch) |
| `workspaces.staleOthers` | a project's Clean Up Worktrees… (its right-click menu and its home) |
| `workspaces.cleanUpOthers` | Clean Up Worktrees… › Remove (only what you ticked; branches kept) |
| `workspaces.addProject` | ✓ |
| `workspaces.removeProject` | a project's ⋯ / right-click menu › Delete Project… (out of Beluga; its folder goes to the Trash only if ticked) |
| `workspaces.addFolder` | ✓ |
| `workspaces.selectFile` | ✓ |
| `workspaces.diffAhead` | ✓ (no surface of its own) the changed file under the pointer in Changes: its diff worked out ahead, so the click shows it at once (BLG-853) |
| `workspaces.review` | the right panel's Changes tab (loads and refreshes the changes while you stay in the chat) |
| `workbench.run` | ✓ |
| `workbench.stopRun` | ✓ |
| `workbench.runSetup` | ✓ |
| `workbench.setupLog` | ✓ the worktree's Setup row in the Inspector expands to its whole log (BLG-1457) |
| `workbench.setScript` | ✓ |
| `workbench.shareScripts` | ✓ |
| `workbench.setModel` | ✓ (the composer's agent picker: a model of the same runtime, for this conversation or new ones; the phone's picker since 1.32) |
| `workbench.setEffort` | ✓ (the composer's agent picker: Thinking, Auto to Max, for this conversation or new ones) |
| `workbench.setAgent` | ✓ (the agent picker's other runtimes, grouped Claude › Codex › Local model; a runtime this Mac doesn't run is greyed with why; the phone's picker since 1.32) |
| `workbench.createPr` | ✓ |
| `workbench.quickPr` | ✓ the toolbar's Create PR (and Create Draft PR under its chevron; in a fork, Create PR on the original too: pushed to the fork, opened on the repository it was forked from; on someone's fork's pull request that can't be pushed to, Open Your Own PR), the Changes panel's Create PR. On a project kept on Plastic: greyed, “Needs a project on GitHub” (`extraWhy`, docs/plastic.md › Limits) |
| `workbench.mergeToBase` | ✓ a GitHub trouble card's Try Again after a merge into the base, and the external agents' `pr_merge_to_base` tool. The branch control's chevron no longer lists it (BLG-1234): its one Squash and Merge into main… makes one commit on main in the main folder and pushes nothing; the branch control then leads with the half that's missing (Push main to origin, or Update main on This Mac) |
| `workbench.gitFix` | ✓ the GitHub trouble card that a failed Create PR, Merge or Update Branch opens (Push over HTTPS, Log In to GitHub, Install GitHub CLI, the SSH steps under •••) |
| `workbench.signInClaude` | ✓ Sign In on a failed Claude card that says Claude Code isn’t signed in or its sign-in expired: a menu of a Claude subscription, an Anthropic Console account (runs `claude auth login --claudeai` or `--console` in a shell, then Claude continues) or a 3rd-party platform (opens its setup page) |
| `workbench.fixChecks` | ✓ the toolbar's branch state › Fix Checks… (the PR's checks failed and nothing still runs); while they run it says Checks running, calm, with Fix Checks… under its chevron |
| `workbench.resolvePrConflicts` | ✓ Resolve Conflicts… (the toolbar's branch state "Conflicts with main", folded "Resolve Conflicts"; PR sheet, the PR strip above the chat) when GitHub says the PR conflicts (never while GitHub is still working it out) |
| `workbench.continueAfterMerge` | ✓ Continue After Merge… (⋯, PR sheet, the PR strip) once the PR merged; the chat then shows a divider where that PR ends (the phone shows its words). A merge itself (Merge, Merge When Ready, on GitHub or anywhere else, Merge into its base, into the main folder) draws its own line in the chat as it's seen, “Above was merged into main in PR #N”, also on the phone; one that merged while Beluga was closed shows on the next start if nothing was said there since |
| `workbench.openPr` | ✓ |
| `workbench.refreshPrs` | ✓ |
| `workbench.mergePr` | ✓ the PR sheet › Merge on GitHub (squash, merge or rebase; Merge When Checks Pass; Merge Now, Skipping Checks), also in the PR strip above the chat. With commits here the PR doesn't have it's Push and Merge: the daemon pushes them first and merges only the head that has them (BLG-840), on the Mac and the phone alike |
| `workbench.prStep` | ✓ the toolbar's branch state › Update Branch (the PR is behind its base), Mark Ready for Review (a draft) |
| `workbench.pushPr` | ✓ the toolbar's branch state "N commits not on PR #n" › Push N Commits to PR #n: the worktree has commits its open PR doesn't, so merging would leave them out and GitHub's checks and conflicts are for an older commit (its menu: Push and Merge When Ready; the sidebar row's ↑N chip says the same; phone: the branch band's Push). Someone's fork's pull request goes to the fork's branch when its author lets maintainers edit it; otherwise the step is Open Your Own PR |
| `workbench.rerunChecks` | ✓ the toolbar's branch state "Checks failed" › its chevron › Re-run Failed Checks (`gh run rerun --failed`, for a flaky test; phone: the branch band's ••• too) |
| `workbench.prConversation` | ✓ the PR page (the PR strip's comments count, or the PR sheet's Comments): comments, reviews and threads on lines with their code; a `beluga-pr-comments` block in chat shows them read-only (phone: not yet) |
| `workbench.prPost` | ✓ the PR page: Reply in a thread, Resolve / Reopen, and a comment on the PR |
| `workbench.addressPrComments` | ✓ the PR page: Ask Claude (one thread) and Address All With Claude |
| `workbench.excerpt` | ✓ a `beluga-code` block in chat draws those lines of the worktree, highlighted; its path goes to the file at that line |
| `workbench.openCode` | ✓ Open in Editor on a `beluga-code` block or a PR thread (Cursor, VS Code or Zed at the line, else the default app) |
| `workbench.cancelMergeWhenReady` | ✓ the toolbar's branch state › Cancel Auto-Merge (while Merge When Ready waits) |
| `workbench.editPrPrompt` | ✓ |
| `workbench.resetPrPrompt` | ✓ |
| `workbench.editPrompt` | ✓ Settings › Agent › Prompts: Edit… on each prompt (a stale copy opens with the new built-in text beside it) |
| `workbench.resetPrompt` | ✓ Settings › Agent › Prompts: Reset on a customized prompt |
| `workbench.measureDisk` | ✓ |
| `workbench.checkAgents` | ✓ Check Again on onboarding's Your agents step and in Settings › Agent › Your agents; Look Again under OpenCode's models in the agent picker, after adding a provider |
| `workbench.agentSignIn` | ✓ Sign In beside an agent that isn't signed in (onboarding, Settings › Agent); Add a provider under OpenCode's models in the agent picker (DeepSeek, Kimi…) |
| `workbench.search` | ✓ |
| `workbench.openHit` | ✓ |
| `terminals.shell` | ✓ |
| `terminals.global` | ✓ |
| `terminals.close` | ✓ |
| `terminals.restart` | ✓ the terminal's "started before your variables changed · Restart" |
| `terminals.rename` | ✓ double-click a shell tab, or right-click › Rename… (Return saves, Escape cancels, empty resets) |
| `agentTerm.open` | ✓ with Settings › Terminal › Advanced on: the Chat · Terminal · Both switch in a worktree's or chat's header (or ⇧⌘T): the agent's own terminal app on the same conversation (BLG-534) |
| `agentTerm.takeOver` | ✓ Take over on the chat's “The terminal is driving” banner; closing the terminal (phone: Take over on the conversation's banner) |
| `agentTerm.visual` | ✓ a graph or view link in the terminal, or ⌘↩ for the newest: opens it in the panel beside the terminal (BLG-535) |
| `env.get` | ✓ Settings › Environment (yours), and a project's Settings › Environment tab (••• › Environment…, the project page's pill and Environment section, Settings › Environment's project list) (values only go to the screen that asks) |
| `env.set` | ✓ Settings › Environment, and a project's Settings › Environment tab |
| `env.importDotenv` | ✓ a project's Environment › Keep a Copy in Beluga |
| `env.newKeysBack` | ✓ a project's Settings › Worktrees tab › New keys go to the main folder |
| `env.worktree` | ✓ a worktree's ••• › Environment… (and its row in the project's Settings › Worktrees tab and Environment section): its own variables, with what it gets from below greyed (BLG-924) |
| `env.setWorktree` | ✓ a worktree's ••• › Environment… |
| `env.carryWorktree` | ✓ Archive/Delete a worktree with variables of its own: “Carry its variables to the project” (on); Merge: “Keep for the project” |
| `env.pastedKeys` | ✓ paste text with an API key into the chat box: the key card above it |
| `env.keepPasted` | ✓ the key card's Keep It Safe, and Keep as Key on a word picked in the chat box (BLG-977) |
| `env.notAKey` | ✓ the key card's Not a Key on a token that only looks like a key, and its Undo (BLG-977) |
| `env.overview` | ✓ the project page's Environment section: names and counts, never a value (BLG-926) |
| `env.addToExample` | ✓ a project's Environment tab and Environment section, when worktrees don't keep it in step: Add to .env.example / Create .env.example (placeholders, never values; BLG-925) |
| `env.exampleSync` | ✓ a project's Settings › Worktrees tab › Keep .env.example in step |
| `env.endpoints` | ✓ Settings › Claude › Local models |
| `env.saveEndpoint` | ✓ Settings › Claude › Local models › Add Endpoint / Save |
| `env.removeEndpoint` | ✓ Settings › Claude › Local models › Remove |
| `env.checkEndpoints` | ✓ Settings › Claude › Local models › Check Again |
| `env.testDatabase` | ✓ Settings › Environment › Database (Test Connection), shown where the variables point at a database |
| `env.claudeDotenv` | ✓ Settings › Environment › Your agent (and the Always on a .env or credential-command approval) |
| `attachments.add` | ✓ |
| `attachments.addFile` | ✓ a pasted path of an image becomes a waiting thumbnail |
| `attachments.addText` | ✓ a very long paste waits as a file chip and goes as its first lines and the file (BLG-988) |
| `attachments.reattach` | ✓ a queued message pulled back to edit gets its images back as thumbnails |
| `attachments.expand` | ✓ |
| `attachments.read` | ✓ images shown in messages |
| `attachments.open` | ✓ image full size › Open (in Preview) |
| `daemon.stop` | ✓ |
| `local.listDirs` | ✓ |
| `local.browse` | ✓ in a browser the web port served: the folder picker (Add Project › Choose Folders…, New Project › Change…, Share a Folder, Settings › People & access › Add Folder…; `dialogs/FolderBrowser.tsx`); in the app on Windows too, where its path bar lists the places to jump to: Home, Documents and every disk |
| `local.openFolder` | ✓ |
| `local.statFiles` | ✓ ⌘V of file paths attaches the files (⌘⇧V keeps the words) |
| `projects.add` | ✓ Add projects sheet, Choose Folders…, drop folders on the sidebar. A Plastic SCM workspace with no git is added with Plastic tasks (no git); its row says how tasks will work — see [plastic.md](plastic.md) |
| `projects.setPlanDone` | ✓ Project Settings › General: When a Plan Is Ready, saved to beluga.json |
| `projects.setNaming` | ✓ Project Settings › General: Branch prefix, Worktree names, PR titles and Task worktree names, yours or “Save to beluga.json” (BLG-1033, BLG-1230) |
| `projects.copyChoice` | ✓ Project Settings › General: New worktrees, the sentence under it (what Automatic does here and why) and the new-worktree box's Instant copy chip (BLG-1051) |
| `projects.devDriveChat` | ✓ Set Up a Dev Drive… › Do It with Your PC: a new Your PC chat that makes the Dev Drive and moves the project with you, step by step (BLG-1069) |
| `projects.devDrivePlan` | ✓ Set Up a Dev Drive…: what Beluga would do on this computer (make one: on which drive, which letter, how big; use the one there is; or why it can’t) |
| `projects.makeDevDrive` | ✓ Set Up a Dev Drive… › Make a Dev Drive: Windows asks for an administrator’s approval once; declined, nothing is changed and the sheet says so |
| `projects.moveToDevDrive` | ✓ Set Up a Dev Drive… › Move *project* to *E:*: copied, checked, a link left at its old place, the old copy to the Recycle Bin (kept when too big for it or changed meanwhile); held while an agent works in the main folder or in a git worktree of it, or a program has the folder open: the sheet names them and Stop Them and Move stops the agents, closes the programs and moves |
| `projects.openDevDrive` | ✓ Project Settings › New worktrees, on Windows 11 when a Dev Drive would make instant copies: Set Up a Dev Drive… › Open Windows Settings opens Windows Settings › Disks & volumes (BLG-1062) |
| `projects.setCopy` | ✓ Project Settings › General: New worktrees, Automatic, Full copy, Instant copy or Instant copy with caches, yours or “Save to beluga.json” (BLG-1051, BLG-1066) |
| `projects.plasticToAdd` | ✓ Add projects: a Plastic folder's row says Getting ready… while it's added — see [plastic.md](plastic.md) |
| `projects.setTasksUse` | ✓ Project Settings › General: Tasks use, Plastic or Git worktrees (Plastic projects only) — see [plastic.md](plastic.md) |
| `projects.plasticBranches` | ✓ Add projects: a Plastic folder's row asks which branch its tasks work on before it's added (Current branch, or one from the server) — see [plastic.md](plastic.md) |
| `projects.keep` | ✓ A scratch project's ⋯ › Keep This Project (its row says Scratch until then): it moves to your projects folder |
| `projects.publishPrivate` | ✓ After Keep This Project, when it has no remote: the question "Make a private GitHub repository and push it?" › Make It (gh repo create --private) |
| `projects.setWorkedOn` | ✓ Project Settings › General: Worked on branch, and the Add projects row's ••• (Plastic projects only) — see [plastic.md](plastic.md) |
| `projects.setWhenDone` | ✓ Project Settings › General: When done, Same as Settings, On its branch or Straight to main (yours only); a pick in the New Worktree page's When done is saved here too. Unset: Settings › Workspaces › When done (`session.setPrefs` `whenDone`). Used by every new worktree that comes with no pick: a chat moving into a worktree (its line says Straight to main), a board task started without one (not a plan's), a thread (`shared/when-done.ts`). An external agent: `project_set_when_done`, with a card at every level |
| `projects.setPendingChanges` | ✓ Project Settings › General: A task's work (Its own branch, or Pending changes; Plastic projects only) — see [plastic.md](plastic.md#pending-changes-mode) |
| `projects.origin` | ✓ new work sent to one of your computers: its project found there by origin, or cloned from it (BLG-788); a Plastic project answers its identity (`plastic:<rep>`) |
| `projects.addFolder` | ✓ (a dropped folder of projects is watched) |
| `projects.initGit` | ✓ Add projects sheet: a plain folder’s row offers Set Up Git; a Plastic workspace (no cm, or by choice) gets git kept in Beluga's folder |
| `projects.suggest` | ✓ "On this Mac" in the Add projects sheet |
| `projects.create` | ✓ Add projects sheet › Start new, New Project… in the Projects + menu and the palette |
| `projects.clone` | ✓ Add projects sheet › Clone, Clone from Git… in the Projects + menu, Clone a project… in the palette: paste a git address (https or ssh); a repository you have already opens instead |
| `projects.myRepos` | ✓ Add projects sheet › Clone: "Your repositories" from GitHub (gh's sign-in), filter and pick one; ones you have already say Here |
| `projects.newHome` | ✓ the location a new project goes in, in Add projects › Start new |
| `projects.icon` | ✓ project icons in the sidebar |
| `projects.iconAt` | ✓ icons of suggested folders |
| `projects.setIcon` | ✓ right-click a project › Change Icon… |
| `account.status` | ✓ Settings › Account (who you are, the accounts on this computer) and the signed-out screen |
| `account.save` | ✓ Settings › Account › Save My Account… (the no-password words, an optional passphrase with its strength, then the Save panel); Sign Out… › Save My Account First… |
| `account.signOut` | ✓ Settings › Account › ••• › Sign Out… (what leaves the window, what stays on this computer, Save My Account First… when no file was ever saved) |
| `account.signIn` | ✓ the signed-out screen: an account’s Sign In, Sign In with a File… (the passphrase asked for when the file is locked); first run: I Have an Account File |
| `account.switch` | ✓ Settings › Account › Accounts on this computer › Switch |
| `account.forget` | ✓ Settings › Account › ••• › Forget This Account…, and each other account’s ••• |
| `account.startNew` | ✓ the signed-out screen › Start a New Account |
| `account.startToJoin` | ✓ the signed-out screen › I Already Use Beluga, then the same join as the welcome's (BLG-1402) |
| `network.setEnabled` | ✓ the Friends card’s Turn On, Settings › People & access › Talk with friends directly (starts and stops live) |
| `network.status` | ✓ the network is on (the Friends card, Settings › People & access) |
| `network.friends.list` | ✓ sidebar Friends, the one people list (presence dots, notes, unread, relayed link; a friend in your room also shows their agent on and Following there) |
| `network.friends.addFromRoom` | ✓ sidebar Friends › Not friends yet › Add as friend (people in your room who aren't friends; never guests); the room card's Add as Friend; after joining a room by link, “Add <host> as a friend?” |
| `network.friends.answerOffer` | ✓ sidebar Friends › “kay wants to add you as a friend” › Accept / Not Now (right-click); the phone: a NeedsYou item with Accept / Not now |
| `network.friends.ask` | ✓ a non-friend's profile card (a channel's members, names in chats) › Add Friend (BLG-1041); a channel's member list › someone's ••• › Add Friend, which waits until you're both online when they're offline (BLG-1080); the room card's Add as Friend goes the room's way |
| `network.friends.search` | ✓ Add a Friend sheet › Find Friends of Friends (type two letters or more, BLG-1042) |
| `network.friends.askThrough` | ✓ Add a Friend sheet › Find Friends of Friends › a person › Add Friend (passed on by your mutual friend) |
| `network.friends.invite` | ✓ Add a Friend sheet › Create Invitation (code, link, QR, expiry) |
| `network.friends.accept` | ✓ Add a Friend sheet › Have a code or link? (pasted from the clipboard; `beluga://add…` links open it) |
| `network.friends.cancelInvite` | ✓ Add a Friend sheet › Cancel Invitation; replacing a group link |
| `network.friends.remove` | ✓ right-click a friend › Remove… (alert); the conversation’s ⋯ |
| `network.friends.olderChats` | ✓ the conversation’s ⋯ › Merge an Older Chat… (the list in its sheet) |
| `network.friends.mergeChat` | ✓ the conversation’s ⋯ › Merge an Older Chat… › Merge (one confirm sheet) |
| `network.friends.holdUpdates` | ✓ the conversation’s ⋯ › Keep Updates for Their Computers (a switch) |
| `network.dm.send` | ✓ the conversation’s message box; Send Again on an undelivered one |
| `network.dm.history` | ✓ Show Earlier Messages |
| `network.groups.list` | ✓ sidebar Groups (unread, join requests) |
| `network.groups.create` | ✓ New Group sheet (name, friends with checkboxes) |
| `network.groups.send` | ✓ the group’s message box |
| `network.groups.history` | ✓ Show Earlier Messages |
| `network.groups.addMember` | ✓ Add People… sheet; right-click a friend › Add to Group ▸ |
| `network.groups.removeMember` | ✓ group info › a member’s menu › Remove… (alert) |
| `network.groups.setAdmin` | ✓ group info › a member’s menu › Make Admin / Remove as Admin |
| `network.groups.leave` | ✓ Leave Group… (alert) from the sidebar, the header ⋯ or the group info |
| `network.groups.delete` | ✓ Delete Channel… (alert) for a channel you've left: the ⋯ menus, the group info, the read-only banner, or ticked in the Leave alert |
| `network.groups.rename` | ✓ rename in place in the group info, or the sidebar (double-click, Rename…) |
| `network.groups.invite` | ✓ group info › Invite with a Link (Approve Each Request / Anyone with the Link), Copy Invite Link |
| `network.groups.join` | ✓ Join a Group sheet (`beluga://join#…` links) |
| `network.groups.approve` | ✓ group info › Asking to Join › Approve |
| `network.groups.decline` | ✓ group info › Asking to Join › Decline |
| `network.presence.set` | ✓ your status (sidebar footer, menu bar, palette), Away when idle |
| `network.presence.get` | ✓ the shared state’s `network.self` (no call needed) |
| `network.presence.used` | ✓ Away when idle: the app says how long this Mac was idle, the core decides for all your computers |
| `network.avatar.set` | ✓ Settings › General, your picture beside your name |
| `network.avatar.get` | ✓ every avatar (chats, headers, tasks, team), cached as data URLs |
| `network.read` | ✓ opening a conversation reads it (the `conversation` view is shown); Mark as Read on a group |
| `network.messages.delete` | ✓ a direct message's right-click menu › Delete… (yours: Delete for them too) |
| `network.messages.edit` | ✓ your direct message's right-click menu › Edit (in place: Return saves, Esc cancels) |
| `network.messages.react` | ✓ hover a message › the smiley-plus button: your six quick reactions, or More for every emoji (search, categories); click a chip under a message to add or take back yours |
| `network.clear` | ✓ a direct conversation's ⋯ menu › Clear Chat… |
| `network.post` | ✓ a conversation's message box: words, files waiting in the box, and the Ask Your Agent menu (yours, everyone's, one person's); Send Again on an undelivered one |
| `network.files.add` | ✓ the paper clip (Open panel), files dropped anywhere on a conversation |
| `network.files.addData` | ✓ files and pictures pasted into the message box (and picked in a browser) |
| `network.files.download` | ✓ a file card's Download (files up to 50 MB come by themselves); Try Again on one that didn't come |
| `network.files.cancel` | ✓ a file card's × while it comes; right-click › Stop Downloading |
| `network.files.open` | ✓ click a file card or a picture; right-click › Open |
| `network.files.reveal` | ✓ a file card's folder button; right-click › Show in Finder |
| `network.files.saveTo` | ✓ right-click a file › Save As… (the Save panel) |
| `network.files.preview` | ✓ pictures shown in the chat |
| `stripe.connect` | ✓ Connect Earnings… (a project's right-click and ⋯ menus, the Overview's hint and Earnings card), then Connect Stripe in the sheet: it checks the key with Stripe and shows the account |
| `stripe.disconnect` | ✓ the Earnings sheet › Stripe › Disconnect |
| `stripe.refresh` | ✓ Refresh in the sheet and the Overview's Earnings card (the daemon also looks for new payments every 10 minutes by itself) |
| `slack.manifest` | Mac only (nothing on the phone): Settings › Slack › Create the Slack App (opens Slack's new-app page with Beluga's manifest filled in) and Copy Manifest |
| `slack.setup` | Mac only: Settings › Slack › the two token fields › Connect (it checks both tokens with Slack; they stay in ~/.beluga/slack.json) |
| `slack.connectLink` | Mac only: a `beluga://slack/connect` link from the bot in Slack opens Settings › Slack, which then asks you to confirm; or paste one there |
| `slack.answerLink` | Mac only: Settings › Slack › the Connect card (who sent the link, the workspace, you in it) › Connect or Not Now |
| `slack.disconnect` | Mac only: Settings › Slack › Disconnect |
| `slack.setProjects` | Mac only: Settings › Slack › Where mentions go (the default project, and a project per channel) |
| `slack.pause` | Mac only: Settings › Slack › Connected › Mentions (on, paused for an hour, until tomorrow, or until you turn it back on) |
| `slack.channels` | Mac only: Settings › Slack › Where mentions go lists the channels Beluga is in |
| `slack.setReplies` | Mac only: a chat started from Slack › right-click its row in the sidebar › Replies to Slack (on or off; the reactions on the ask go on either way) |
| `slack.endSummary` | Mac only: the switch **Send a summary to #channel** in every Merge, Archive and Delete dialog of a chat started from Slack. Ordered from a chat, the same question is a card there (and on the phone) |
| `slack.setRunMentionsOn` | Where a Slack mention of you runs: your computers, a factory, or ask each time. Not built yet (BLG-1521) |
| `factory.list` | The factories you are in (none: the app shows nothing new). Live: your Beluga keeps one link per factory and the factory pushes each change on it (BLG-1640), so the Mac (sidebar, Factories, People) and the phone (Work › the factory) show it at once with no ask and no poll; the phone's own factory actions show at once and go back when refused (BLG-1678). The demo answers after `factory.join` with its code (BLG-1521) |
| `factory.join` | Join a factory with its link (`beluga://factory#…` or `beluga-pre://factory#…`) or 12-character code. The demo joins build-box. Mac: Join a Factory (packages/mac/src/factory/join/JoinFactory.tsx), waiting for an admin by itself. Phone: Join a Factory (packages/companion/app/join.tsx), through its Mac (BLG-1665, BLG-1682) |
| `factory.leave` | Leave a factory. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.invite` | A new invite (admins): link, code, expiry. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.requests.approve` | Let someone in who asked to join (admins). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.requests.decline` | Turn down someone who asked to join (admins). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.members.setRole` | Make a member an admin or a member (admins; one admin stays). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.members.remove` | Remove a member (admins). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.rename` | Rename a factory (admins). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.setIcon` | A factory's icon (admins). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.repair` | ✓ Settings › Your Computers › a factory that's offline › Repair Over SSH… (admins): one ssh command in a terminal in the sheet puts back the version an interrupted update left aside and starts Beluga there |
| `factory.connect` | ✓ A factory that can't be reached › the strip above the message box, or Settings › Your Computers › the factory: Turn On Tailscale, Log In, Open Tailscale or Try Again, by why it can't. The phone says why (Work › the factory) and has no button |
| `factory.update` | Update Beluga on the factory (admins). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.access.set` | An item's access: People can see it, People can edit it (kept as open, claimed or private), and whom its owner lets in. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.knock` | Knock on a claimed or private item. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.knock.answer` | The owner lets a knock in, or not: Allow / Not Now on the knock's Needs You card (bell, phone) and the item's knock strip (BLG-1521, BLG-1543) |
| `factory.claim` | Take It on a board task (or an item): others see it and Knock. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.release` | Give Back: a task is free again, an item open again. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.signIn.start` | Your own sign-in on the factory: start it. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.signIn.paste` | Your own sign-in on the factory: paste its code. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.signIn.remove` | Your own sign-in on the factory: remove it. ✓ Sign Out… on a signed-in row (with a confirm) in Settings › Your Computers › the factory › My Sign-Ins There, and in the model selector's My Sign-Ins sheet (packages/mac/src/factory/join/JoinFactory.tsx SignInRows). Mac only, as signing in there is (src/companion/coverage.ts) |
| `factory.github.signIn` | Your own GitHub sign-in on the factory: gh's device sign-in, its link and code to your app. Settings › Your Computers › the factory › Accounts, and above a chat whose push needed it (BLG-1746) |
| `factory.github.signOut` | Your own GitHub sign-in on the factory: remove it, in its Accounts (BLG-1746) |
| `factory.git.identity` | Your git name and email on the factory, on every commit of your work there: asked once, and in its Accounts (BLG-1746) |
| `factory.runners.add` | A factory runner (admins): its subscription, a key or a local model. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.runners.remove` | Remove a factory runner (admins): the x on a local model or GitHub; Sign Out… (with a confirm) on the factory's own Claude or Codex, which runs its provider's logout there, in Settings › Your Computers › the factory and its Own Sign-Ins and Models sheet (packages/mac/src/factory/page/own-sign-out.tsx). Mac only |
| `factory.queue.list` | The factory's queue. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.queue.move` | Move a queued item. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.queue.cancel` | Cancel a queued item. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.queue.limits` | How much the factory runs at once, and per member (admins). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.unattended.set` | An item runs unattended overnight (and opens a draft pull request when it ends): the Unattended switch on a factory item (packages/mac/src/factory/item/night.tsx); on the phone, Work › the factory › your item's ••• › Run Unattended, and New Task's Unattended (BLG-1541, BLG-1543) |
| `factory.takeOver` | Continue a factory item here with another account (the model selector's groups), keeping its conversation: Take Over on a factory item (packages/mac/src/factory/item/take-over.tsx); on the phone, Work › the factory › an ended item's ••• › Continue Here With… (BLG-1541, BLG-1543) |
| `factory.item.ending` | How an unattended factory item ended (Done, Stuck, Waiting for you), its notes and pull request: the Unattended line on the item and an agent's factory_item_ending tool (BLG-1541) |
| `factory.upkeep.set` | How a factory looks after itself (admins): cleanup days, backup folder, free disk, automatic updates: Upkeep in the factory's pane, Settings › Your Computers › the factory (packages/mac/src/factory/page/upkeep.tsx) (BLG-1542) |
| `factory.setup.status` | A factory's Set Up checklist (tools, sign-ins, models, projects with variable names, history): Set Up in the factory's pane, Settings › Your Computers › the factory (packages/mac/src/factory/page/setup.tsx), read-only for members; an admin's agent's factory_setup_status (BLG-1557) |
| `factory.setup.install` | Install a tool of the fixed list on the factory (admins): Install on the Set Up page; factory_install (BLG-1557); its desktop with Set Up Desktop on the factory's page, Mac only (BLG-1664) |
| `factory.setup.addProject` | Add a project to the factory by its git URL (admins): Add Project on the Set Up page; factory_add_project (BLG-1557) |
| `factory.setup.setVariable` | A project's variable on the factory (admins), its value typed into the Set Up page's secret field, never shown again (BLG-1557) |
| `factory.setup.importEnv` | A whole .env pasted for a project on the factory (admins): Paste a .env in a project on the Set Up page; names shown, values never (BLG-1574) |
| `factory.drop.set` | The admins' switch, Let Members Keep a Mailbox for Outside Friends: the Upkeep sheet's Mailbox section (packages/mac/src/factory/page/mailbox-admin.tsx) (BLG-1577) |
| `factory.drop.mine` | A member's own switch, Keep My Messages on the factory While I'm Offline: Settings › Your Computers › the factory › Mailbox (packages/mac/src/factory/page/mailbox.tsx); off takes what's there first (BLG-1577) |
| `factory.drop.newAddress` | New Address for the mailbox for outside friends (admins): the Upkeep sheet's Mailbox section (BLG-1577) |
| `factory.runThere` | Run my worktree's command on the factory. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.pickUp` | Continue Here on a Ready to pick up card (bell, phone): your work the factory ran while you were away moves to this computer with Continue On (BLG-1617) |
| `factory.task.doHere` | Do a board task on the factory. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.follow` | Follow a factory's sentinel. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.unfollow` | Stop following a factory's sentinel. Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.sorting.set` | Your Sidebar categories settings, told to each factory you're in by your own Beluga: your chats there settle and archive as you chose, other members' as they chose. No button: Settings › Sidebar categories is it |
| `factory.startChat` | A new chat on the factory with your first message, as you: the phone's Join a Factory ends with it (Start Something There, packages/companion/app/join.tsx). The Mac starts one with Runs on set to the factory instead (BLG-1682) |
| `factory.chats.list` | The factory's chats you may see, for your own agent's `list_chats` (no control: the Factories section is where you see them) |
| `factory.chats.read` | A page of one, for your own agent's `read_chat` (no control) |
| `factory.chats.search` | What was said in them, for your own agent's `search_chats` (no control) |
| `factory.chats.send` | A message from your own agent to one you may write in (`send_to_chat`; no control: you write in the chat itself). The chat shows a From card, as for a message from another of your chats |
| `factory.chats.wait` | What became of that message, for your own agent's `wait_for_chat` (no control) |
| `factory.slack.connect` | The team's Slack app runs on the factory (admins). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.slack.disconnect` | The team's Slack app stops on the factory (admins). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.slack.take` | A Slack mention handed to the factory (Slack ids only). Not built yet: answers that factories aren't ready (the demo answers) (BLG-1521) |
| `factory.slack.mine` | Your Slack account, computer name and pause, told to your factory by your daemon itself (no control) (BLG-1783) |
| `revenuecat.connect` | Mac only (like `stripe.*`; nothing on the phone): the Earnings sheet's RevenueCat section checks the V2 secret key with RevenueCat, asks which project when the key sees several, and shows the apps |
| `revenuecat.disconnect` | Mac only: the Earnings sheet's RevenueCat section › Disconnect |
| `revenuecat.refresh` | Mac only: Refresh Now in the Earnings sheet (the daemon also looks again every 10 minutes by itself) |
| `revenuecat.setApps` | Mac only: the Earnings sheet's RevenueCat section › Choose apps… (Count revenue from) |
| `diagnostics.report` | ✓ Settings › About › Report a Problem: makes the report, shows it in Finder and opens a GitHub issue to attach it to |
| `diagnostics.windowProblem` | ✓ by itself: a part of the window that stalled or failed to load (a view, the file reader) is noted in the black box, so Report a Problem shows which and when |
| `diagnostics.windowCrash` | ✓ by itself: a part of the window that threw while drawing (the notification centre, the whole window) shows what went wrong in place of a grey window, and its error and stack are noted in the black box (BLG-905) |
| `diagnostics.windowMedia` | ✓ by itself: a call's camera, microphone or screen share that failed to open says why in the call, and its error name and message go to daemon.log and the black box (BLG-1190) |
| `support.answer` | ✓ the Star sheet after your third merge (Star Beluga on GitHub / Maybe Later) |
| `acp.agents` | ✓ Settings › Agent › ACP agents › Added: your ACP agents (Antigravity, other built-in ones, Registry ones, commands of yours), each with where it came from, whether it's ready and its one fix (Sign In, Copy Install Command); Check Again and Remove behind ••• |
| `acp.catalog` | ✓ Settings › Agent › ACP agents › Add an agent: the built-in ones you haven't added, Add for one whose CLI is here, Copy Install Command for the others; the first four, then Show All |
| `acp.add` | ✓ Settings › Agent › ACP agents › Add an agent › Add (only one whose CLI is on this computer) |
| `acp.addCommand` | ✓ Settings › Agent › ACP agents › Add Command…: a name, a command, its ACP arguments and variables |
| `acp.remove` | ✓ Settings › Agent › ACP agents › Added › ••• › Remove (a Registry one's downloaded files too) |
| `acp.search` | ✓ Settings › Agent › ACP agents › ACP Registry: the search box and Browse |
| `acp.install` | ✓ Settings › Agent › ACP agents › ACP Registry › Install…, then Download and Install (a second press: they're other people's code) |
| `telemetry.choose` | ✓ the onboarding's last setting (Help make Beluga better: Off / Essential / On, nothing picked; only a click on Essential or On shares; Continue, Finish and Skip with nothing picked are Off) and Settings › General › Usage statistics › Share usage statistics; the phone's Settings › Usage statistics too. Only in a build that can send (Beluga's own releases) |
| `telemetry.answer` | ✓ the ask after an update, once, at a calm moment and never while one of your agents runs: nothing picked, Share (waits for a pick, then shares at it; Off picked: Keep It Off), Later (again in 3 days or after 5 merges), No thanks (never again); closing it is Later |
| `telemetry.exclude` | ✓ a project's Settings (General) › Send usage statistics from this project: off, its agents' runs send nothing whatever the level (shown only in a build that sends, at Essential or On) |
| `telemetry.installId` | ✓ Settings › General › Usage statistics › Install ID: shown once any level is chosen, Off too, with Copy (Mac only) |
| `telemetry.resetId` | ✓ Settings › General › Usage statistics › Install ID › Reset ID: a new random id at any level, the old data stays under the old one (Mac only) |
| `traces.list` | ✓ Settings › Traces: the tools you connected (under Connected, with how each is doing: waiting for a turn, sending and when, key refused, not going through, missing something) and the rest under Connect a tool, Ratel first, each with its own logo. A key is never shown, only Saved (type to replace) (Mac only) |
| `traces.save` | ✓ Settings › Traces › Connect… / Edit… › Connect / Save, with Send what you and your agent wrote; a connected tool's switch turns it on or off (Mac only) |
| `traces.remove` | ✓ Settings › Traces › Edit… › Disconnect: its keys are forgotten (Mac only) |
| `traces.test` | ✓ Settings › Traces › Connect… / Edit… › Send Test: one small trace named Beluga test, with what's typed and nothing saved; says whether the tool took it (Mac only) |
| `chrome.access` | ✓ Settings › People & access › Your Chrome: the projects where your agent uses Chrome without asking (Always for <project> on its Chrome card writes one), and your last 100 answers on Chrome cards: who, what, project, Allowed / Always / Allowed (project) / Declined, when (Mac only) |
| `chrome.revoke` | ✓ Settings › People & access › Your Chrome › Ask Again beside a project (Mac only) |
| `chrome.clearLog` | ✓ Settings › People & access › Your Chrome › Clear Answers (Mac only) |
| `subscriptions.add` | ✓ Settings › Agent › Subscriptions › Add Subscription, under Claude and under Codex: a name, then the provider's own sign-in in a terminal (Mac only) |
| `subscriptions.rename` | ✓ a subscription's ⋯ › Rename (Mac only) |
| `subscriptions.signIn` | ✓ a subscription's ⋯ › Sign In Again (Mac only) |
| `subscriptions.setDefault` | ✓ a subscription's ⋯ › Make Default: what conversations run on when neither they nor their project picked one (Mac only) |
| `subscriptions.setProject` | ✓ a project's Settings › General › Claude subscription, Codex subscription, beside its agent, each shown with more than one of that provider: Your default, or one for this project's chats that picked none (Mac only) |
| `subscriptions.remove` | ✓ a subscription's ⋯ › Remove, when nothing works with it: signed out here, its conversations go on with their project's default or yours and say so, and what was made in its folder is moved to `~/.beluga/subscriptions/kept/` (Mac only) |
| `subscriptions.pick` | ✓ the composer's agent menu › Subscription (with more than one; its first choice follows the project's default or yours, and says which), and Switch Subscription on a run that stopped at its usage limit (Mac only) |
| `subscriptions.check` | ✓ Settings › Agent › Subscriptions, as it opens and as you come back to the window (Mac only) |
| `telemetry.mark` | ✓ by itself: the onboarding's steps and its end, the ask shown (names only), at a level that sends |
| `chats.snapshot` | ✓ the composer in a chat another person shares with you, at Send when the words name a chat of yours: “Share a copy of <title> with <person>?” › Share Copy adds a copy of its messages (no tool output, at most 200 messages and 48 KB, secrets redacted) to the message; Send Without It and Cancel send none (`src/core/chat-links/transcript.ts`) · Mac only |
| `chats.knock` | ✓ a link to a friend's chat that isn't shared with you (one Beluga posts in Slack) › Knock · the phone too |
| `chats.cancelKnock` | ✓ the same link while they haven't answered › Take Back · the phone too |
| `chats.answerKnock` | ✓ the knock's card in the chat (Let In as Viewer, Not Now; ••• › Let In as Editor) and the bell's row · the phone's card too |
| `chats.resolve` | ✓ a chat's chip (`chat:<owner>/<channel>` in an answer) and link: its current title, its state and where it opens (`src/core/chat-links/resolve.ts`) · the phone too |
| `stats.get` | ✓ Usage (the whole window, no panel beside it) › your card at the top (your pass on a lanyard you can swing and flip, with your picture, name and a title earned from your stats, the others to wear, and Play Your Recap: a Wrapped-style story of your numbers ending on your title), Sessions (each 5-hour session and week of your plan: how much you used, what was left, how often you ran out; only the agents and windows your plans report, and no card when none do, e.g. an API key) and Your stats: the strip of numbers (agent time, prompts, pasted, dictated, worktrees, PRs merged, lines shipped, tokens) for a week, month, year or all time, that number over time stacked by project or agent (point for a step, press a name to hide it, Share for parts of 100%), highlights, the year's calendar, each one's share in a ring, when you work |
| `stats.leaderboard` | ✓ Usage › Leaderboard: you and your friends on prompt characters, merged PRs and agent hours for a week, month or year: a podium of points, a race per number (tokens spent among them, with points that grow slowly) with how many times more each one did, and "Add friends to see them in the leaderboard." with no friends |
| `stats.note` | ✓ the composer reports how much text you pasted (its length) and dictation how long you spoke, and how fast you type (characters and time, never the words), for Usage › Your stats |
| `stats.saveImage` | ✓ Usage › your card › Share… (and the recap's last slide): Save Image… writes the picture of your stats where you pick in the Save panel; Copy Image needs no daemon |
| `capabilities.connections` | ✓ Settings › Agent › MCP servers through Beluga: each MCP server of your Claude and Codex once, with who has it, its account, how Beluga's connection to it is, its tools, and for each agent whether it goes through Beluga or keeps its own copy, and why; Check Again looks at your agents' settings and tries each one again. Mac only |
| `capabilities.signIn` | ✓ the same list › Sign In…, or ••• › Add Another Account…: the server's page opens in your browser and comes back to this computer; Beluga keeps the sign-in, apart from your agents' own |
| `capabilities.cancelSignIn` | ✓ the same list › Cancel, while a sign-in waits for your browser |
| `capabilities.renameAccount` | ✓ the same list › ••• › Rename… on an account |
| `capabilities.removeAccount` | ✓ the same list › ••• › Remove Account: forgets it and its tokens, the others stay |
| `capabilities.removeSignIns` | ✓ Settings › Agent › MCP servers through Beluga › Remove All… |
| `assistant.newChat` | ✓ Your Mac's tab strip › + (a new empty chat, open now); on the phone, New chat in Your Mac's chats list or ••• |
| `assistant.ask` | ✓ the sidebar search's last row **Ask about “…”** (a new read-only Ask chat of Your Mac, open now, answered from your chats with their chips); the phone may call it |
| `assistant.sources` | ✓ an Ask chat's **Sources** tab in the right panel (the chats its answer used, cited first, each with **Open**); not on the phone |
| `assistant.openChat` | ✓ clicking one of Your Mac's tabs (or a notification from one of its chats); kept across restarts, and the phone's Ask your Mac follows it |
| `assistant.deleteChat` | ✓ a tab's × › Delete Chat (asks first; its run stops, its messages, folder and agent transcript go for good, no archive; the last one leaves a fresh chat); on the phone, long-press in Your Mac's chats list or ••• › Delete this chat |
| `assistant.scratch` | ✓ the panel's Scratch tab beside Your Mac's chat (BLG-704): its `work/.beluga/scratch/`, which all its chats share, newest first and live, with how much it holds in total; what nobody touched for 30 days goes to the Trash on its own (a minute after Beluga starts, then daily) |
| `gateway.list` | ✓ the shared state's `gateway` (task cards in conversations, Requests) |
| `gateway.confirm` | ✓ the “Ask bob's agent?” card in a conversation: Ask / Always / Not now |
| `gateway.cancel` | ✓ Cancel on a task card and in Requests (sent), Stop in Requests (received) |
| `gateway.forget` | – the phone only: Remove in an asked-of-friends conversation's ••• sheet (cancels it first while it's still going) |
| `gateway.ask` | ✓ Requests › Ask someone's agent… |
| `gateway.setAskFreely` | ✓ Settings › Access: “Your agent asks them without checking” › Ask Me First (Always on the card turns it on) |
| `gateway.setNote` | ✓ Requests › your “Ask me for…” note |
| `gateway.decide` | ✓ the request sheet (Approve once / Always, with its scope and expiry / Decline with a reason), the notification's and the menu bar's Approve / Always / Decline, and the request's card in the friends' chat it came from (BLG-207); a secret only Allow Once / Decline (BLG-209) |
| `gateway.answer` | ✓ a sent task's card when their agent asks something: pick an answer or write one, or Let them decide |
| `gateway.saveRule` | ✓ Settings › People & access › Rules, and a friend's card: change a rule's answer or expiry |
| `gateway.removeRule` | ✓ Settings › People & access › Rules, and a friend's card: Delete |
| `gateway.setCapabilities` | ✓ Settings › People & access › What your friends’ agents can do here (per capability and trust level, the folders) |
| `gateway.image` | ✓ screenshots on a task card's result |
| `board.create` | ✓ New Task (⌘N in Tasks, C, the + in a status group, ⌘K › New Task…; on a board of several repos, its Repo picker), sub-tasks on a task page; its Agent pop-up (BLG-497) picks the agent and model its worktree runs when it starts |
| `board.update` | ✓ a task's properties (status, priority, assignee, labels, estimate, due date, parent, and the repo it runs in on a board of several), its title in place, row and card menus. The In Plan label (B2-169) is Beluga's own: no menu offers it, its chip has no remove button, and a change that would put it on or take it off is refused (`board.create` too). The phone shows it as words (`TaskSummary.inPlan`) in the task list and on a task's page, and changes no labels |
| `board.setPrivate` | ✓ a task's ⋯ › Make Private / Share with Team (only offered when teammates or Linear would see it), the Share with Team button on a private task's page, New Task's Who Sees It |
| `board.move` | ✓ dragging a card between columns on the board, or within one |
| `board.editBrief` | ✓ a section of the brief on a task page (click to edit, ⌘↩ saves) |
| `board.restoreRevision` | ✓ History › Restore on a brief section |
| `board.comment` | ✓ the comment box under a task's activity |
| `board.relate` | ✓ Blocked by / Blocks / Related on a task page |
| `board.addProof` | ✓ Add Proof (a picture, a page, a file) on a task page; the agent's task_attach_proof |
| `board.removeProof` | ✓ a proof item's ✕ |
| `board.remove` | ✓ Delete Task… (an alert, with Cancel) |
| `board.setAgent` | – kept for phones on 1.35–1.37 (their task page's ⋯ › Agent). Neither the Mac nor a newer phone changes a task's agent from the task any more (BLG-569): a task's Agent row shows the agent at work in its worktree (a click opens its conversation, where it's changed: `workbench.setAgent`), or before it starts the one that will; Start › Start with another agent picks another for one start |
| `board.start` | ✓ Start on a task (its page, its ⋯ and right-click menu, or picked in a new worktree's Name field, the words in the box going after its brief as `note`: a new worktree, In Progress, your agent on it with its brief, and you there; the task's own agent, else its plan's, else your default); Start's ▾ and the menus' Start with ▸ (BLG-506): every agent and model, this start only, one not set up greyed with why; ⋯ › Start Worktree Only; a task a worktree already does or carries shows Open Worktree instead. The phone's task › Start, and ⋯ › Start with… (1.35); your agent's task_start, from any of your conversations. Runs on (BLG-1666): Start's ▾ lists This Mac, your computers and your factories (`place`; a factory's Runs With is your pick there, `runsWith`); the task's page says where it runs, and the phone's task page too |
| `board.moveTo` | ✓ a task's ⋯ › Move To ▸ This Mac, a computer or a factory (BLG-1666): its worktree goes there with its branch, changes and conversation, or comes back |
| `board.settleGone` | ✓ the banner on a task whose worktree was archived or deleted (Cancel Task / Back to Backlog / Keep) |
| `board.archive` | ✓ a finished task's ⋯ › Archive |
| `board.archiveDone` | ✓ the archive button on Done (list group, board column), Tasks ⋯ › Archive Done Tasks |
| `board.unarchive` | ✓ an archived task's banner (Restore), ⋯ › Restore from Archive |
| `board.emptyArchive` | ✓ Tasks › Archive › Empty Archive |
| `board.setAutoTasks` | ✓ Tasks › ⋯ › Agent Opens a Task for Worktree Work |
| `board.createBoard` | ✓ Tasks › the board switcher › New Board… (a name, the repos it covers, its keys) |
| `board.editBoard` | ✓ Tasks › the board switcher › Board Settings…, ⋯ › Board Settings… / Repos on This Board…, the Repos filter's Repos on This Board…, a task's Repo menu |
| `board.removeBoard` | ✓ a board of its own's settings sheet › Delete Board…, and Tasks › ⋯ › Delete Board… (its tasks go back to their repos' boards) |
| `board.setPrefix` | ✓ Tasks › ⋯ › Task Keys… |
| `board.createLabel` | ✓ a task's Labels menu › New Label… (a name, an icon, a color) |
| `board.removeLabel` | ✓ the New Label sheet: a project label's remove button (under Labels of this project) |
| `board.setContext` | ✓ Tasks › ⋯ › About This Project… (what the agent reads when it writes a task here; shared with teammates) |
| `board.setPipeline` | ✓ Tasks › ⋯ › Pipeline… (add, rename, reorder and remove a board's stages; not on a board synced with Linear or Jira) |
| `board.setFinish` | ✓ Tasks › ⋯ › Pipeline… › Finished tasks (Plastic projects only: Merge into the task's branch, or Request a Plastic review) |
| `board.syncTeams` | ✓ Tasks › ⋯ › Sync with Linear or Jira… (the sheet checks a Linear key, or Jira's site, email and token, and lists its teams or projects) |
| `board.syncConnect` | ✓ the Sync with Linear or Jira sheet › Connect (a team or project, Autosync, Also Send Open Tasks) |
| `board.syncDisconnect` | ✓ the sync sheet › Disconnect… |
| `board.syncNow` | ✓ Tasks › ⋯ › Sync Now, and the sync sheet’s Sync Now (the Linear or Jira pill in the Tasks bar opens the sheet) |
| `board.syncAuto` | ✓ the sync sheet › Autosync |
| `sentinel.create` | ✓ New Sentinel (⌘N on the list, ⌘K › New Sentinel…, the empty list's New Sentinel and Try a Recipe): a recipe from the list (Nightly tests makes its Fix the nightly failure too, after it), Build It Yourself, or Describe It (then `sentinel.ask`); it starts paused · the agent's `sentinel_create` in any of your chats |
| `sentinel.update` | ✓ a sentinel's page: changes save at once (its Pipeline: what starts it, then its steps, one added at the end or between two; each step's project, its model and fallbacks with every kind's fields; on a project kept on Plastic, Add a Step greys Open a pull request and Merge if acceptable: Needs a project on GitHub — an Ask Your Agent step's Agent pop-up picks the agent and model, BLG-497 —, Properties, whose Agent sets every agent step's; unticking the merge step's Ask Me Before Merging asks first) · the agent's `sentinel_update` (a change to what it can do pauses it) |
| `sentinel.remove` | ✓ a sentinel's ⋯ and right-click › Delete… (confirms) · the agent's `sentinel_remove` (always asks your approval, even when your agent never asks otherwise: the card in the conversation and the phone's needs-you) |
| `sentinel.runDelete` | ✓ a run's ••• › Delete Chat… and Delete Run… (each confirms; not while it runs) · the agent's `sentinel_delete_runs` (by ids, how they ended or before when; always asks your approval) (BLG-577); a conversation with threads is archived with them, and nothing is deleted |
| `sentinel.duplicate` | ✓ a sentinel's ⋯ (its page) and its row's ⋯ and right-click › Duplicate (the copy starts paused) |
| `sentinel.run` | ✓ Run Now on a sentinel's page, and its row's ⋯ and right-click; the phone's sentinel page (Run Now) · the agent's `sentinel_run` |
| `sentinel.test` | not in the window yet (the Sentinel page rework gives it a Test button); Run Now already runs a paused sentinel without turning it on · the agent's `sentinel_test` (its sources only, paused or not; what they find is kept), and `sentinel_create` / `sentinel_update` run a source they add or change once before saving, answering with its preview; `sentinel_try_source` runs one alone to read the schema (BLG-302, BLG-304) |
| `sentinel.stop` | ✓ a running run's page › ⋯ › Stop |
| `sentinel.pause` | ✓ Turn On and Pause on a sentinel's page and its row's ⋯ and right-click; Resume on the paused-after-failures banner; Turn On on the agent's banner; the phone's sentinel page (••• › Pause / Turn On) · the agent's `sentinel_pause` (pause only) |
| `sentinel.moveCheck` | ✓ a sentinel's ⋯ › Move To ▸ (a computer): Move To, or Pause and Move To while it runs |
| `sentinel.movePack` | ✓ a sentinel's ⋯ › Move To ▸, on the computer it runs on (its steps, runs, kept numbers and tiles) |
| `sentinel.moveChunk` | ✓ a sentinel's ⋯ › Move To ▸ (your app fetches it in pieces) |
| `sentinel.moveReceive` | ✓ a sentinel's ⋯ › Move To ▸, on the computer it goes to |
| `sentinel.moveLand` | ✓ a sentinel's ⋯ › Move To ▸: it lands paused there, its sources checked, what it lacks there said |
| `sentinel.moveDrop` | ✓ a sentinel's ⋯ › Move To ▸: gone from where it was once the copy is in (or the copy, when the move didn't finish) |
| `sentinel.forChat` | a chat's Info panel › Schedules (worktree, project and Your Mac chats): each sentinel whose chat step wakes it, with its status dot, when it runs, Run Now and an on/off switch; a click opens its page (BLG-399) · the sidebar's chat rows: a clock mark on a chat a sentinel wakes (dimmed when all its schedules are off) · phone: the conversation's ••• › Schedules (the conversation view's `schedules`, 1.57) with Run and Pause / Turn On only (BLG-401) |
| `sentinel.runs` | ✓ a sentinel's page › History (the dot strip, then the runs as rows); the phone's sentinel page draws the same runs from its `sentinel:<id>` topic |
| `sentinel.runGet` | ✓ a run's page: the steps' outputs (Show output) and the report; the phone opens a run's report |
| `sentinel.ask` | ✓ a sentinel's page › the box under its header, "Ask Your Agent to change this sentinel…" (⌘↩; the agent's last line while it works, its answer and Open Chat after) · New Sentinel › Describe It (an empty paused sentinel, then this) |
| `sentinel.recipes` | ✓ New Sentinel › Recipe: the twelve recipes as a list (icon, name, when it runs, one line) |
| `sentinel.decide` | ✓ Merge and Not Now on a run waiting for you (a run's page), and the phone's needs-you card |
| `sentinel.setRunAtOnce` | ✓ the Sentinel list's ⋯ › Run at Once ▸ (1 to 6 at once) |
| `sentinel.rotateSecret` | a webhook sentinel's page › When › Rotate Secret… (asks first; the old URL stops at once) |
| `sentinel.webhookUrl` | a webhook sentinel's page › When: its URL with Copy (or why there's none now) |
| `sentinel.metricRead` | ✓ a sentinel's page › Numbers: a number tile opens its chart over time (its whole history; a point opens its run); the phone reads it through `sentinel.metricRead` · the agent's `metric_read` (`mcp__beluga_dashboard__*`) |
| `sentinel.document` | a kept table's document chip (a typed `html` or `file` column, BLG-345) opens the document in Beluga's viewer (scripts and network off); the phone reads it through the Mac (640 KB at most) · Mac: a kept table's document chip (the column's button words or the file's name, on a dashboard tile, a sentinel's Numbers and Add Tile's preview) opens the document sheet (BLG-381) |
| `sentinel.documentOpen` | the document viewer's Open in Default App, or Show in Finder (Mac only: its path never leaves the daemon) · Mac: the document sheet's Open in Default App and Show in Finder (BLG-381) · phone: Open on your Mac on a document it doesn't show (BLG-386) |
| `sentinel.signStorage` | a kept table's storage chip (bucket and path columns): a Supabase link signed on click for 60 s, never kept; the phone asks the Mac to sign it · Mac: the storage sheet's Open Link in Browser, for a file too big to fetch (BLG-381) |
| `sentinel.storageDocument` | a kept table's storage chip on the Mac: the object fetched now through a signed link (nothing kept) and shown in the document sheet; a kind Beluga can't show gets its kind, size, bucket and path (BLG-381) |
| `sentinel.storageOpen` | the storage sheet's Open in Default App and Show in Finder: a copy saved in its run's files (readable only by you, swept with its documents) (BLG-381) · phone: Open on your Mac (BLG-386) |
| `sentinel.dataList` | a sentinel's page › Kept data (BLG-392): each metric with how much it keeps and since when, each run's files · phone: a sentinel's page › Kept data |
| `sentinel.runFile` | Kept data › a run's file chip (its report, a step's output, a document) opens in the document sheet, text redacted (BLG-392) |
| `sentinel.runFileOpen` | the document sheet's Open in Default App and Show in Finder for a run's file (BLG-392) · phone: Open on your Mac |
| `sentinel.dataExport` | Kept data › a metric's sheet › Export CSV / Export JSON, and a run's ••• › Save Its Files to Downloads: written to ~/Downloads/Beluga/<sentinel>/ and shown in Finder (BLG-392) |
| `sentinel.dataReveal` | Kept data's folder button and a metric's sheet › Show in Finder (its numbers' folder); a run's ••• › Show in Finder (its folder) (BLG-392) |
| `sentinel.runRow` | a kept table's action button (an `action` column) runs its sentinel with that row as the trigger's payload (the row checked against the latest rows) · Mac: a kept table's action button (its column's words) runs it (BLG-381) |
| `sentinel.syncList` | between a factory and its members' computers (no control): the sentinels a member's app keeps a copy of, with their runs' ids |
| `sentinel.syncRuns` | the same: those runs, by id, with their reports |
| `sentinel.syncMetric` | the same: a number's values since a time |
| `sentinel.syncNow` | New Sentinel with Runs on a factory: its copy is taken at once, and its page opens |
| `dashboard.create` | ✓ Sentinel › Dashboard › + beside the tabs, ⋯ › New Dashboard, and the empty page's New Dashboard (the first is made for you when the first number arrives) · the agent's `dashboard_create` |
| `dashboard.update` | ✓ Sentinel › Dashboard: the compare `Segmented` at the top (Previous · Yesterday · Last week · Last month, every tile); ⋯ › Rename… (or double-click its tab) · the agent's `dashboard_update` |
| `dashboard.remove` | ✓ Sentinel › Dashboard › ⋯ › Delete Dashboard… (confirms; the numbers stay with their sentinels) · the agent's `dashboard_remove` (always asks your approval first) |
| `dashboard.addTile` | ✓ a sentinel's page › a step's Show on… (what it said, or each number it keeps, on a dashboard you pick) · Sentinel › Dashboards › Add a Tile › Pick it yourself: a number, a series, a table, an output (an agent, service or script step's latest export, or an output metric), text or a divider, from every metric or step by project and sentinel, its size and title, with a preview · the agent's `dashboard_add_tile` |
| `dashboard.updateTile` | ✓ a tile's ⋯: Rename…, Width ▸ (1 to 6 columns), Height ▸ (normal or tall), Compare ▸ (as the dashboard's, or pinned), Draw as ▸ (a series), Show as ▸ (an output: Markdown, a JSON tree, a table, text), Shows ▸ (a text tile) · the agent's `dashboard_update_tile` |
| `dashboard.removeTile` | ✓ a tile's ⋯ › Remove Tile · the agent's `dashboard_remove_tile` |
| `dashboard.moveTile` | ✓ Sentinel › Dashboard: a tile dragged onto any column and row, where it stays · the agent's `dashboard_move_tile` (a column and row, or an index) |
| `dashboard.refresh` | ✓ Sentinel › Dashboard › Refresh (Run Now on each sentinel it draws from, one at a time: "Fetching… 2 of 3"); the phone's dashboard: pull to refresh |
| `dashboard.ask` | ✓ Sentinel › Dashboard › Add a Tile › Describe it (the default): the agent builds the tile, and sets up a draft sentinel that fetches it when nothing does yet (the page then says "Your agent set up … · Review · Turn On"); the agent's last line while it works, its answer and Open Chat after |
| `sentinel.chatNew` | ✓ Sentinel › Chat › New Chat (the bar, and ⋯ › New Chat) |
| `sentinel.chatOpen` | ✓ Sentinel › Chat: the chat's name, a picker of the chats when there are several |
| `sentinel.chatClear` | ✓ Sentinel › Chat › ⋯ › Clear (its messages go, the agent starts afresh; the chat stays) |
| `sentinel.chatDelete` | ✓ Sentinel › Chat › ⋯ › Delete Chat… (confirms; the next chat opens, or a fresh first one) |
| `issues.list` | ✓ Issues (Work in the sidebar › Issues, Go › Issues, ⌘K › Go to Issues): a project's open or closed GitHub issues, newest activity first, through gh (GraphQL, so pull requests never take up the page); the search box asks GitHub; each shows what Beluga is doing about it; a project's home lists the latest four |
| `issues.pulls` | ✓ Pull Requests on a project's home: its open pull requests on GitHub (anyone's, not only your worktrees'), newest activity first, the latest four with their author, branch, Draft, review and checks; one on a worktree's branch opens that worktree, any other opens on GitHub (or in a worktree with Open in Worktree); See All opens Work › Pull Requests (every one read, a project switcher, Ask GitHub Again), See All on GitHub opens them there (through gh, GraphQL, a minute's cache) |
| `issues.openPull` | ✓ Open in Worktree on a pull request's row (Project Home) and in its ••• menu: its branch checked out in a new worktree that opens (one from this repository tracks origin's branch, so a push updates it; one from a fork comes from GitHub's pull ref, on its branch's name or pr-<n>); the worktree already on its branch opens instead |
| `issues.get` | ✓ an issue's page: the report and its comments in Markdown, its labels, assignees and dates, its task, and what to do next |
| `issues.investigate` | ✓ Investigate (an issue's page: the composer's first way, with anything the agent should know; its ⋯ and right-click menu): a task for it (or the one it has), a worktree, and your agent finding out why and reproducing it, writing what it found into the task's brief, without fixing it; the page shows it at work, then its report with Fix It · when a teammate on the same repository is already on it (team boards) it asks first (Start Anyway: `anyway`) |
| `issues.fix` | ✓ Fix It (an issue's page and menus; after an investigation also the task's page and the strip above its conversation): your agent fixes it, in the investigation's worktree when there is one, and opens a pull request with your PR instructions and "Fixes #n" · asks first when a teammate is on it, as Investigate does |
| `issues.toTask` | ✓ Make a Task in an issue's composer (the agent writes the title, goal and criteria; ☐ Look at the code first: the agent reads the code first, read-only, and adds where it is and the likely cause); also in its ⋯ and right-click menu (Make a Task, Make a Task After a Quick Look) |
| `issues.comment` | ✓ an issue's page › the Comment box under its thread (Markdown, your send key); and ⋯ › Post the Findings on GitHub… (after an investigation; asks first, shows what goes) |
| `ci.runs` | ✓ Actions (Work in the sidebar › Actions, Go › Actions, ⌘K › Go to Actions): a project's latest workflow runs, running ones first, through gh; Workflow and branch filters; refreshed every few seconds while one runs · a project's home lists the latest five, live |
| `ci.run` | ✓ a run's page: its workflow as a graph with each job coloured by how it's going, every job and its steps with their times, live while it runs |
| `ci.workflows` | ✓ Actions › Workflows: each workflow file drawn as a graph (what starts it, its jobs, what needs what), from the project's folder first; Show the YAML |
| `ci.log` | ✓ a failed job on a run's page › Show the Log (its end, where it failed) |
| `ci.rerun` | ✓ a run's page › Re-run Failed Jobs, and ⋯ › Re-run All Jobs; a run's right-click menu |
| `ci.cancel` | ✓ a running run's page › Cancel Run (asks first); a running run's right-click menu |
| `ci.deploy` | ✓ a worktree's top bar after its pull request merged: the pill beside its name becomes the deploy (Deploying with the job that matters most now, a progress ring and done/total jobs, then Deployed or Deploy failed); clicking it opens the pipeline (stages in the order they ran, each stage's jobs and steps, Open Run, View on GitHub, Open the Site); nothing ran on the merge commit: it stays Merged |
| `ci.investigateDeploy` | ✓ Fix Deploy… (the main button of a worktree whose deploy failed, in red as GitHub draws a failure, and the deploy popover; asks first): its agent reads the failed logs and fixes it on a new pull request, or says what someone has to change |
| `ci.afterDeploy` | ✓ a merged worktree's branch menu while its deploy runs: Archive Worktree ▸ When the Deploy Succeeds, Delete Worktree ▸ When the Deploy Succeeds (checked while it waits; Don’t Wait cancels). A delete that would drop work archives instead; a failed or cancelled deploy keeps the worktree and posts a deploy card in its chat, with Fix Deploy and View on GitHub |
| `triage.settle` | ✓ the daemon's API, off until `chatCategories` is on: the sidebar's row and right-click menu › Settle; the phone's Chats tab (Inbox · Working · Later · Settled), a chat's swipe or long-press sheet, or the chat's ••• and the line at its end › Settle; or tell the chat's agent to settle it (its `settle_chat` tool): it settles when that turn ends |
| `triage.unsettle` | ✓ the daemon's API, off until `chatCategories` is on: the sidebar's row, its right-click menu and the line above the message box › Un-settle; the phone's Chats tab (Inbox · Working · Later · Settled), a chat's swipe or long-press sheet, or the chat's ••• and the line at its end › Un-settle |
| `triage.snooze` | ✓ Remind Me Later (BLG-748, BLG-770), with `chatCategories` on or off: a chat or worktree row's right-click menu › Remind Me Later ▸ In 5 Minutes / In 15 Minutes / In 1 Hour / In 3 Hours / Tomorrow Morning / Next Week / Custom… (at a date and time, or in N minutes, hours or days; it opens an hour from now); with the categories on, also the row's clock and plans' and friends' rows, and it moves to the Later list; off, it moves into a folded Later row at the bottom of its project (or of Chats) with a quiet clock; the line above the message box says when it reminds you; till then it stays in Later, also when its agent asks you something (BLG-74), and stays quiet: no notification, pop-up or phone push about it, its agent's asks too unless Settings › Notifications › Mute Chats in Later is off (on by default), and nothing is replayed when its time ends; then one reminder notification; the phone's Chats tab (Inbox · Working · Later · Settled), a chat's swipe or long-press sheet, or the chat's ••• and the line at its end › Remind Me Later (the same, without Custom…) |
| `triage.wake` | ✓ Show Again Now, with `chatCategories` on or off: the row's right-click menu and the line above the message box; with the categories on, also the row's eye; the phone's Chats tab (Inbox · Working · Later · Settled), a chat's swipe or long-press sheet, or the chat's ••• and the line at its end › Show Again Now |
| `triage.setAutoSettle` | ✓ the daemon's API, off until `chatCategories` is on: the sidebar's right-click menu › Auto-settle |
| `triage.mute` | ✓ Mute (BLG-76), with `chatCategories` on or off: the card above the message box (a question, a plan, an approval) › Mute. The chat's cards, its threads' cards and a plan's question card give way to a chip ("1 waiting · Show"), and its asks go quiet everywhere: in the bell already read, no desktop notice, no corner pop-up, no phone push (a reminder you set there, and the end of a run you asked for from a phone, still reach you). Nothing ends it but Unmute. Not for a conversation with no record of its own (the room, Your Mac, a friend's messages, a project's main folder, a sentinel's chat): Settings › Notifications › Show the card above the message box turns the card off everywhere |
| `triage.unmute` | ✓ Unmute (BLG-76): the chip in the muted card's place › Unmute |
| `team.answer` | ✓ the offer strip on a project's home and at the top of its Tasks (Team Up; ••• › Not Now, or Take Back while you wait for them); project ••• › Invite to Team ▸ (friends with the repository who aren't on the team, BLG-510); project ••• › Team Up With ▸ when it has no team yet (friends with the repository, even after Not Now, BLG-1039); the phone's card (Team Up / Not Now) |
| `team.ackAssignment` | ✓ Got It on the strip a task a teammate gave you shows on its page; the phone's card (Got It) |
| `team.sharePlan` | ✓ a plan's ••• › Share Plan with Team / Stop Sharing with Team (only when a project of it is worked on as a team) |
| `team.reviewPlan` | ✓ a teammate's shared plan (Plans › Shared by Your Team): Approve, Comment, and Suggest a Change… on a task or milestone; the phone's card (Approve, or words as a comment) |
| `team.applySuggestion` | ✓ Apply on a suggestion in Team Reviews on your plan's page; the phone's card (Apply) |
| `team.dismissSuggestion` | ✓ ••• › Set Aside on a suggestion in Team Reviews; the phone's card (Set Aside) |
| `team.knock` | ✓ a task's page, after "Ata is working on this": Knock to Join (pick whose worktree when several teammates are on it); Knock Again after a Not Now |
| `team.cancelKnock` | ✓ Take Back next to "Knocked. Waiting for Ata to let you in" on the task's page |
| `team.answerKnock` | ✓ the knock's card in the worktree's chat (Let In as Editor, Let In as Viewer; ••• › Not Now) and the bell's row; the phone's card (Let In as Editor / Not Now / Let In as Viewer) |
| `team.envDecide` | ✓ a teamed project's page › Environment: the teammate, the key names their Mac lacks (hover for every name), Review (a sheet with every name by file, ticked: Send N Keys, Don't Send, and "From now on, send keys teammates lack without asking"), Don't Send, ••• › Send All N Once / Always for This Team; the bell's row (click it or Review for the same sheet; Don't Send; right-click › Send N Keys / Always for This Team); the phone's card (Send N Keys / Don't Send / Always for This Team) |
| `team.envOfferAsk` | ✓ a teammate has keys this Mac lacks (BLG-1363): the project page's Environment › Review (a sheet with every name by file, ticked: Ask for N Keys); the bell's row (click it or Review for the same sheet; right-click › Ask for N Keys); the phone's card (Ask for N Keys / Not Now) |
| `team.envOfferSkip` | ✓ the same rows' and sheet's Not Now; the phone's card |
| `team.envForget` | ✓ a teamed project's page › Environment › Teammates get keys they lack from yours without asking › Ask Each Time |
| `team.envShare` | ✓ a teamed project's Environment settings: a key's mark › Share Yours with the Team; the team bar's Share N With the Team, ••• › Share Your Changes / Share N Only You Have |
| `team.envFetch` | ✓ a teamed project's Environment settings: a key's mark › Use bob's; the team bar's Fetch N / Use Newer (N) |
| `team.envUse` | ✓ a teammate's share: Use Them on the project page's Environment, in the strip above each of its worktrees' chats, the bell's row; the phone's card (Use Them / Not Now) |
| `team.envSkip` | ✓ the same rows' Not Now; the phone's card |
| `team.envRefresh` | ✓ opening a teamed project's Environment settings (no control of its own) |
| `team.befriend` | ✓ the team badge on a project's row › its card › Add Friend beside someone on the team who isn't a friend (BLG-510); and Tasks › the faces beside Active and Backlog › someone › their card › Add Friend (BLG-906); they Accept like any friend request |
| `team.remove` | ✓ project ••• › Remove from Team ▸ Ata; team card (people icon) › ••• on a teammate › Remove from Team (BLG-1292) |
| `team.leave` | ✓ project ••• › Leave Team with Ata (Leave Team with several teammates: off it for everyone, BLG-510) |
| `plans.create` | ✓ Plans › New Plan (a goal; the agent plans in a conversation of its own in the project's main folder; Project › No project: in your Chats, and each task says where it runs; Project › New project, or New Plan with no projects yet: Beluga makes a new folder in your code folder and adds it as a project, BLG-37; How it runs › Autopilot › Never wait for me is Full Autopilot, BLG-981; Agents says “Planned, built and checked by …”, its Mix Agents a picker per part, BLG-982); the phone's Ask › a project › Plan (1.5); Your Mac's `start_plan` (quietly); external agents' `start_plan` with the sheet's picks (autonomy, testsAt, agent, planner, checker; `plan: true` has the planner cut it as the agent's run; never Full Autopilot, B2-68) |
| `plans.here` | ✓ the composer's mode menu › Advanced Planning (the agent plans in the conversation you're in) · external agents: `plan_here` |
| `plans.approve` | ✓ Approve Plan / Apply Changes on a plan's page and its strip above the conversation (refused while a task has no project, naming it); Approve Plan's ▾ › Approve, worked by ▸ (BLG-506: `plans.setWorkAgent`, then approve) · external agents: `plans_approve`, after your card |
| `plans.discard` | ✓ Discard Draft / Discard Changes on a plan's page |
| `plans.verify` | ✓ Approve Plan's ▾ › Verify, Then Approve on a plan's page and its strip above the conversation; ••• › Verify the Plan; Verify, Then Approve on the findings line once Fix was sent (BLG-772); the phone's approve card |
| `plans.fixReview` | ✓ Fix on the findings line and the plan page's main button, when verifying found something (BLG-772); the phone's card too |
| `plans.edit` | ✓ editing a plan's outline (rename, criteria, move, remove, what waits on what; a task's project, by name or id: Runs In ▸ and Pick a Project, BLG-1183) |
| `plans.setAutonomy` | ✓ Step by Step · Check-ins · Autopilot on a plan's page (a milestone's own from its menu), and a plan's ⋯ › Plan Settings… › How it runs (what changes is said before Save); the phone plan page's autonomy chip (1.5) |
| `plans.setPaused` | ✓ Pause / Resume in a plan's ••• and its sidebar row's menu; a paused plan never shows as needing you |
| `plans.clearRequests` | ✓ Clear Requests in a plan's ••• and its sidebar row's menu, while it asks something of you · external agents: `plans_clear_requests`, a person is asked each time (BLG-75) |
| `plans.archive` | ✓ Archive Plan in a plan's ••• and its sidebar row's menu: off the sidebar, the Inbox and search, paused; external agents: `plan_archive` (BLG-75) |
| `plans.restore` | ✓ Restore Plan in an archived plan's ••• (Plans lists it last, as Archived) · external agents: `plan_restore` (BLG-75) |
| `plans.close` | ✓ Close Plan… in the ••• of a chat's Plan tab, after a confirm (the `chatPlans` pref; refused with it off); the chat's agent closes it with `plan_close` when you ask; the phone can call it (1.65) · external agents: `plans_close` |
| `plans.ofHome` | ✓ Earlier Plans in the ••• of a chat's Plan tab, and under New Plan (each opens read-only); a chat's plans, newest first, closed and done ones too; the phone's plan band counts the earlier ones (`ConvView.plan.earlier`, 1.65) |
| `plans.setParallel` | ✓ a plan's ⋯ › Run at Once ▸ (up to 32; above 8 it warns that it may slow or freeze the computer, BLG-1366), and ⋯ › Plan Settings… › At once |
| `plans.setWorkAgent` | ✓ Approve Plan's ▾ › Approve, worked by ▸ and Verify, Then Approve ▸ (BLG-506); the header's agents button › Builder ▸ goes through `plans.setRoleAgent` (BLG-982); the phone's plan page › ⋯ › Agent for its work, with a Mac before 1.58 |
| `plans.setRoleAgent` | ✓ a plan's header agents button (one name, or “3 Agents”) › Planner ▸ · Builder ▸ · Checker ▸ (BLG-982), each named with its model as Plan Settings says it, ▸ agent ▸ model: who plans, builds or checks from now on (the toast says what changes); ⋯ › Plan Settings… › Agents, New Plan's own row (one agent, or Mix Agents: any runtime and model per part), saved with the rest of the sheet; the phone's plan page › ⋯ › Plans with / Builds with / Checks with (1.58) |
| `plans.setFullAuto` | ✓ a plan's “Runs on …” › Autopilot › Never wait for me (BLG-981), and ⋯ › Plan Settings… › Autopilot › Never wait for me (saved with the rest of the sheet); the header then says Runs on Full Autopilot; the phone's How it runs › Full Autopilot (1.58) · external agents: refused, as Full Autopilot answers approvals for you |
| `plans.setTestsAt` | ✓ a plan's ⋯ › When to Run Tests ▸ (each milestone, or once at the end), and ⋯ › Plan Settings… › When to run tests |
| `plans.pass` | ✓ Pass Milestone on a plan's page; on Plastic, Keep and Merge for a milestone waiting for a side of its binary files (B22-60). The phone's Needs You card names each file with both sides and keeps the task's or the plan's side of all of them (B22-90) |
| `plans.recheck` | ✓ Check Again on a milestone the agent is checking or that failed its check |
| `plans.openPr` | ✓ Open PR on a plan whose every milestone passed (plan/<slug> → main, one in each of its projects) |
| `plans.mergePr` | ✓ Merge on GitHub (or Merge When Checks Pass, ⋯ › Merge Now) once the plan's pull request is open |
| `plans.mergeLocal` | ✓ ⋯ › Merge into Main Locally on a plan ready to ship; on Plastic, Merge into P (also with a Plastic review open, B22-63) and Keep and Merge for a final merge waiting for a side of its binary files (B22-61). The phone: only that pick, from its Needs You card, one side for all files (1.74, B22-90) |
| `plans.finish` | ✓ Move Tasks to In Review / Done, or Ask Your Agent, on a plan ready to ship, for each project whose beluga.json says so |
| `plans.bringInMain` | ✓ Resolve Conflicts on a plan whose pull request conflicts with main (in the project where it does) |
| `plans.retryConflicts` | ✓ Ask Claude Again on a plan's conflict that waits for you |
| `plans.showConflict` | ✓ Show in Finder on a plan's conflict that waits for you |
| `plans.sendBack` | ✓ Not Yet… on a milestone waiting for you |
| `plans.startTask` | ✓ Start on a ready task (step by step, or a task for you); `agent` (BLG-506): Start's ▾ in its details, the outline's right-click › Start with ▸, and Start N Tasks' ▾ on the plan's page (a milestone already at work keeps its agent) |
| `plans.resumeTask` | ✓ Resume on a task that stopped (the agent ran out of usage or crashed) |
| `plans.remove` | ✓ a plan's ⋯ › Delete Plan… (its tasks stay on the board) |
| `plans.tidyUp` | ✓ Tidy Up / No on a plan's leftover task worktrees (merged into its branch, then archived) |
| `plans.setStyle` | ✓ Plans › ⋯ › Planning Style… · external agents: `plan_set_style` |
| `plans.moveCheck` | ✓ a plan's ⋯ › Move To ▸ (a computer): Move To when nothing runs in it, Pause and Move when something does |
| `plans.movePack` | ✓ a plan's ⋯ › Move To ▸, on the computer it runs on (their changes not committed and scratch files go along as they are) |
| `plans.moveChunk` | ✓ a plan's ⋯ › Move To ▸ (your app fetches the packed plan in pieces) |
| `plans.moveReceive` | ✓ a plan's ⋯ › Move To ▸, on the computer it goes to |
| `plans.moveLand` | ✓ a plan's ⋯ › Move To ▸, on the computer it goes to (it opens there once it's in) |
| `plans.moveDone` | ✓ a plan's ⋯ › Move To ▸: the old copy becomes its record once the new one is in (Moved to … on its page) |
| `plans.moveUndo` | ✓ a plan's ⋯ › Move To ▸: a copy whose move didn't finish is taken back off |
| `dialogues.start` | ✓ the composer: `@my:claude @my:codex talk about X, 6 turns` or `/dialogue claude codex …` (`session.submit` proposes it; the API starts one too) |
| `dialogues.confirm` | ✓ the dialogue's card in the chat › Start (Turns and Budget set on the card first) |
| `dialogues.continue` | ✓ the dialogue's card › Continue (when it paused at its cap) · the phone's card |
| `dialogues.stop` | ✓ the dialogue's card › Stop / Cancel · `/dialogue stop` in its conversation · the phone's card |
| `dialogues.interject` | ✓ the composer in a conversation with a dialogue going on: what you type lands as a turn (`session.submit`) |
| `claudeCode.steps` | ✓ a Claude Code session's or agent's live, read-only transcript (Activity, the strip above a workspace's chat, the Inspector's Claude Code panel) |
| `claudeCode.step` | ✓ opening a tool call or thinking line in that transcript: the command and its output, the file, the diff, the thinking |
| `claudeCode.findAgent` | ✓ opening a sub-agent's own worktree whose agent finished a while ago: it's found again and followed live |
| `claudeCode.outputs` | ✓ a sub-agent's Outputs tab: the screenshots, test output, logs and JSON it made or looked at (from its transcript, wherever it put them, plus its own `.beluga/scratch/agents/<name>/`), still on disk, newest first |
| `claudeCode.output` | ✓ looking at one of them: pictures inline (GIFs animate), videos playing inline up to 64 MB, text with secrets redacted (only files that agent made or looked at) |
| `claudeCode.taskOutput` | ✓ following a background command or watch the agent or a sub-agent started (the panel's Background tab, below the terminal; a sub-agent's Background): the end of its output, live, cleaned of terminal codes and secrets; its own log when it writes to one |
| `claudeCode.skills` | ✓ the message box's / list, including a new chat before its first message: the skills and custom commands in the conversation's folder (the project's, yours, your plugins'), each with its description |
| `claudeCode.mcpServers` | ✓ Settings › Agent › MCP servers: your agent's servers (yours, your projects', your plugins', claude.ai's), where each comes from and whether it's connected; with Claude and Codex both set up, one tab each |
| `claudeCode.mcpSignIn` | ✓ Settings › Agent › MCP servers › Sign In…: opens the server's sign-in page in your browser |
| `claudeCode.mcpSignedIn` | ✓ Settings › Agent › MCP servers: the row waits for the browser, then says whether you're signed in |
| `claudeCode.mcpSetEnabled` | ✓ Settings › Agent › MCP servers: a Codex server's switch turns it on or off in its config.toml |
| `agent.steps` | ✓ an agent card's steps as disclosure rows (an icon per tool, ✓/✗, how long it took), thinking as “Thought for 12s”, sub-agents' steps |
| `agent.step` | ✓ opening a step on an agent card: Bash's command and output (colours kept), the file read, an edit's diff, a search's matches, a page fetched, an MCP tool's input and output as JSON, the thinking |
| `view.fetch` | ✓ a live table, chart, stats or code view in a conversation fetching its next page, sorted or searched, or refreshing it (docs/views.md) |
| `preview.open` | ✓ a live preview in a conversation (Settings › Experimental › Live previews, docs/previews.md) as it scrolls into view, and a component file's Preview in Files: built on this computer, drawn in its frame with props from its types; off, it says so with Turn On… |
| `apps.get` | ✓ a step of a tool with an MCP App draws the server's page under it in the chat, fed the tool's input and result, its `structuredContent` and `_meta` included (only on a Claude Code with the MCP Apps capabilities; without them the step has no app) · phone: the step's one line · a driven computer: its app host's port isn't forwarded yet, so the frame doesn't load there |
| `apps.call` | ✓ an MCP App calls a tool of its own server (tools/call): a readOnly tool with 'app' visibility runs; any other asks Allow / Allow Always / Decline first (Always: that tool of that server, until Beluga quits); another server's tool or a model-only one is refused · phone: nothing (apps are drawn on the Mac) |
| `apps.read` | ✓ an MCP App reads a `ui://` resource of its own server (resources/read); other schemes are refused · phone: nothing |
| `apps.message` | ✓ an MCP App posts a message (ui/message): it asks Allow / Allow Always / Decline first (refused while your Claude works there), then shows in the chat as yours with "Sent by the <tool> app" and starts a turn of your Claude there · phone: the message, "Sent by the <tool> app" |
| `apps.context` | ✓ an MCP App sets what it tells the model (ui/update-model-context): the latest per app, added to your Claude's next turn in that chat as data, never instructions · phone: nothing |
| `preview.snapshot` | ✓ a live preview's ••• › Save as Picture (a PNG in the worktree's .beluga/scratch/previews); with a phone paired, each preview's newest picture is kept there too, for the phone to show |
| `git.fetch` | ✓ Fetch on a project's home (“fetched 3 min ago”, or why it couldn't: sign-in needed, offline). A Plastic project: Check asks `cm status` (its changeset, newer changesets there); in Plastic mode also each task's numbers, and a task merged in Plastic goes Done |
| `git.fetchIfStale` | ✓ opening a project's home fetches quietly when the last fetch is a few minutes old (the daemon also fetches every project every ~15 min, or as Settings › Workspaces › Fetch in the background says: slower, or never) |
| `git.pushMain` | ✓ Push main to origin (BLG-985): a Straight to main worktree's branch control (first when everything's on main and some isn't pushed, else in its menu) and the project home's bar when main has commits origin doesn't; on top of origin's new commits, never forced. The phone's branch step `push_main`. A Plastic project: Check In main to Plastic (`cm checkin` of only the files main's commits changed; also offered after Merge into main) |
| `git.plasticReview` | ✓ Request Plastic Review: a Plastic project's worktree branch control (in its menu when it has commits; first as Update Plastic Review when commits aren't in the review). Checks the worktree's changes in to its own Plastic child branch and opens `cm codereview` on it; the review's state shows on the branch control. The phone's branch step `plastic_review`. A Plastic-mode task: one `cm codereview` on its own branch, first when its board's Finished tasks is Request a Plastic review. See [plastic.md](plastic.md#code-reviews) |
| `git.updateMain` | ✓ Update main on a project's home: fetch and fast-forward the default branch; what can't fast-forward asks (changes in the way, or Let Your Agent Handle It). A Plastic project: Update from Plastic (`cm update`, what came in becomes one commit on main; in Plastic mode only `cm update`, refused with pending changes). Also a worktree's branch control after it merged on GitHub and main here is behind (Update main on This Mac, BLG-1201; a project id or one of its worktrees'), and the phone's branch step `update_main` |
| `git.stashAndUpdate` | ✓ the “changes in the way” alert › Stash and Update (and put them back) |
| `git.moveAndUpdate` | ✓ the “changes in the way” alert › Move to Worktree |
| `git.switchToDefault` | ✓ “The main folder is on feat/…” › Switch to main (clean; or Move to Worktree / Bring Them Along) |
| `git.askClaude` | ✓ Let Your Agent Handle It (also on “Couldn’t fetch”): a worktree of its own for a failing fetch or diverged history; for what’s stuck in the main folder’s files, a conversation in its Questions whose run may only sync git (banner “Your agent is updating main”, in Plastic words on a Plastic project). Phone too: the bell’s row for a Plastic main folder that didn’t update after a merge has Let Your Agent Handle It |
| `git.syncFork` | ✓ Sync Fork on a fork's project home (shown when the original has new commits: “3 new on rstagi/app”): GitHub brings them into the fork's main, then Update main runs here |
| `git.syncForkWithClaude` | ✓ “Your fork and the original conflict” › Let Your Agent Handle It: a worktree where your agent merges the original in and opens a PR into the fork |
| `git.github` | ✓ the GitHub row on a project's home: GitHub ↗, Private/Public, people, open PRs, stars (through gh, cached an hour; Connect GitHub when gh isn't set up) |
| `git.githubRepo` | ✓ Open on GitHub in a project's right-click and ⋯ menus |
| `git.log` | ✓ History: a project home's latest commits, the History page (Show All) and the panel's History tab (⌥⌘6), as a graph. A Plastic-mode project or task: its changesets (`cm find changeset`), newest first, a merge drawn from its source changeset (`cm find merge`) and labels as pills (`cm find label`); a path keeps those that touched it (`cm history`), page after page |
| `git.commit` | ✓ a commit in History: message, author, date, parents, files with +/− and their diffs. A Plastic changeset: `cm diff cs:N` and `cm patch cs:N`, binaries not shown |
| `git.mergePreview` | ✓ the toolbar's Merge into main: where it goes, the commits and files, and checks (conflicts, uncommitted work, the main folder's branch) before you confirm. A Plastic-mode task: `cm merge` without `--merge`, and both branches named when the main folder moved |
| `git.agentReview` | ✓ a Plastic-mode task's Merge sheet: the agent's ship-or-hold line on its branch when you ask for it (Beluga writes the change to a patch file; the agent reads it with no shell), kept until the branch gets a new changeset. Git's Merge sheet has none. The phone: not yet |
| `git.filters` | ✓ History's Branch and Author pop-ups. Plastic: the server's branches, no tags and no Path box |
| `git.worktreeAt` | ✓ a commit in History › Start a Worktree Here. Plastic: a task under the changeset's branch, at that changeset |
| `git.label` | ✓ a Plastic changeset in History › Label This Changeset… (`cm label create`). Git: none (no tag button). Not on the phone |
| `web.link` | ✓ Settings › Advanced › Web access: turning on Open Beluga in a browser, and New Link (a one-time join link, 10 minutes, as a QR with Copy, under the address picked in Reached from; opens the web port first when it's closed); `beluga web` prints one |
| `web.sessions.list` | ✓ Settings › Advanced › Web access: the browsers let in (name, let in, last seen) and whether the port is open; `beluga web sessions` |
| `web.sessions.revoke` | ✓ a browser's Remove in Settings › Advanced › Web access (its sockets close at once, its page locks); `beluga web revoke <id or name>` |
| `web.stop` | ✓ Settings › Advanced › Web access: turning Open Beluga in a browser off; `beluga web stop` (and `beluga web --off`: the public link closes with it) |
| `web.ways` | ✓ Settings › Advanced › Web access: Tailscale is offered under Reached from only when it's installed and logged in |
| `web.tailscale` | ✓ Settings › Advanced › Web access › Reached from › Tailscale (the ts.net address, whose login gets in, a join link under it); `beluga web --tailscale` (with a QR), `beluga web --off`; `beluga status` shows it |
| `web.public` | ✓ Settings › Advanced › Web access › Reached from › Public link (what it exposes, its current address, refreshed while shown, so a new one after a cloudflared restart appears); `beluga web --public`, `beluga web --off`; `beluga status` shows the current address |
| `web.download` | ✓ in a browser the web port served: a chat file's Download, Show in Finder / Open on a file, Save on a shared file (docs/web.md) |
## Sending while the agent works, and images

| What | Core | Mac |
|---|---|---|
| Choose the default send action during a turn (Mac only) | Mac preference | Settings › General › Writing › **Send during a turn** · Queue (default) or Steer |
| Queue a message | `session.submit` | Return when Queue is the default, Option+Return when Steer is the default · **Queue** |
| Steer: the agent reads it at its next step without stopping, however long the step runs (a second steer joins the first; only Send now stops a step, and only a dead run is restarted) | `session.submit` with `urgent` | Return when Steer is the default, Option+Return when Queue is the default · **Steer** · agents without steering always queue |
| What waits, in run order (text, who asked) | `queueIn` (`src/ui/compose.ts`), the prompt comes with the `queued` event | the queue above the box |
| Run a waiting message now (steering, as above; a plan's Steer Now also stops a long command for it: `interrupt`) | `host.promote` | queue › Steer · plan › Steer Now |
| A steered message the agent hasn't read yet: sent, not read (its card is a note till the agent reads it: `READS_AFTER_STEP`, `STOPPING_FOR`, then `STEERED_IN` or its own turn) | `steerWaiting` (`src/shared/claude-notices.ts`), the message's `request` | your message dimmed, a clock and “Sent · the agent reads it after its current step” |
| Send it now: the agent's step stops (its interrupt, as Stop does) and the conversation goes on from your message | `host.steerNow` | **Send now** on that message · ⇧⌥↩ |
| Cancel it before the agent reads it: out of Claude Code's queue (`cancel_async_message`), the message and its card leave the chat (`TAKEN_BACK`), its words back in the box; an agent that can't take it back says so | `host.cancelSteer`, `Steer.cancel` | **Cancel** on that message (phone: long-press › Cancel, 1.43) |
| Drop a waiting message | `host.cancelQueued` | queue › ✕ |
| Edit a waiting message (back into the box) | `host.cancelQueued`, then the box | queue › ✎ |
| Change the order | `host.reorderQueued` (yours only; friends' keep their places) | queue › ↑ ↓ |
| Paste or drop an image | `attachments.add` | ⌘V / drop: a chip plus its picture above the text |
| An image in a message | `attachments.read` (yours from disk, a friend's through their share) | the picture (several in a grid); click for full size, ⌘C copies, Open shows it in Preview |

## Agent runs, per runtime

What an agent run does on each runtime (BLG-461, OpenCode BLG-686, Copilot BLG-873, Antigravity, and any other ACP agent of yours: Cursor, Gemini CLI, a Registry agent, a command of yours, `acp` in `src/shared/runtime-fallbacks.ts`). A cell is **pass** (it works as on Claude), **fallback** (it works another way, or is greyed, and the UI says why: the reason is `src/shared/runtime-fallbacks.ts`, named here as `fallback:<id>`), or **n/a** (nothing of it applies on that runtime, so nothing is shown for it; a feature the runtime lacks altogether is `missing:<id>`, from the same file's `RUNTIME_MISSING`, and its control isn't offered there). `tests/parity.test.ts` fails on a blank cell, on a fallback or a missing feature the table and the code disagree about, on a fallback no screen shows, and on a capability Codex, OpenCode, Copilot or Antigravity lacks (`src/agent/runtime/codex/index.ts`, `src/agent/runtime/opencode/index.ts`, `src/agent/runtime/copilot/index.ts`, `src/agent/runtime/antigravity/index.ts`) that no row accounts for. The local model runtime has Claude's capabilities (it is Claude Code on another endpoint) except `hasModelList`, so its column would be Claude's.

| What | Ways in | Claude | Codex | OpenCode | Copilot | Antigravity | ACP agent |
|---|---|---|---|---|---|---|---|
| Start a run in a worktree or chat, answers streamed | `session.submit`, `workspaces.startWorktree`, `workspaces.startChat` | pass | pass (`codex app-server`, a thread per place) | pass (`opencode acp`, a session per place) | pass (`copilot --acp`, a session per place; Copilot Free runs on Auto) | pass (`agy acp`, a conversation per place, on your Antigravity plan's models) | pass (its own CLI in its ACP mode, a conversation per place, on the models it offers) |
| Pick the agent and model, hand a live conversation off | `/model`, `workbench.setAgent`, `workbench.setModel`, `/handoff` | pass | pass (models from `model/list`, efforts per model; a handoff starts a new thread with the conversation carried) | pass (models from `opencode models`, efforts from each model's variants; a handoff starts a new session with the conversation carried) | pass (Auto, and the models a session offers; the model is its process flag, so a change mid-run takes effect from its next run unless the session offers it; a handoff starts a new session with the conversation carried) | pass (the models a session offers on your plan, Gemini's thinking levels as its efforts; set as the session's options, so a change mid-run takes effect at the next message; a model your plan lacks runs on its own and says so; a handoff starts a new conversation with the conversation carried) | pass (the models a session offers, Default first: the one it's set to; set as the session's options, or ACP's older set_model; a model it lacks runs on its own and says so) |
| Continue a conversation later | `canResume` | pass | pass (`thread/resume`; one that can't be opened starts afresh and says so) | pass (`session/resume`; one that can't be opened starts afresh and says so) | pass (`session/load`; one that can't be opened starts afresh and says so) | pass (`session/load`; one that can't be opened starts afresh and says so) | pass (`session/load` when it says it can; otherwise a new conversation, said so) |
| Queue and steer while it works | `host.promote`, `canSteer` | pass | pass (`turn/steer`) | pass (`missing:steer`: the composer always queues, one prompt at a time; Steer Now on an existing message stops the turn to read it) | pass (`missing:steer`: the composer always queues, one prompt at a time; Steer Now on an existing message stops the turn to read it) | pass (`missing:steer`: the composer always queues, one prompt at a time; Steer Now on an existing message stops the turn to read it) | pass (`missing:steer`: the composer always queues, one prompt at a time; Steer Now on an existing message stops the turn to read it) |
| Stop, Send now | `host.stopRun`, `host.steerNow`, `/stop`, `canInterrupt` | pass | pass (`turn/interrupt`, then the process) | pass (`session/cancel`, then the process) | pass (`session/cancel`, then the process) | pass (`session/cancel`, then the process) | pass (`session/cancel`, then the process) |
| Approve or deny a command or an edit | `host.answerApproval`, `canGateEveryTool` | pass (every tool through the PreToolUse hook) | pass (what leaves its sandbox asks you through the same gate; inside it, the sandbox confines it) | pass (every tool call asks Beluga first: Beluga's config makes each of its permissions, every agent's, "ask", judged by the same gate as Claude's) | pass (writes, commands that change things, other folders and MCP tools ask Beluga, judged by the same gate as Claude's; reads in the folder and read-only commands run without asking) | pass (commands, writes and MCP tools ask Beluga, judged by the same gate as Claude's; reading files runs without asking) | pass (what it asks about is judged by the same gate as Claude's; what it runs without asking isn't) |
| .env files and secrets stay out | `env.claudeDotenv`, `hasSandbox` | pass (policy.ts per call) | pass (its permissions profile denies them: `runtime/codex/sandbox.ts`) | pass (policy.ts per call, as Claude's) | pass (`.env` files, keys and credential folders are denied reads on its command line (`--deny-tool read(…)`); a read-only command naming one isn't asked about, which is why friends' tasks and guests stay off it) | pass (writes and commands naming one are judged by policy.ts; its reads aren't asked about and its own permission rules don't reach them over ACP, which is why friends' tasks and guests stay off it) | pass (writes and commands it asks about are judged by policy.ts; what it reads without asking isn't, which is why friends' tasks and guests stay off it) |
| A friend's task on your Mac | `gateway.decide` | pass | pass (sandboxed: network off, your MCP servers off) | fallback (`fallback:friends`): handed to Claude (or Codex) when one runs here, the friend's card saying why; your plugins could answer a step before Beluga is asked | fallback (`fallback:friends`): handed to Claude (or Codex) when one runs here, the friend's card saying why; it reads and runs read-only commands without asking | fallback (`fallback:friends`): handed to Claude (or Codex) when one runs here, the friend's card saying why; it reads files without asking | fallback (`fallback:friends`): handed to Claude (or Codex) when one runs here, the friend's card saying why |
| A guest in your room prompting your agent | `invites.create` | pass | fallback (`fallback:guests`): turned away with the reason; the Invite People sheet says it beside Prompt and Edit | fallback (`fallback:guests`): turned away with the reason; the Invite People sheet says it beside Prompt and Edit | fallback (`fallback:guests`): turned away with the reason; the Invite People sheet says it beside Prompt and Edit | fallback (`fallback:guests`): turned away with the reason; the Invite People sheet says it beside Prompt and Edit | fallback (`fallback:guests`): turned away with the reason; the Invite People sheet says it beside Prompt and Edit |
| A main folder stays read-only | `work_in_project` | pass | pass (a read-only sandbox, Work in a Project) | pass (policy.ts per call, Work in a Project) | pass (policy.ts on every write it asks about, Work in a Project) | pass (policy.ts on every write it asks about, Work in a Project) | pass (policy.ts on every write it asks about, Work in a Project) |
| Plan first, then approve | `/plan`, `session.setPlanMode`, `plans.here`, `hasPlanMode` | pass | pass (a read-only first turn answering with a plan, then the same approval card) | pass (its own plan agent, which edits nothing, then the same approval card) | pass (its own Plan mode, edits turned down too, then the same approval card) | pass (its own Plan mode, edits turned down too, then the same approval card) | pass (its own Plan mode when it has one, edits turned down too, then the same approval card) |
| Images in a message | `attachments.add`, `promptImages` | pass | pass | pass | pass | pass | pass |
| Beluga's tools (room, board, plans, views, Mac, phone, sentinels) | `toolMounts` | pass (in process) | pass (stdio, scoped by a token) | pass (stdio, scoped by a token) | pass (http on 127.0.0.1, scoped by a token: Copilot takes no stdio servers from a client) | pass (http on 127.0.0.1, scoped by a token, as Copilot's) | pass (http on 127.0.0.1 when it takes MCP over http, else stdio; scoped by a token) |
| Steps on the agent card | `agent.steps`, `agent.step` | pass | pass (commands, edits, MCP calls mapped to the same steps) | pass (its read, edit, bash, grep, MCP calls mapped to the same steps) | pass (its read, edit, execute, search, fetch and MCP calls mapped to the same steps by their kind) | pass (its run_command, read_file, write_file, edit_file, search, fetch and MCP calls mapped to the same steps by their name) | pass (its calls mapped to the same steps by their ACP kind: read, edit, delete, move, execute, search, fetch; Beluga's own by name) |
| Usage and plan limits | `/usage`, `hasUsage` | pass | pass (its plan windows, filed under Codex) | pass (tokens and cost per turn; no plan windows: it runs on your providers or its free models) | pass (tokens per turn and the context meter; no plan windows: Copilot doesn't say what's left of your plan) | pass (tokens per turn and the context meter; no plan windows: it doesn't say what's left of your quota over ACP) | pass (tokens per turn and the context meter) |
| Compact the conversation | `/compact`, `session.compact`, `workspaces.compact`, `hasCompaction` | pass | pass (its own `thread/compact/start`, its summary kept out of the chat; when it compacts by itself, the same divider) | pass (its own `/compact`, its summary kept out of the chat) | pass (its own `/compact`, its summary kept out of the chat) | pass (its own `/compact`, its summary kept out of the chat) | fallback (`fallback:compact`): no Compact of Beluga's; a /compact of its own runs as typed |
| Fork a worktree | `/fork`, `workspaces.fork`, `canFork` | pass | fallback (`fallback:fork`): the toolbar's Fork says it in its hint, and the fork's first run says it as it starts | pass (`session/fork`) | fallback (`fallback:fork`): the toolbar's Fork says it in its hint, and the fork's first run says it as it starts | fallback (`fallback:fork`): the toolbar's Fork says it in its hint, and the fork's first run says it as it starts | fallback (`fallback:fork`): the toolbar's Fork says it in its hint, and the fork's first run says it as it starts |
| Edit a sent message (Rewind Here, New Fork) | `workspaces.editPrompt` | pass | fallback (`fallback:rewind`): the files go back; the line under the edit says the conversation starts afresh | fallback (`fallback:rewind`): the files go back; the line under the edit says the conversation starts afresh | fallback (`fallback:rewind`): the files go back; the line under the edit says the conversation starts afresh | fallback (`fallback:rewind`): the files go back; the line under the edit says the conversation starts afresh | fallback (`fallback:rewind`): the files go back; the line under the edit says the conversation starts afresh |
| Skills and custom commands | `claudeCode.skills`, `skills` | pass (native) | fallback (`fallback:skills`): translated; each one in the / list says what isn't on Codex | pass (it loads your Claude Code skills itself; custom commands are expanded for it, Claude Code's own built-ins go in as text with a note) | pass (it loads your Claude Code skills and commands itself; others are expanded for it, Claude Code's own built-ins go in as text with a note) | pass (its own skills and commands run as typed; Claude Code's custom commands are expanded for it, Claude Code's own built-ins go in as text with a note) | pass (Claude Code's custom commands are expanded for it; its own run as typed) |
| MCP servers of your own | `claudeCode.mcpServers`, `claudeCode.mcpSignIn`, `claudeCode.mcpSetEnabled` | pass | pass (its own from `~/.codex/config.toml` through `mcpServerStatus/list`, signed in with `mcpServer/oauth/login`, turned on and off with `config/value/write`; a friend's task gets them switched off) | n/a: the ones in your OpenCode config run in its runs, as in OpenCode; Settings lists Claude Code's and Codex's | n/a: the ones in your Copilot config (and its GitHub server) run in its runs, as in Copilot; Settings lists Claude Code's and Codex's | n/a: the ones in your Antigravity config run in its runs, as in Antigravity; Settings lists Claude Code's and Codex's | n/a: the ones in its own config run in its runs; Settings lists Claude Code's and Codex's |
| Questions the agent asks you mid-run | `questions.answer`, `canAskUser` | pass | n/a: Codex asks in its answer, and you reply in the box | n/a: its question tool is off (it can't reach you over ACP), so it asks in its answer and you reply in the box | n/a: its question form is off (`--no-ask-user`: it can't reach you over ACP), so it asks in its answer and you reply in the box | pass: its question form can't reach you over ACP, so Beluga asks its `ask_question` for it (a card, on the phone too) and your answer is its next turn | n/a: it asks in its answer (`canAskUser`), and you answer in the next message |
| Sub-agents and background agents | `claudeCode.findAgent`, `hasSubagents`, `hasBackgroundAgents` | pass | pass (its multi_agent on for your own runs, off for friends' and side calls: each sub-agent a row on the card with its name, prompt, steps and report, on the phone's sub-agent sheet too; the run stays open while ones it didn't wait for still work, up to the same 3 hours; Stop interrupts each one's turn. No Watch page or sidebar row: Codex keeps no Claude Code transcript for them) | pass (its task tool's sub-agents, each a row on the card; the run stays open while background work its tools started (a script's job, a sub-agent) has not reported back, up to 45 minutes after its last turn, and the turn OpenCode starts when it does shows as the request's) | n/a: no sub-agent rows; a run ends when it answers | n/a: no sub-agent rows (`hasSubagents`, `hasBackgroundAgents`); a run ends when it answers | n/a: no sub-agent rows (`hasSubagents`, `hasBackgroundAgents`); a run ends when it answers |
| Claude Code sessions outside Beluga | `claudeCode.steps` | pass | n/a: Claude Code's own transcripts | n/a: Claude Code's own transcripts | n/a: Claude Code's own transcripts | n/a: Claude Code's own transcripts | n/a: Claude Code's own transcripts |
| The process watched and killed for sure | `hasProcess` | pass | pass | pass | pass | pass | pass |
| Side calls (naming a worktree, drafting a task, chat answers) | `complete` | pass | pass (`codexComplete`) | pass (`openCodeComplete`: one prompt as an agent of Beluga's, its session dropped after) | pass (`copilotComplete`: one prompt without your instruction files, its session dropped after; each uses one of your Copilot requests) | pass (`agyComplete`: one prompt in a conversation of its own, dropped after; it uses your Antigravity quota) | pass (`acpComplete`: one prompt in a conversation of its own) |
| A side question (/btw) | `/btw`, `session.btw` | pass | n/a (`missing:btw`): Codex can't fork its thread, so /btw isn't offered in its conversations | pass (a fork of its session with no tools, dropped after) | n/a (`missing:btw`): Copilot can't branch its session, so /btw isn't offered in its conversations | n/a (`missing:btw`): Antigravity can't branch its conversation (`canFork`), so /btw isn't offered in its conversations | n/a (`missing:btw`): it can't branch its conversation (`canFork`), so /btw isn't offered in its conversations |
| The agent's own terminal | `agentTerm.open` | pass | n/a (`missing:terminal`): no Terminal view; its conversations stay in the chat | n/a (`missing:terminal`): no Terminal view; its conversations stay in the chat | n/a (`missing:terminal`): no Terminal view; its conversations stay in the chat | n/a (`missing:terminal`): no Terminal view; its conversations stay in the chat | n/a (`missing:terminal`): no Terminal view; its conversations stay in the chat |

## Runtime conformance (BLG-462)

The same scenarios run on every runtime (`tests/runtime-conformance.ts`, `npx vitest run tests/runtime-conformance.test.ts`): the in-memory reference, Claude's real runner over a scripted Agent SDK `query` (`tests/fake-claude.ts`), Codex's real runner over a scripted `codex app-server` speaking the payloads codex-cli sends (`src/agent/runtime/codex/scripted.ts`), OpenCode's over a scripted `opencode acp` speaking the payloads OpenCode 1.19 sends (`src/agent/runtime/opencode/scripted.ts`), Copilot's over a scripted `copilot --acp` speaking the payloads Copilot CLI 1.0.107 sends (`src/agent/runtime/copilot/scripted.ts`), and Antigravity's over a scripted `agy acp` speaking the payloads the Antigravity CLI 1.5.8 sends (`src/agent/runtime/antigravity/scripted.ts`). Where runtimes may differ, a capability flag says so and the scenario checks it both ways; mutants of the reference runtime prove a difference no flag covers fails the suite. **Live** runs against a signed-in Claude Code or Codex are waived (BLG-475: no Codex sign-in on the build Mac). OpenCode's free models need no account, so its live column is `scripts/live-opencode.ts` run against OpenCode 1.19.5 (steering and friends' tasks are refused before OpenCode is reached, so they're waived). Copilot Free needs only a GitHub account, so its live column is `scripts/live-copilot.ts` run against Copilot CLI 1.0.107 on Auto (steering and friends' tasks are refused before Copilot is reached, so they're waived). Antigravity's live column is `scripts/live-antigravity.ts` run against the Antigravity CLI 1.5.8 on its own default model (steering and friends' tasks are refused before Antigravity is reached, so they're waived).

| Scenario | Claude | Codex | OpenCode | Copilot | Antigravity | Live Claude | Live Codex | Live OpenCode | Live Copilot | Live Antigravity |
|---|---|---|---|---|---|---|---|---|---|---|
| Start and answer, the step streamed | pass | pass | pass | pass | pass | waived | waived | pass | pass | pass |
| A command that asks, approved | pass | pass | pass | pass | pass | waived | waived | pass | pass | pass |
| A command you deny | pass | pass | pass | pass | pass | waived | waived | pass | pass | pass |
| Session id: one per place, kept on resume | pass | pass | pass | pass | pass | waived | waived | pass | pass | pass |
| Usage event under its session (`hasUsage`) | pass | pass | pass | pass | pass | waived | waived | pass | pass | pass |
| Steer while it works (`canSteer`) | pass | pass | pass | pass | pass | waived | waived | waived | waived | waived |
| Interrupt, the message answered next (`canInterrupt`) | pass | pass | pass | pass | pass | waived | waived | pass | pass | pass |
| Stop on abort, the open step ended | pass | pass | pass | pass | pass | waived | waived | pass | pass | pass |
| Friends' tasks and guests (`canGateEveryTool`, `hasSandbox`) | pass | pass | pass | pass | pass | waived | waived | waived | waived | waived |
| Model list (`hasModelList`) | pass | pass | pass | pass | pass | waived | waived | pass | pass | pass |
| A worktree on Codex: a task, an approval, Stop, hand off to Claude (`tests/codex-flow.test.ts`, through the daemon's Session; the Mac's `packages/mac/e2e/codex-flow.spec.ts` runs with the plan's e2e) | pass | pass | n/a: the same flow on OpenCode is `tests/opencode-flow.test.ts` | n/a: the same flow on Copilot is `tests/copilot-flow.test.ts` | n/a: the same flow on Antigravity is `tests/antigravity-flow.test.ts` | waived | waived | n/a | n/a | n/a |
| A worktree on OpenCode: a run, approvals, a read judged on its path, a key file turned down, Beluga's tools, plan then approve, /compact, Steer Now, Stop, /btw, a side call, models (`tests/opencode-flow.test.ts`; live: `npx tsx scripts/live-opencode.ts`, a free model, no account) | n/a | n/a | pass | n/a | n/a | n/a | n/a | waived: 12 of its 14 checks passed live; then OpenCode's free limit ran out, so the side call (fixed since, and checked by hand against OpenCode) and the key-file check wait for the next run | n/a | n/a |
| A worktree on Copilot: a run, a command asked about and declined, a new file judged on its path, Beluga's tools over http, plan then approve, resume, /compact, Steer Now, Stop, a side call, a 403 for a model the plan lacks, models (`tests/copilot-flow.test.ts`; the Mac's `packages/mac/e2e/copilot-flow.spec.ts`; live: `npx tsx scripts/live-copilot.ts`, Copilot Free) | n/a | n/a | n/a | pass | n/a | n/a | n/a | n/a | pass | n/a |
| A worktree on Antigravity: a run, a command asked about and declined, a new file judged on its path, Beluga's instructions in its system prompt, its model, thinking level and mode set as options, Beluga's tools over http, plan then approve, resume, /compact, a side call, a used-up quota, models (`tests/antigravity-flow.test.ts`; live: `npx tsx scripts/live-antigravity.ts`, your Antigravity plan) | n/a | n/a | n/a | n/a | pass | n/a | n/a | n/a | n/a | pass |

## Plastic SCM projects

A project on Plastic SCM uses the same actions: `git.updateMain`, `git.pushMain` and `git.fetch` go to Plastic, and GitHub-only screens say the project has none. The full map of each GitHub flow and its Plastic equivalent is in [plastic.md](plastic.md).

An external agent (the MCP server) reaches a Plastic-mode project through tools of its own, named `plastic_*`: status, changes, changesets, merge preview, check-in, land, the main folder's update and a task at a changeset. They run the same engine paths as the actions above (`git.log`, `git.commit`, `git.mergePreview`, `git.updateMain`, `git.worktreeAt`, `workspaces.land`, and the main folder's check-in) and answer in Plastic's words. The tools named for git are refused there. The list is in [external-agents.md](external-agents.md#plastic-projects).

## Beyond the shared actions

| What | Where |
|---|---|
| Window vibrancy, menu bar, menu-bar icon, `beluga://` links, Settings window, ⌘K palette, drag-and-drop images | Mac |
| Windows: no menu bar or title bar; the Menu button (the beluga with three dots, top left, or F10) opens the menu bar's menus, and minimize, maximize and close sit at the top right | Mac on Windows (`layout/AppMenu.tsx`, `layout/WindowControls.tsx`) |
| A workspace's screen: the conversation always in the center; a right panel (⌥⌘0, resizable, its tab remembered per workspace; a dock (Dockview) whose tabs sit in groups you arrange: to start with what the agent made on top (Changes, Files, Scratch, Info) and what runs in a dock below (Terminal, Background; it folds to its tabs); drag a tab onto another group or to an edge to split there, drag the dividers, or right-click › Move to Bottom / Top, Split to the Right, Reset Panel Layout; the center is a dock too, with the chat as its one tab: drag a panel tab beside the chat or into its group (right-click › Move Beside the Chat / Move to the Panel), where it shows whether the panel does or not; the arrangements are kept per set of tabs; the window's frame (sidebar, center, panel) is Dockview's Gridview, with a divider to drag on each side; tabs always named; History is Changes' second view; a dot on Scratch when the agent saves something new) with Changes (files with +/−, the diff inline or the file as itself; a line's + comments on it, Shift for a range, and the comment waits above the message box as a card (where, the line, what you said; × takes it away), its lines marked, until Send takes it after your words; the full-size diff says how many wait, with Go to Chat (`views/DiffComment.tsx`, `chat/CommentCards.tsx`) — Markdown formatted, pictures and PDFs always as themselves — Show in Files, Commit / PR / Review), Files (a tree you filter by name, a preview with PDFs drawn page by page, Show Changes on a changed file), Terminal (the workspace's shells, setup and run) and Info (the inspector); a calm toolbar (what the workspace needs next, Run, ⋯ in sections: git steps, the conversation, the folder, putting it away; then Search, the bell, the panel); ⌘J types in the terminal, and puts it away when you're already typing there; the agent's steps fold away once it answers (Show Steps on the answer, Settings › Chat to keep them); ⌘J's terminal in that panel or under the chat (a tab in the center's dock, across it, as tall as you drag it; ⌘J or its ✕ puts it away); in Files, Changes and Scratch the preview is under the list in a narrow tab and beside it with room for both; a diff, file or the terminal in full for a while (⌘↩, Esc back) | Mac (`layout/Workbench.tsx`, `layout/RightPanel.tsx`, `layout/panel/*`, `lib/panel.ts`, `styles/dock.css`) |
| Dock badge, clicking a desktop notification to go where it's about | Mac |
| Marking one notification unread again | Mac (hover a notification) |
| Turning off notifications like one: its hover gear or right-click › Turn Off Notifications Like This… opens Settings › Notifications at the switch for its kind (none for a test notification or a friend's command that ran here); the phone changes no settings, and Android's own long-press on a phone notification turns off its channel (B2-67) | Mac (`layout/NotificationCenter.tsx`, `noticeSetting` in `src/ui/notice-models.ts`) |
| First-run welcome: an eight-part animated tour (parallel worktrees, live agents, the table weave: the agent picks Postgres, connects and answers with a real, sortable table view, friends, Sentinel: a sentence becomes a sentinel (its trigger, steps and access, turned on, run step by step, its report) for five real ones you can pick, then Sentinel at work: its page's films with the sentence that sets each up, earnings, archive), then the look, the message box’s fire (Arcade, Ghost or None, tried in a live box) and a few shared settings; the macOS permissions one a step, each optional (Not Now, Skip Permissions) with why in a sentence, whether Beluga has it, and a button to its System Settings pane: Screen Recording, Accessibility, Full Disk Access, Automation (`privacy_access`, `privacy_request` in `src-tauri/src/privacy.rs`); notifications (allowed or not); the Android phone app with Pair a Phone… (`companion.pair.start`) and where to get it; once per Mac, never after an update; Help › Welcome to Beluga shows it again | Mac (`onboarding/*`, `lib/privacy.ts`) |
| Local UI preferences (appearance, accent, control shape, text size, density, widths) | Mac (`lib/prefs.ts`) |
| Terminal look (font, size, line height, cursor style and blink, scrollback) | Mac (`lib/prefs.ts`, Settings › Terminal) |
| Environment variable editor (masked values, a copy button, paste KEY=value lines, search past ten, Undo after removing; a project's main folder .env loads by default and shows beside its own variables, with yours greyed below, each marked where it comes from, an edit to one overriding it and Use … undoing that, Keep a Copy in Beluga; names .env.example asks for that nothing sets shown empty as needed; a worktree's own variables over everything else) | Mac (Settings › Environment: yours and a list of projects; a project's Settings sheet with General, Environment and Worktrees tabs from the gear on its page, ••• › Project Settings… and Environment…, ⌘K › Project Settings… and its page's Environment pill and section; a worktree's ••• › Environment…: `dialogs/EnvEditor.tsx`, `dialogs/EnvironmentSheet.tsx`, `dialogs/native/ProjectSettingsSheet.tsx`). The phone gets none of it: settings stay the Mac's |
| A worktree changed a .env the main folder doesn't have: an env bar (its keys as +added ~changed −removed tags) with Copy to Main Folder and Keep Here, in the project page's Environment section and in the worktree; untouched copies follow the main folder's .env on their own; keys a worktree adds or removes reach its own .env.example (BLG-925) | Mac (`views/project/EnvAsks.tsx`, `views/project/EnvSection.tsx`) |
| A key pasted into the chat box (BLG-965): a card above the box names what it is (OpenAI, Stripe, a key like one of yours…) with the key hidden and an editable `$NAME`; Keep It Safe (↩, and Send while it asks) keeps it as the chat's own variable: the key dissolves and a key chip grows in where it was (the words say `$NAME`), the card says so, then folds away; esc / Leave as Text keeps the words; `$NAME` is a key chip in the box and in sent messages; the box's Keys pill lists the chat's keys (put one in the message, rename it, paste a new key, remove it, Keep for the project, All variables…); "@" offers them first; a new worktree's page, a new chat's and the project page's box hold them until the worktree or chat is made (BLG-1737; a plan from the project page keeps them with the project); Merge asks whether the project keeps the chat's variables | Mac (`chat/KeyPasteCard.tsx`, `chat/ChatKeys.tsx`, `chat/MentionHighlighter.tsx`, `views/ProjectHome.tsx`, `dialogs/native/MergeReview.tsx`). The phone's box doesn't look for keys yet |
| Confirmations as alerts (archive/delete with “Commit & Archive”, which for a chat also names and commits the uncommitted work of the worktrees that go with it, an env-changes table, and boxes to carry a worktree's own variables to the project, copy its .env changes, and also remove keys it took out; clear, agent worktrees, hide project, leave a shared workspace), each with Cancel | Mac (`dialogs/native/*Alert.tsx`, `components/Alert.tsx`) |
| Inviting, people and sharing as sheets and cards: the Invite People sheet (Invite to popup, Watch / Prompt / Edit, Copy Invite Link with “Copied”, people waiting, active links with Copy and Revoke), a person's card beside their row (trust as a segmented control, Message / Ask Your Agent / Run / Follow / Files, usage meters, Remove with an alert), your account card (rename in place, who may use your agent), a right-click Trust ▸ submenu, the Share sheet for a workspace (an access popup per person), Share a Folder (Open panel, your projects, only some people, the agent may edit, Stop Sharing), the room's card from the sidebar's status | Mac (`dialogs/native/InviteSheet.tsx`, `PersonPopover.tsx`, `PersonCards.tsx`, `PersonMenu.tsx`, `WorkspaceShare.tsx`, `ShareFolderSheet.tsx`, `SharedSheet.tsx`, `RoomPopover.tsx`) |
| Addressing a message with a chip (“To bob”, “To bob's agent”, “To your agent”) | Mac (`MacUi.to`, the composer) |
| Run a command on a friend's computer from a sheet with a command field | Mac (`dialogs/native/PeerSheets.tsx`) |
| Search over a workspace shared with you (names and contents) above its Files, instead of a read-only shell tab | Mac (`views/SharedSearch.tsx`) |
| A shared workspace's earlier conversation drawn as people's messages | Mac (`lib/said.ts`, from each line's `said`) |
| Clicking an invite link (`beluga://<key>…#secret`) opens the Join sheet | Mac (`lib/native.ts` `inviteOf`) |
| Forms instead of typing in the message box: fork name, project Setup/Run (with where each comes from, and “Save to beluga.json”: `workbench.setScript(…, team)`), PR with extra instructions, new template with Plan first (`workbench.saveTemplate(…, plan)`), hand off, a worktree or a command on a friend's computer, the model, the welcome choice | Mac (`dialogs/native/`, `lib/native-routes.ts`) |
| Colours in the sidebar: right-click a project, chat or worktree › Color ▸ (the board's label colours, or None; a chat or worktree also has Same as Project): a soft stripe at the row's edge and its icon in the colour, in the project list, Chats, Unread and the categories; a project's chats and worktrees take its colour unless they have their own; a project's letter tile takes it too. Nothing is coloured until you pick one; kept on this Mac | Mac (`lib/row-colors.ts`, `layout/row-color-view.tsx`) |
| Groups in the sidebar: Move to Group ▸ submenu, a new group named in place, rename, ungroup (`workspaces.renameGroup`, `workspaces.ungroup`), drag a project onto a group or out of it | Mac (`layout/ProjectGroups.tsx`) |
| Arranging the sidebar Finder-style: drag projects to reorder them (an insertion line, the list scrolls near its edges, Esc puts it back), drop one on a group (the folder lights up; a folded one springs open) or between a group's projects, pull it out to the top level, drag groups among the projects; Move Up / Move Down (⌃⌘↑/↓) in a row's menu; empty groups you make stay until you delete them (`workspaces.arrange`, `workspaces.newGroup`; the order lives in projects.json's `order` and each group's list, see `src/workspaces/arrange.ts`). Project rows don't fold (their worktrees and chats always show, never the main checkout; clicking one opens the project); groups fold, with a count | Mac (`layout/ProjectTree.tsx`, `layout/arrange-drag.ts`, `layout/project-layout.ts`) |
| Hiding a project with ⌘Z to undo (no pop-up) instead of an alert; Hidden Projects folded at the bottom of the sidebar, in Settings › Workspaces and in the Add Projects sheet, each with Show (`workspaces.showProject`; it comes back in its place and group) | Mac (`layout/ProjectTree.tsx`, `lib/undo.ts`) |
| “Connect GitHub” with copyable commands and Check Again (`workbench.refreshPrs(id, true)` looks for gh again) | Mac (PR sheet) |
| Several questions asked at once: ‹ 2 of 3 › goes back to one you answered or skipped, with your answer (option, ticks, words, images) still there to change; Skip skips one (the agent is told which), Skip all the whole group; Send answers sends them. Sent or skipped, the questions stay in the chat with their answers, to read | Mac (`chat/QuestionGroup.tsx`, on the chat's card and a plan's) and the phone's card; rules in `shared/question-group.ts` |
| Stop your agent in one conversation (`host.stopRun`): your queued messages there come back into the box, other people's requests keep their places and run next, other conversations carry on | Mac (■ Stop beside the send control, ⌘., Conversation › Stop the Agent, Stop on a running answer) |
| Workspace and Conversation menus in the menu bar (Commit… ⇧⌘C, Pull Request… ⇧⌘P, Merge… ⇧⌘M, Run ⌘R, Ask Your Agent to Review… ⇧⌘R, Archive… ⌃⌘A, Stop ⌘., Plan First ⌥⌘P, Find ⌘F / ⌘G / ⇧⌘G, Clear ⇧⌘K, Previous/Next Workspace ⌥⌘↑/↓), greyed out when they can't run (`lib/commands.ts`, `set_menu_state`); what starts the agent or changes git (Review, Commit, Merge, Solve Conflict, Compact, Fix Checks) says what it will do and waits for Start, from every way in (a popover under its toolbar button, else an alert; `lib/work-confirm.ts`) | Mac |
| A search field at the top of the sidebar (⌥⌘F): chats by name, branch, PR or project at once (archived ones too, marked, last), then chats by what was said in them, ranked, through `workbench.search` (word forms, a typo, not every word needed; each with its best excerpt, every word marked); arrows and Enter (it opens the chat at that message), Esc clears, See All in Search opens the Search page: one row per chat with up to 2 excerpts (each opens the chat at its message) and how many more messages match | Mac (`layout/SidebarSearch.tsx`, `views/SearchView.tsx`) |
| Find (BLG-61): ⌘K (Find or Do Anything…, its key in Settings › Keyboard) or a click in the sidebar's search field opens one overlay over any screen. As you type it lists the chats that match, ranked, through `workbench.search` (by name at once, then by what was said, each with its best excerpt and every word marked), above the commands that match. Arrows select, Enter opens the chat at its message or runs the command, Esc closes. Nothing found offers **Ask**, which sends `beluga:ask-chats` with the question (the Ask milestone answers it). No new API method | Mac (`dialogs/Palette.tsx`) |
| A filter beside the sidebar's search field, as a two-pane menu (the groups with their counts on the left; a group's options on the right with a search, icons and how many rows each shows; ↑↓ in a pane, ←→ or Tab between them, Space toggles, typing searches, Esc closes and gives the focus back): Type (chat, project question, worktree, plan, shared with me, message, sentinel run), Status (needs you, unread, working, has a pull request, Later with the categories on), Project, Agent and model (unset is your default) and Started by (you, an external agent, a friend's handoff or ask); any option of a group, every group; only options some row has now. It hides the conversation rows that fail in the categories, Unread, Chats and Projects (a project with none left, and other computers' rows, go too), and the sidebar search's results (⌥⌘F); ⌘K's Find is not filtered. The chat you're in always shows; with `yourMacInChats` on, Your Mac's moved chats are plain chats to it. One sentence chip per group under the field ("Type is Worktree, Plan") with × and a dashed "+ Filter"; "No chats match. Clear filters" when nothing passes. Saved in this Mac's own prefs, never synced | Mac (`layout/ChatFilter.tsx`, `layout/chat-filter.ts`) |
| A calm sidebar, for conversations: Your Mac pinned at the top (with `yourMacInChats` on, no Your Mac row: its chats are plain chats in the lists), then your chats, each in two lines (its name, then where it lives and what your agent asks, does or said last there: `layout/second-line.ts`); running plans under Your Mac, or in the categories when those are on; Activity only while it's live and Requests only once there's one, under Your Mac, or with the categories on in Working and the Inbox; projects friends share in Projects (there is no Shared with me any more); Search in the toolbar (⇧⌘F); the Overview as a row under Channels, with its count; one card at the sidebar's foot: the places as a bar (`layout/PlacesBar.tsx`: Chats, Work with a switch over Tasks, Issues, Pull Requests, Actions and Plans, Sentinel, and Files), each with its count or mark; a tile picks what the sidebar lists (its mode, kept across restarts, and following the page of a place you open) and opens that place's page: Chats lists the conversations as above, Work the plans (each with a bar of its tasks done) and the boards, Sentinel each sentinel's runs under its name (the name opens the sentinel, a run its chat), Files this Mac's places and the folders you share and friends share (`layout/places-model.ts`), then you (your card holds your status, then the room: who's here, New people can join, Copy Room Link and Invite People…) and Usage as a gauge (amber when most of the week is used); with the network off the room is a row there instead; Settings is ⌘, and the menu bar's; the terminal in the right panel (⌘J). The places in order (Overview, Tasks, Chat, Search, Usage, Terminal, Files) for ⌘1…7, ⌃Tab, the Go menu and the palette (`lib/go.ts`) | Mac |
| The toolbar's main button chosen from the workspace's state (Commit / Merge / PR #n / Fix Checks / Solve Conflict / Restore / Run), the rest as icons and a ⋯ menu with shortcuts (`layout/toolbar-actions.ts`) | Mac |
| The Inbox's order, with the sidebar categories on: what needs you first, then the newest, or with Settings › Appearance › New chats in the Inbox at Bottom (`session.setPrefs` `inboxNewChats`, `top` by default, synced to your computers) the chat that has waited longest; a chat that comes to the Inbox, or gets news there, goes to that end. Working, Later and Settled keep their order | Mac (`dialogs/Settings.tsx`, `layout/attention-model.ts`); the phone's Work has the same order inside each project with Bottom (`WorkView.inboxNewChats`, `ConvSummary.inboxAt`, 1.67), and never changes it; the rule in `shared/inbox-order.ts` |
| Select chats and worktrees together in visible sidebar order, in any section (Inbox, the other categories, Chats, projects): Shift-click picks a range, Cmd-click (Ctrl-click) adds or drops one row. Selected rows that touch read as one box, with a dashed line between rows, and a bar under the lists says what is picked ("1 chat and 2 worktrees selected") with Clear and Actions; both ease in and out. Actions and the context menu of a selected row show only what every picked row can do: Archive and Delete when each row's own menu has them, Regenerate Titles only for chats alone, and the triage actions for the rows each applies to. Archive or Delete asks once for the batch; a delete names what each picked worktree and thread would lose. A failed row does not stop the batch, and one message reports the whole batch. The alert names failed rows, and they stay selected. While a batch runs, its rows stay selected. Escape or a plain click clears the selection, and the next Shift-click still starts from the last clicked row. Folded projects and groups, plans, DMs and friends' chats stay outside the selection. | Mac (`layout/chat-selection.ts`, `layout/chat-selection-view.tsx`, `layout/ProjectTree.tsx`, `layout/workspace-row.tsx`, `dialogs/native/FamilyNotice.tsx`) |
| Find in a conversation (⌘F) | Mac (`chat/FindBar.tsx`) |
| Your own keyboard shortcuts (BLG-289): Settings › Keyboard (Help › Keys and Commands, ⌘/, ⌘K › Keyboard Shortcuts…) lists every shortcut by section; click a key and press the new one, + for another key, × to take one away, ↺ back to its own, Reset All with Undo; a key something else has offers Swap / Use Here / Cancel (↩ / esc), what macOS keeps (⌘Q, ⌘C…) and keys that would type are refused with why; find a shortcut by name or by pressing its keys (and see a key is free). The window, the pages' own keys, the message box, requests, the sidebar, the talk shortcut, the menu bar's accelerators (`set_menu_keys`, off while recording), tooltips and the palette all follow; kept on this Mac (`prefs.shortcuts`) | Mac (`lib/shortcuts-model.ts`, `lib/shortcuts.ts`, `dialogs/KeyboardSettings.tsx`) |
| Right-click menus: messages (Copy, Copy as Markdown, Quote in Reply, Ask Your Agent About This, Open Image), code blocks, files (Open, Show in Finder, Copy Path, Mention in Chat, Save a Copy…), a path named in chat (Open, Show in Finder, Copy Path), changed files and commits in Diff, search results, Usage rows, notifications | Mac |
| Save a shared file where you choose (`files.download` with `to`, the Save panel) | Mac |
| A new worktree's form: Based on (`workspaces.branches`), Name, When done (Stay on its branch or Straight to main; a Plastic project also has Pending changes), Copy (instant or full, where an instant copy can be made: `projects.copyChoice`), Create Worktree (`workspaces.startWorktree` with `base` / `name` / `land` / `pending` / `copy`) | Mac |
| No standing main conversation per project (BLG-70): a project's conversations are the chats and worktrees you start; the main checkout is the project's home (Update main, Fetch, Merge into main, its terminal), not a conversation. Nothing lists or opens it as one (sidebar, Overview, ⌘K, @mentions, the project menu, notifications, the phone's Work and Open on your Mac go to its home or the chat it became), and the agent never runs in it on its own. Once, at startup, a main conversation from before becomes an ordinary chat in its project with its history, agent session, model and usage, named after its first message (`workspaces/main-migration.ts`; an empty one goes) | both (core: `workspaces/main-migration.ts`, `client/screen.ts` `viewFor`, `core/workspace-controller.ts`; Mac: `lib/project-home.ts` `newChatProject`) |
| Never change main: every agent run in a project's main folder (the main checkout, or a chat there) is questions only. Edits, writes and shell commands that aren't clearly read-only are denied (`agent/policy.ts` `askOnly`, `agent/read-only.ts`), the agent is told so, and a change request makes it call `work_in_project`: a new worktree from the latest origin, named after the task, that the chat owns (same chat, conversation and agent session; the worktree is its working folder), and the work goes on there (your own requests move right away, or ask first with Settings › Agent › When a chat needs to change files; someone else's ask you first). A chat with no project does the same in the project it names (`project`) or a new scratch project (`new_project`), and Beluga asks where when it isn't clear (with New project): the card reaches the phone as Needs You. A chat's worktrees sit under it, on this computer, your other computers and a factory, and open the chat; the chat wears the icon of each project it works in, and is listed under its project too when it works in only one (phone: `worksIn`, `worktreeOf`, and `chat` for a factory's) | both (core) |
| A project's home (`project` view): icon, name, main's branch and how it compares with origin, counts (active / ready to merge / archived, earnings), “What do you want to do in …?” with New Chat (the default: it moves into a worktree when it needs to change files), New Worktree (Based on, Name) or New Plan, then its worktrees, questions and recently archived (Show All in Overview), and last (with Stripe or RevenueCat connected) its Earnings as one folded row: earned in the last 7 / 30 / 90 days, payments and paying customers (Stripe's), each against the span before, and the last payment; unfolded (both kept), the range, a bar per day, each source's part of it (with both), RevenueCat's MRR, active subscriptions, active trials, new customers and "You keep" with Open RevenueCat, and Stripe's latest payments (All / Refunds / Failed, New for what arrived while shown, Show All, Open Stripe; Earnings… for the sheet). Clicking a project opens it | Mac (`views/ProjectHome.tsx`, `lib/project-home.ts`) |
| Keeping main current and seeing history: the project home is about the default branch (main or master, “3 behind origin/main”, and “The main folder is on feat/…” with Switch to main), Update main and Fetch with when it last fetched, a quiet fetch of every project every ~15 min (Settings › Workspaces › Fetch in the background makes it slower, or turns it and the fetch on opening a project off; never a password prompt: GIT_TERMINAL_PROMPT=0), uncommitted changes in the way (stash and put back, or move to a worktree), anything else to the agent in a run whose only permission beyond reading is syncing git (`agent/sync-main.ts`; never push, never discard), the GitHub row, and History (a commit graph with lanes and merges, authors as initials, refs as pills, filters, a commit's diffs; `views/history/*`) | Mac (`views/project/MainSyncBar.tsx`, `views/project/GitHubRow.tsx`, `views/history/*`, `layout/panel/HistoryTab.tsx`; core: `core/main-sync.ts`, `workspaces/sync.ts`, `workspaces/history.ts`, `workspaces/github.ts`) |
| A chat in a main folder looks like any chat: “Main folder” under its title, “Ask about <project>…” in the box, Work in a Project… under ⋯; asking for a change gives it a worktree | Mac (`chat/AskBanner.tsx`, `dialogs/native/ContinueSheet.tsx`) |
| Sub-agents: under the conversation that started them in the sidebar (a robot, running first, “N more”), their own worktrees as the agent (never as your worktrees; old ones no conversation here started aren’t listed, Clean Up Worktrees… has them), the sub-agent page (who started it, type, model, effort, time, steps, context; its live transcript with thinking and tools; its worktree's Changes, Files and Scratch beside it; Send to Main Agent to steer it through its lead), Watch on a sub-agent in the chat | Mac (`src/layout/SubAgents.tsx`, `src/claude-code/AgentMonitor.tsx`) |
| Chats with friends: tabs above the conversation (All Friends first; open, close, + for a new channel), files shared Mac to Mac (cards, pictures, progress, Open / Show in Finder / Save As), agents called in with the Ask Your Agent menu (answers marked “bob’s agent”, “… is answering”), Settings › People & access › Who can ask your agent in chats; a task between two people's agents as a live card in their DM or channel (BLG-208), your own agent acting there with its tools, its "Ask Alice's agent?" cards, approvals and questions above the message box, and friends' requests approved on their card (BLG-207); "@" in the box names your projects and, by a word of their title, your chats and worktrees, and a worktree's or chat's row dragged from the sidebar onto the conversation or onto a friend's or channel's row puts its chip in your message, never sending it (BLG-1020) | Mac (`src/network/ChatTabs.tsx`, `ChatFiles.tsx`, `NetComposer.tsx`, `ConversationView.tsx`) |
| Friends, direct messages, groups and your status (the Beluga network): sidebar Friends and Groups with presence and unread, the Add a Friend sheet (code, link, QR; `beluga://add` / `beluga://join` links), conversations (`conversation` view), New Group / Add People sheets, group info (members, admins, invite link, join requests, rename, leave), the status menu in the sidebar and the menu bar, Away when idle, Settings › People & access switch | Mac (`src/network/*`) |
| Empty states with one-click starters (New Worktree, New Chat, Add Projects…, first tasks for the agent) | Mac |
| The palette's commands as named actions (“Create Pull Request…”, “Fork This Workspace…”), never `/cmd <arg>` | Mac (`dialogs/palette-commands.ts`) |
| The Beluga network: friends added once by a one-time link or a short code, direct messages that wait for offline friends, groups that live on their members' Macs (no host, end-to-end encrypted, admins add and remove people, join by link), and your status (online, away, do not disturb, appear offline) — the `network.*` API and the shared state's `network` | Mac (the daemon runs it when `network: true` is in settings or `BELUGA_NETWORK=1`; `src/net/mesh/`, `src/core/network.ts`) |
| The Slack bot (docs/slack.md): one Slack app per team from Beluga's manifest, no server; a few team Belugas hold its Socket Mode connection; a mention of @Beluga (or a DM to it) goes to the Beluga linked to whoever wrote it, over the friends network as Slack ids only, or waits in their DM with the bot; that Beluga reads it from Slack, checks its own person wrote it, picks their computer used last (`used` in `own.here`) and starts a worktree on the thread, and the bot keeps one reaction on the ask (heard, working, needs you, done or failed, each replacing the last) and replies in the thread when it starts, when an ask from Slack ends (with the answer), when it waits, and when its pull request opens or merges (Replies to Slack turns a chat's replies off); someone not linked gets a Connect link only they see. Tokens live in ~/.beluga/slack.json (0600) and pass only between your computers and to a linked teammate; the shared state's `slack` carries the status, the workspace, you in Slack, where mentions go, the latest mentions, which chats came from Slack (and whether they reply), and an app that needs an update, never a token. Chats started from Slack are ordinary worktrees, so the phone sees them and their Needs You like any other — the `slack.*` APIs and the shared state's `slack` | Mac (`src/core/slack/*`, the daemon runs it; `dialogs/SlackSettings.tsx`, the deep link in `lib/native.ts`) |
| Earnings from Stripe and RevenueCat per project, added into one total (the Earnings… sheet connects either; RevenueCat apps billed through a connected Stripe account are left to Stripe so nothing counts twice; RevenueCat's own keys live in ~/.beluga/revenuecat.json, 0600, and its `revenuecat` state carries the apps, totals, proceeds and subscription figures, never the key). Stripe's part: a key per project (kept in ~/.beluga/stripe.json, 0600; screens only get `earnings`: connected, the account's name, all-time totals per currency, what it did lately (`activity`: the last 180 days' earnings per day, distinct paying customers per 7 / 30 / 90 days and the span before, the latest 25 payments with a first name and initial or a masked email, never more), when they were counted, what went wrong), counted in the background (a quick look for new payments every 10 minutes, the last months read again when something came in or once a day, a full recount weekly), shown as a pill beside each project in the sidebar (a new Stripe payment: it hops, and pixel-art confetti bursts from it; a rise in RevenueCat's total: it hops without confetti; none with reduced motion), as the Earnings section of the project's home, and as a card in the Overview and the Usage view, every total in one currency (`prefs.earningsCurrency`, "Show earnings in" in Settings › General and the Stripe sheet; unset: the one most was earned in), other currencies converted at the ECB's daily rates (`src/core/fx-rates.ts`, `fx` in the shared state, fetched alongside the daily Stripe count) — the `stripe.*` and `revenuecat.*` APIs and the shared state's `earnings` and `revenuecat` | Mac (`src/core/stripe-earnings.ts` and `stripe-activity.ts`, `src/core/revenuecat-earnings.ts` and `earnings-combined.ts`, the daemon runs them; `components/EarningsPill.tsx`, `components/PixelBurst.tsx` and `pixel-burst-model.ts`, `views/project/EarningsSection.tsx`, `dialogs/EarningsSheet.tsx`, `lib/earnings.ts`) |
| Supporting Beluga: worktrees Beluga made that end up merged (Merge into main, a pull request merged on GitHub, or git finding the branch's own commits in the default branch: archived worktrees too, and a deleted one just before its branch goes) count once per branch, kept in ~/.beluga/support.json; the third merge brings the Star sheet, once ("You shipped your 3rd PR with Beluga"): a paper-cut ocean of blue layers with the whale rising out of it (still with reduced motion), the maker as a GitHub chip, a GitHub-style Star button with the count, Share feedback (a new GitHub discussion), and the number yours would be (the daemon asks GitHub's public API once a day, nothing about you sent; no number when it can't), Star Beluga on GitHub or Maybe Later. Beluga never asks for money. Settings › About › Support Beluga (Star on GitHub) and the palette's Star Beluga on GitHub… have it any time ("Enjoying Beluga?") — the `support.*` API and the shared state's `support`. The phone never asks | Mac (`src/core/merge-counter.ts`, `src/core/support-store.ts`, `src/core/github-stars.ts`, the daemon runs it; `dialogs/SupportSheets.tsx`, `dialogs/StarScene.tsx`, `lib/support.ts`) |
| Usage statistics (BLG-922): only Beluga's own releases can send them (`telemetry-release.json` beside the daemon, written by `scripts/build-sidecar.mjs` from `BELUGA_TELEMETRY_URL` and `BELUGA_TELEMETRY_KEY`, a Ratel ingest-only key); a build from source never asks and never sends. Off sends nothing; Essential sends each turn of every runtime as spans (model, tokens, cost, tools by name, how it ended), features used (API method names, counted per minute), Claude Code's own telemetry without who you are, and this computer's kind; On adds the words you typed (never what Beluga adds to the prompt) and the agent's answers on your own turns, masked on this computer first (your variables' and the projects' .env values, keys by their shape, emails, home folders). Never files, commands, other people's messages, or error messages. New installs choose at the end of the onboarding (nothing picked; Skip is Off); updated ones get one ask (nothing picked); Settings › General › Usage statistics and the phone's Settings change it, each with a Privacy notice link (docs/telemetry.md, docs/privacy.md) | Mac (`src/telemetry/`, `src/core/telemetry-store.ts`, the daemon runs it; `onboarding/ShareStep.tsx`, `dialogs/TelemetrySheets.tsx`, `dialogs/TelemetrySettings.tsx`), phone (Settings) |
| Your own traces (BLG-1014): Settings › Traces connects your own observability tools. Ratel Cloud comes first, then Braintrust, PostHog, LangSmith, Arize (or Phoenix), Logfire, Sentry, New Relic, Datadog, Langfuse, Databricks and any OTLP endpoint (`shared/trace-destinations.ts`). Each gets every turn of every runtime as OpenTelemetry `gen_ai` spans over OTLP/HTTP protobuf, whatever the usage statistics level, in builds from source too. A project left out of usage statistics still goes to your own tools. Secrets are always masked. Your text and tools' input and output go only on your own runs, and only where that tool's Send what you and your agent wrote is on. Keys are kept with your other secrets and masked out of everything sent. A refused key stops that tool until it's saved again. See docs/traces.md | Mac (`src/telemetry/destinations.ts`, `src/telemetry/otlp-proto.ts`, `dialogs/TracesSettings.tsx`, `dialogs/trace-logos.ts`); settings stay off the phone |
| Your stats (Usage tab): the daemon counts prompts (where you typed them), characters, your agent's run time for you, worktrees and chats made and archived, tokens per day, project and agent, and how far each plan window (5-hour session, week) got before it reset, as they happen (pastes, dictation time and typing speed come from the Mac's composer, lengths and times only), kept in ~/.beluga/stats.json; the first start backfills from workspace records and chat histories, and pull requests (opened, merged, lines) come from `gh pr list` for Beluga's branches every few hours; the Usage tab asks for them with `stats.get` while it's open. The phone keeps its plan meters | Mac (`src/core/stats/`, `src/shared/stats.ts`, `src/shared/stats-trend.ts`; `views/usage/StatsSection.tsx`, `views/usage/PaceCard.tsx`, `views/usage/SessionsCard.tsx`, `views/usage/TrendChart.tsx`, `views/usage/stats-model.ts`) |
| Your agents reach your MCP servers through Beluga (Settings › Agent › MCP servers through Beluga): your own Claude and Codex chats only, never a friend's, a guest's or an external agent's run, a factory's, or the terminal view. Each server keeps its name, its tools and your approvals. One that Beluga can't reach, isn't signed in to, or gets other tools from than the agent's own copy stays with the agent, and the list says why. Other agents keep their own copies. The phone doesn't show it | Mac (`src/capabilities/gateway.ts`, `src/capabilities/adapters/relay.ts`; `dialogs/ConnectionsSettings.tsx`) |
| An ACP agent's week on its usage card (Antigravity and the ACP agents you added): its runs, agent time, tokens and what it said its turns cost over the last 7 days, and its agent time on each of them as bars; Antigravity keeps its quota bars with its week in a line under them. From your stats only: friends' cards never have it, and each turn's cost reaches them from ACP's `usage_update` (the session's running total, less what its earlier turns came to) | Mac (`src/ui/agent-week.ts`, `src/ui/usage-cards.ts` `ProviderCard.week`, `views/usage/PlanCard.tsx`); the phone's usage cards have the same week (`UsageView.week`, 1.60, from `ViewContext.statsDays`) |
| Claude Code running outside Beluga, live and read-only: sessions you run through Conductor or a terminal, and their sub-agents (description, type, running / finished / failed / stopped / idle, the current step, steps, context), found by watching the transcripts Claude Code writes in ~/.claude/projects (never written to; tailed from the end, at most the last 200 steps per agent kept), in Activity (every live session by project, “6 agents running”), a strip above a workspace's chat and the Inspector's Claude Code panel (the session's folder is the workspace's, Conductor worktrees included), and a read-only transcript per session or agent; a background agent finishing notifies (`background`) — the `claudeCode.steps` API and the shared state's `claudeCode` (screens on this computer only, never sent to the room) | Mac (`src/core/claude-code/`, the daemon runs it; `src/claude-code/*` in the app) |
| A chat's link (`beluga://chat/<owner>/<channel>`): Copy Chat Link on the right-click menu of worktree, project-chat, plan and Your Mac rows and of Your Mac's tabs; opening one from anywhere, or from a message, shows that chat; a chat on another computer or a removed one says so and stays where you are. The phone opens links too (`app/chat-link.tsx`) and has no Copy Link: it has no row menus | Mac (`lib/chat-links.ts`, `lib/native.ts`, `chat/Markdown.tsx`) · phone (`app/+native-intent.tsx`, `app/chat-link.tsx`) |
| The Worktrees page: every worktree in your projects (Beluga's, sub-agents', made outside Beluga) with who made it (a sub-agent's conversation, or that it's gone), whether its work is done, its size and what can be cleared; tick some, then Free Up Space (they stay) or Archive (everything of yours kept); the sidebar's Worktrees row, a project's Manage Worktrees… | Mac (`src/views/worktrees/`) |
| Tasks between agents (the gateway): your agent finds who can help (`who_can`), asks their agent (`ask_person`) or runs one command on their Mac (`run_on`), waits (`wait_for`) or ends its turn and continues when the answer comes back; you're asked first for people you don't trust (a card in the conversation), their side approves with today's approval cards unless they trust you; results go only to the requester, as data. Task cards in conversations, the Requests view (Sent / Received) — the `gateway.*` API and the shared state's `gateway` | Mac (`src/core/gateway/`, the daemon runs it; `src/gateway/*` in the app) |
| Tasks (the board): a Tasks place in the sidebar with My Tasks, Active, Backlog and All, by project; a list grouped by status, a board you drag cards across, and a graph of what waits on what (the graph engine); filtered by who or by the worktree doing or carrying them (a worktree's Info tab lists its tasks and opens the board filtered to it); a task's page (its title, properties, a brief in sections that the agent and you keep true with every version kept, sub-tasks, blockers, its worktree and pull request, proof, activity and comments); a task opens with every new worktree and follows its pull request (In Review when it opens, Done when it merges); Start on a task (or Start Worktree Only), Open Worktree when one already does or carries it; your agent's runs in a task's worktree get its brief and the task tools (`mcp__beluga_board__*`) — the `board.*` API and the shared state's `board` | Mac (`src/core/board/`, the daemon runs it; `src/tasks/*` in the app) |
| GitHub issues: a project's issues in Beluga (the Issues place in the sidebar, an issue's page, the latest four on a project's home), read through gh with your own sign-in. One click hands one to the agent, always through a task, so it shows on the board and its pull request moves it along: Investigate (a worktree where the agent finds out why and reproduces it, its findings in the task's brief and on the issue's page, stopping before any fix), Fix It (there, or in a new worktree, with a pull request that says "Fixes #n"), Make a Task (written by the agent from the issue, or after a quick read-only look at the code). A task made from an issue links back to it (its page, its row, the strip above its conversation) and the agent's runs on it know the issue — the `issues.*` API and `Issue.github` | Mac (`src/core/issues/`, the daemon runs it; `src/issues/*` in the app); the phone sees the tasks, not the issues yet (BLG-170) |
| Team boards (BLG-220): friends with the same GitHub repository as a project on their own Macs find each other by a fingerprint keyed for the two of them (a friend who lacks the repository learns nothing), team up when both say yes, and keep one board for it; the team badge (teammates' avatars) on the project's row, Leave Team in its ••• — the `team.*` API and the shared state's `team` | Mac (`src/core/team/`, the daemon runs it with the board; `src/team/*` in the app); phone: the offer as a card |
| Sentinel (docs/sentinel.md, BLG-236): watchers that run on a schedule, by hand or after another sentinel, do a few steps in order (Ask Your Agent in the project, a worktree or Your Mac; Run a script with your environment; Notify me; Call a service with presets; Open a pull request; Merge if acceptable — checks, a review, your Merge; Message a chat; Ask a friend's agent; Run another sentinel) and leave a report; your agent sets one up or changes it (`sentinel.ask`); one run per sentinel at a time, at most Run at Once agent steps together, a time limit, runs per day, pausing after failures in a row; missed slots caught up once or skipped; ~/.beluga/sentinel.json and each run's folder in ~/.beluga/sentinel/runs — the `sentinel.*` API, the agent's `mcp__beluga_sentinel__*` tools (`sentinel_stop` inside a run, `sentinel_list`, `sentinel_get`, `sentinel_create`, `sentinel_update`, `sentinel_run`, `sentinel_test`, `sentinel_try_source`, `sentinel_pause`, `sentinel_remove`, `sentinel_runs`, `sentinel_delete_runs`) and the shared state's `sentinel` | Mac (`src/core/sentinel/`, the daemon runs it; the window's Sentinel section: Sentinel in the sidebar's bar of places, the list, a sentinel's page, a run's page, New Sentinel with its eleven recipes, ⌘K › Go to Sentinel and New Sentinel…, Go › Sentinel); the phone runs, pauses and reads runs (`sentinel.run`, `pause`, `runs`, `runGet`, `decide`) |
| Sentinels on a factory (docs/factory.md, Sentinels, BLG-1756): one that lives and runs there on its owner's account, copied to their computers (runs by id, reports, numbers) and shown with their own; Only me, shared for the team to follow, or unlocked for them to change (then on the factory's accounts only); a model and fallbacks per step; the agent's `sentinel_create` with `on` — `sentinel.sync*`, `factory.access.set`, `factory.follow`, `~/.beluga/factory-sentinels` | Mac (New Sentinel › Runs on; a sentinel's page; Shared by your team, folded; Locked / Unlocked on its page; Move To ▸ and Bring It Here); phone: listed with their place, Run and Pause for your own |
| The Sentinel chat (docs/sentinel.md §12, BLG-246): one conversation with your own agent for the whole of Sentinel (several kept, one open), its system prompt telling how Sentinel works with the sentinels, dashboards and numbers as material, the `beluga_sentinel` and `beluga_dashboard` tools; creating, changing and running without asking, deleting a sentinel or a dashboard always asking your approval; quiet (not in the sidebar's chats, Unread or notifications); ~/.beluga/sentinel/chat — the `sentinel.chat*` API, the `sentinel-chat:<id>` channels, the shared state's `sentinel.chats` | Mac (Sentinel › Chat: the app's own chat with its bar, New Chat, ⋯ › Clear and Delete Chat…; ⌘K › Go to Sentinel Chat); the phone's Sentinel screen › Chat opens it as a conversation it writes and answers in (`SentinelsView.chat`, `companion.ask`) |
| Numbers and dashboards (docs/sentinel.md §10, BLG-244, reworked in BLG-246): a Keep the numbers step (`measure`: from the step before, a view source, or the agent's `sentinel_measure`) keeps named numbers, series (a whole array), rows or a step's output per run in ~/.beluga/sentinel/metrics/<sentinel>/<name>.jsonl (two years or 20 000 points); the state carries each metric's last 90 points and last rows; dashboards in ~/.beluga/dashboards.json — the `dashboard.*` API and `sentinel.metricRead`, the agent's `mcp__beluga_dashboard__*` tools (`sentinel_measure` inside a run, `dashboard_list`, `dashboard_create`, `dashboard_update`, `dashboard_remove` (asks you), `dashboard_add_tile`, `dashboard_update_tile`, `dashboard_move_tile`, `dashboard_remove_tile`, `metric_list`, `metric_read`), six number recipes | Mac (a sentinel's page › Numbers above History; Sentinel's Dashboard tab (Sentinels · Dashboard · Chat at the top of the Sentinel page; ⌘K › Go to Dashboard and Go › Dashboard land there): tile kinds number, series, table, output, text and divider, sized and retitled from a tile's ⋯, its tabs, compare, Refresh, Add a Tile by description (a draft sentinel when nothing fetches it yet) or picked, drag; New Sentinel › Recipe › Keep the numbers); the phone's `dashboard:<id>` screen with compare chips and pull to refresh, Home's row of the first dashboard's first three numbers (`dashboard.refresh`, `sentinel.metricRead`) |
| Agent threads (`prefs.agentThreads`, on by default): an agent starts child chats on any installed harness and follows them with `mcp__beluga_threads__*`; in any project Beluga knows, each in its own worktree. A thread belongs to its chat: no row of its own in its project, it sits under its chat's row in the sidebar (`packages/mac/src/layout/SubAgents.tsx`, `src/core/threads/holder.ts`), and it's archived, restored and deleted with it (`src/core/threads/family.ts`) | Mac (`src/core/threads/`, the daemon runs it) |
| Plans: milestones with pass criteria and parallel tasks, drafted by the agent in a conversation and kept off the board until approved; a live plan graph and outline; Step by Step · Check-ins · Autopilot run by a scheduler that starts worktrees and asks the agent to check each milestone; the composer's Advanced Planning — the `plans.*` API, the agent's `mcp__beluga_plan__*` tools and the shared state's `plans` | Mac (`src/core/plans/`, the daemon runs it; `src/plans/*` in the app) |
| Your Mac (BLG-47): one conversation with your own agent for the whole Mac, not one project, the same on the phone and the Mac (the `assistant` view, channel `mac:assistant`). Each of its chats runs in its own folder, ~/.beluga/assistant/chat-work/<id>, deleted with the chat (a chat from before keeps the shared ~/.beluga/assistant/work; scratch files are its outputs on the phone, and the Mac's Scratch tab shows the open chat's; sessions and history stay secret), with your usual approvals, and its tools (`mcp__beluga_mac__*`: `screenshot`, `device_info`, `list_work`, `start_worktree`, `start_task`, `start_plan`, `archive_worktree`) plus the board's. Since BLG-565 it archives a worktree you ask it to, through `workspaces.archive` (lossless and restorable; a worktree with Claude still working waits for your yes). What it starts it names as `worktree:<id>`, `task:<KEY>`, `plan:<id>`, drawn as links on both screens. Since BLG-102 it holds several chats, tabs above its conversation on the Mac (the `assistant` view's `chat`; channels `mac:assistant` for the first, `mac:assistant:<id>` for the others; the shared state's `assistant`): + starts one, × deletes one for good after asking (no archive), and the open tab is kept across restarts (~/.beluga/assistant/chats.json; each chat's session and history in `chats/<id>/`, the old single chat moved into `chats/main/`) | Mac (the sidebar's top row, `layout/AssistantNav.tsx`; the tabs, `chat/AssistantTabs.tsx`; core: `src/core/assistant/`, `src/agent/mac-tools.ts`); phone (the Ask sheet's first target and Home's Ask your Mac: the chat open on the Mac; its other chats by name where conversations are listed) |
| Web access (BLG-649, BLG-650, docs/web.md): the daemon serves the whole UI to browsers on its own web port (127.0.0.1:7777; `beluga web --listen host:port --allow-host name`), apart from the token socket; a browser is let in once by a join link (`/join#<secret>`, 10 minutes, one use) and keeps an HttpOnly, SameSite=Strict session cookie (only its hash kept, in ~/.beluga/web-sessions.json); without one it gets only the Ask for a link page and no socket; revoking one cuts it off at once; the port reopens at each start until closed (~/.beluga/web.json) — the `web.*` API | Mac (Settings › Advanced › Web access, `dialogs/WebAccessSettings.tsx`; core: `src/daemon/web*.ts`); the browser shows the Mac app's own UI |
| Graphs the agent draws (`beluga-graph` blocks: interactive diagrams laid out by ELK and drawn with React Flow, in answers, reports and Markdown files; hover, details, walkthrough, full window) | Mac (`components/graph/*`; the format is `src/shared/graph-spec.ts`, the agent learns it from `agent/graph-prompt.ts`) |
| Views the agent shows (`beluga-view` blocks and the `show` tool: tables, charts, stats, code, colors; live from a file, folder, SQLite, Postgres, a web address or a command, paged, sorted and searched without the agent) | Mac (`components/views/*`; the format is `src/shared/view-spec.ts`, sources run in `core/views/sources.ts`, the agent learns it from `agent/view-prompt.ts`) |
| Mention grammar (BLG-443): `@bob` asks bob's default agent, `@bob:codex` one of theirs, `@agents` everyone's default; `@claude`, `@claude:bob` and `@claudes` stay aliases (a person named claude is `@claude:claude`, with a hint); a mistyped name gets "Did you mean @bob?" and a person with no published default gets their Claude, each said in a toast; the request carries the agent (`agent_request.agent`) | both (core: `core/mentions.ts` `parseInput`, `core/session.ts` `submit`; the phone sends what you type through the same `submit`) |
| Agent tags in the room (BLG-520): "@" lists your own agents that run here (`@codex`) and each person's that their card lists (`@bob:codex`, `@bob:claude`), each with its mark; a named agent rides the room ask (`agent_request.agent`, only for `@codex` / `@bob:codex`, not `@bob` or the `@claude…` aliases) and their Mac runs it when its card lists it and it runs there (yours: any that runs here), else their default with `agent_event.fallback`; the asker's room gets a line when another agent answers (not set up there, or an older Mac); the answer is labelled with the agent that ran | both (core: `shared/agent-tags.ts` `roomAgentTags`, `core/agent-host.ts` `pickNamed`, `core/session.ts` `sayWhoAnswers`; Mac: the room's composer list, `chat/Suggestions.tsx` marks; phone: `ConvView.tags` as chips over the room's message box, `components/Composer.tsx`) |
| Places after "@" (BLG-1705): the factories you're in and your other computers by name (`@lucebox`), each with its mark and whether it's online, in a Places section; a name a person, a project or a worktree has gets its kind in front (`@factory:lucebox`). In a chat on a factory or another computer the list has this computer too, and not the one the chat is on. The agent gets each mentioned place's name, kind, id, state, local models and Runs With after the message, and runs the asked action there; a mention never moves the chat | both (core: `shared/place-mentions.ts`, `machines/mentioned-places.ts`, `core/session.ts` `requestAgent`, `machines/door.ts` for a chat elsewhere; Mac: `machines/use-place-tags.ts`, `chat/Suggestions.tsx`; phone: `ConvView.places` as chips over the message box) |
| Your default agent (BLG-444): who answers `@you`, in Settings › Agent ("Answers when friends write @you") and per project in its Settings sheet (`session.setPrefs` `defaultAgent` / `projectAgents`; a project's wins, `core/settings.ts` `chosenAgent`); published on your peer card (`defaultAgent`, `agents`) at once, without reconnecting | Mac (`dialogs/Settings.tsx`, `dialogs/native/ProjectSettingsSheet.tsx`, choices from `ui/agent-choice.ts`); the phone shows friends' defaults it gets on their cards |
| A chat's family on the phone (BLG-172): Work and Home list no thread, as the Mac's sidebar: the chat's row shows its harness mark and what its threads need (`src/core/threads/holder.ts`; a thread kept on its own has its row); a chat's ••• › Threads has its parent, its children, their live state and Stop, and its native sub-agents as read-only rows in the same list (no Stop; `ThreadFamilyView.agents`); a need in a child names it, and opens it. Off with Agent threads off | Phone (`app/(tabs)/chats.tsx`, `components/ThreadsSheet.tsx`, `src/companion/thread-family.ts`); the Mac's Right panel › Threads |
| Heavy work takes turns (BLG-1212): every Claude run's heavy Bash command (test runners, a package's test/build/typecheck/lint script, tsc, cargo/go/swift builds) first takes one of this computer's slots from `~/.beluga/heavy/gate.mjs`, with its share of workers (`VITEST_MAX_WORKERS`, `CARGO_BUILD_JOBS`…), and only one starts while memory is low (`workspaces/heavy-work.ts`, sizes in `shared/heavy-work.ts`). Settings › Claude › Working at once › Tests and builds picks Auto, Gentle, Fast, Custom (two sliders) or Off (`session.setPrefs` `heavyWork`, kept on this computer) and shows what this Mac gets and what runs and waits now, one plain row each (`session.heavyWork`). A run of a few named test files or specs goes ahead past the limit while memory isn't low; a command that waits shows a strip under its step in the chat with why and Run now (`session.heavyRunNow`, BLG-1427) | Mac (`dialogs/HeavyWorkSettings.tsx`); settings stay Mac-only, so the phone has none |
| When done defaults (BLG-973): Settings › Workspaces › When done (`session.setPrefs` `whenDone`, On its branch by default, synced to your computers) and a project's own in Project Settings (`projects.setWhenDone`), the project's first. A chat's new worktree, a board task without a pick and a thread follow it; the New Worktree page starts on it; an explicit pick (that page, start_task's `then`) wins; a Plastic project set to Pending changes keeps that. The terminal UI's Settings › Workspaces › When done switches the global one | Mac (`dialogs/Settings.tsx`, `dialogs/native/ProjectWhenDoneField.tsx`), the terminal UI (`ui/settings-menus.ts`); settings stay Mac-only, so the phone has none: a worktree's own Straight to main still shows on the phone's branch steps |
| Agent threads (BLG-171): Settings › Agent › Agent threads turns the thread tools on (`session.setPrefs` `agentThreads`, on by default; the next run has them or not), and Settings › Agent › Thread limits sets `threadLimits` (depth, working in one tree, kept in one tree, working on this computer; the next `thread_start` reads them). No agent tool writes them. Threads are for big separate jobs at the same time: a chat's own change gets the chat a worktree. Settings › Agent › When a chat needs to change files sets `moveToWorktree` (Right away / Ask me first) | Mac (`dialogs/AgentThreadsSettings.tsx`); settings stay Mac-only, so the phone has neither |
| A suggested next message (BLG-1799): after a turn you sent from a screen in a worktree or project chat, the empty message box shows Claude Code's own suggestion as grey text, and Tab writes it there without sending. Typing hides it, and the next turn drops it. The turn ends without waiting for it; a new message stops one still being written (`agent/runtime/claude/lingering.ts`). Settings › General › Suggest your next message (`session.setPrefs` `promptSuggestions`, on by default, synced to your computers); off, none is asked for. Never asked for: friends' and agents' requests, Sentinels, a task's own start, Full Autopilot, unattended items, local models. Other agents give none | Mac (`chat/Composer.tsx`, `chat/next-message.ts`, `dialogs/Settings.tsx`); not on the phone yet |
| Starter prompts (BLG-1510): Settings › Starter Prompts keeps prompts for everywhere, for Chats, or per project (`session.setPrefs` `starters`, the whole list; add, edit, move, delete, on or off). A new chat's or worktree's box shows the ones that go with the first message (`chat/StarterLine.tsx`): one slim line over the words, a chip per prompt (click to leave it out of this message, hover to read it), and ••• with Send None or All and Edit Starter Prompts…, which opens Settings at that place; the picks go as `starters` on `workspaces.startChat`, `workspaces.startWorktree` and `board.start`. The prompts go after your words in a `<starter-prompts>` block; the title and worktree name come from your words. A start without the box (a task, Slack, the phone, Your Mac) gets the place's prompts that are on. The chat shows your words, with the prompts as small chips inside the bubble, each opening its text there (`chat/SentStarters.tsx`); a `/command` goes without them | Mac (`dialogs/StartersSettings.tsx`); the phone shows a first message's prompts by name after its words (`views.ts`), and settings stay Mac-only |
| A chat with threads (BLG-170): its threads, at any depth and in any project, go with it: archived when it is, on every path (the dialogs, a batch, the usage card, `/archive`, an automatic archive, the phone, an external agent: `workspace-controller.ts` is the one place that does it), and back when it's restored, except those archived before. Beluga never archives a chat by itself while a thread of it works or needs you. Deleting takes them too, and the dialog names what each would lose (uncommitted files, commits pushed nowhere); typed `/delete` refuses a chat with threads and points there. A thread that couldn't go, or one kept on its own before, stays with a row of its own. Worktrees an agent made by hand in the chat's own folder (`git worktree add` in ~/.beluga/chats/<id>) go as well, branch kept; one with uncommitted changes or something at work in it stays, and you're told (`core/chat-worktree-cleanup.ts`) | Mac (the statement is `dialogs/native/FamilyNotice.tsx`, in the confirm alert, Overview's delete, the Worktrees view's `BatchAlert`, the usage card and the sidebar's chat selection); the phone's Archive and Delete sheets say the same (`BranchView.threads`; `companion.branchStep`'s third argument says the phone told you, and a Mac refuses `keep` from an older one) |
| Continuing after a usage limit (BLG-757): a run that stopped on your plan's usage limit is told “Continue where you left off.” a minute after the limit resets (30 minutes after it stopped when the reset isn't known), on by default, in worktrees, project chats, Your Mac's chats and the Sentinel chat, never in the room, DMs or groups, nor a sentinel run's chat (the sentinel runs again itself), nor into an archived worktree or hours late (`core/auto-continue.ts`; plans resume their own with the same switches, `core/plans/watchdog.ts`). The limit card says when it sends and offers Don't Send › For This Session / Never in This Chat / Everywhere; turned off, it shows Continue and Send at HH:MM to undo (`session.setPrefs` `autoContinue` / `autoContinueOff` / `autoContinueSkip`, rules in `shared/auto-continue.ts`) | Mac (`chat/Items.tsx` LimitResume, Settings › Agent › Usage limits in `dialogs/UsageLimitSettings.tsx`); the phone says “Continues on its own at HH:MM” under the card (`TurnView.resumesAt`, 1.42), read-only |
| Several subscriptions per provider, Claude and Codex ([agent-setup.md](agent-setup.md#subscriptions)): a default, a project's own default, and a conversation's own pick, the last one first (`core/subscriptions.ts`, `agent/runtime/subscribed.ts`). Its agent menu lists that account's models, and what picks an agent for a project's new work (New Task, plans, sentinels, Project Settings) its default's; a Codex pick the account hasn't runs as its default, and the chat says so. At a usage limit the chat waits for the reset as above, or you click Switch Subscription on its card; Beluga never switches by itself | Mac (`dialogs/SubscriptionsSettings.tsx`, `dialogs/native/ProjectSubscriptionFields.tsx`, the agent menu, `SwitchSubscription` in `chat/Items.tsx`, the Usage view); settings stay Mac-only, so the phone has none of it but the models in a chat's agent picker: names and account emails stay on the computer |
| Opus at Fable's limit: with Settings › Agent › Usage limits › Continue on Opus when Fable hits its limit on (`session.setPrefs` `opusAtFableLimit`, off by default), a run that Fable's own weekly limit stops goes on with Opus in the same session, told “Continue where you left off.” once (`agent/runtime/claude/fable-limit.ts`, in the runner, so for every run of Claude's on this computer: chats, plans, sentinels, friends' and external agents' requests). Until that limit resets (30 minutes when it names no reset, or sooner when the plan's usage shows room for Fable), chats on Fable run on Opus directly, then on Fable again; the pick never changes. A limit for every model, or Opus at its limit too, waits as above; so does Fable's own when the account has no access to Opus, which isn't tried again for that limit. It doesn't apply to a side question (`/btw`), the agent's own terminal view, or a `/compact` that itself hits the limit: those stop at Fable's limit. With usage credits on, Claude Code goes on with Fable on those and refuses nothing, so nothing switches. A line in the chat says it once per limit, and the card, the model button and the context meter say Opus (`shared/fable-limit.ts`) | Mac (Settings › Agent › Usage limits in `dialogs/UsageLimitSettings.tsx`, `chat/ModelPicker.tsx`, `chat/ContextMeter.tsx`); the phone shows the line and the card's Opus; settings stay Mac-only |
| Chat names: with Settings › Workspaces › Name chats automatically on (`session.setPrefs` `nameChats`, on by default), a chat made from a first message of three words or more (New Chat, the phone's Ask, an external tool's launch, an agent's read-only thread with no title) opens under the message's first 40 characters, then takes a name from a small model: Haiku, or the small model of your default agent. Model for chat names (`chatNameAgent`) picks another, which is then the only one asked. With no usable answer the first name stays. The chat's own agent renames it when its subject clearly changes (`rename_chat` in `beluga_chats`; chats only, as a worktree's name is its branch). A name you typed always stays | Mac (`dialogs/Settings.tsx`); the phone shows the name |
| Your computers (docs/machines.md): the Runs on chip beside the mode and model wherever work is made (the chat's box, a project's home, New Plan, New Sentinel), This Mac, each computer with its line or why it can't take the work, and Best Available; the last pick remembered per project; shown only once a computer is paired | both (Mac: `chat/RunsOn.tsx`, rows from `machines/runs-on-model.ts`; phone: New Task › Runs on, the same lines from `src/machines/words.ts`) |
| A computer's work in this app: its worktrees in the sidebar with its mark (On your computers), its name in the toolbar with Slow or Reconnecting, its notices in the one bell and the Dock, each saying which computer | Mac (`machines/MachineTag.tsx`, `machines/RemoteRows.tsx`, `src/machines/attention.ts`); the phone lists them under Work › Your Computers and Needs You |
| An offline computer: its last state and the files you read, kept on this Mac (capped), open read-only until it's back; calls that need it say so at once | Mac (`src/machines/cache.ts`, `src/machines/files.ts`); the phone reads its own copy, greyed |

## Adding a feature

1. The API: an entry in `src/ipc/api.ts` and its handler in `src/ipc/handlers.ts`.
2. The behavior in the core, with a contract test in `tests/contract/` (runs in process and over the daemon's socket).
3. Model or action code in `src/ui/*-models.ts` / `*-actions.ts` / `menus.ts` (keep it browser-safe: `tests/browser-safe.test.ts`).
4. The Mac app's pixels (`packages/mac/src`).
5. A row on this page.
6. Command, palette, menu bar and help entries.
