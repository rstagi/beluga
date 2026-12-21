# Plastic SCM (Unity Version Control) projects

How Beluga works with a project shared on Plastic SCM instead of GitHub (updated 2026-12-12).

> [!TIP]
> A Plastic project (a folder with `.plastic` and no `.git`) uses Plastic for everything: each task is its own Plastic workspace on a child branch, merges run on the Plastic server, and there is no git anywhere. Git worktrees are an opt-in in Project Settings › General › **Tasks use**. Beluga never asks for a password: it runs `cm` with the login the Plastic client already has.

## Contents

- [Which mode, and why](#which-mode-and-why)
- [Adding a Plastic project](#adding-a-plastic-project)
- [A task in Plastic mode](#a-task-in-plastic-mode)
- [Pending changes mode](#pending-changes-mode)
- [The board](#the-board)
- [Plans](#plans)
- [Code reviews](#code-reviews)
- [Sharing](#sharing)
- [External agents](#external-agents)
- [Git worktrees (the opt-in)](#git-worktrees-the-opt-in)
- [On a computer with no git](#on-a-computer-with-no-git)
- [Limits](#limits)

## Which mode, and why

| Project folder | Tasks use | Where the work goes |
|---|---|---|
| `.plastic`, no `.git` | <b style="color:#4ade80">Plastic</b> (default) | Each task's own branch on the Plastic server, merged there |
| `.plastic`, no `.git`, and Tasks use › Git worktrees | <b style="color:#fbbf24">Git worktrees</b> | Git kept in Beluga's folder; main is checked in to Plastic |
| `.plastic` and `.git` | <b style="color:#fbbf24">Git</b> (the folder's own) | As a git project; Check In shares main on Plastic |
| `.git` with a GitHub remote | <b style="color:#9ca3af">GitHub</b> | Unchanged: pull requests |

**Why Plastic by default:** teammates see each task's branch and changesets in the Plastic client as the agent works, merges and code reviews happen where the team already looks, and nothing copies a large Unity workspace into git.

Beluga finds a Plastic-mode project with `isPlasticProject` (`src/workspaces/discovery.ts`): a `.plastic` folder, no `.git`, and not inside Beluga's own folders. The project's main folder is the owner's Plastic workspace. Beluga reads it (`cm status --header`) and updates it after a merge. It checks in there only when you ask, for a task in [pending changes mode](#pending-changes-mode).

## Adding a Plastic project

Add the folder in the Add projects sheet (`projects.add`). No git repository is made. The row says what happened:

| Situation at add | Tasks use | What the Add row says |
|---|---|---|
| `.plastic`, no `.git`, `cm` found and signed in | <b style="color:#4ade80">Plastic</b>, full workspace per task | "Each task gets its own Plastic workspace and branch." |
| Same, heavy project (1 GB or more, at least half of it art) | <b style="color:#4ade80">Plastic</b>, code only | "…code only: art files are left out, so Unity can't open a task folder. Full copies: Project Settings." |
| Same, on a disk that clones (a Dev Drive, APFS), light or heavy | <b style="color:#4ade80">Plastic</b>, instant copy | "…workspace and branch, copied in seconds." |
| `cm` not installed | <b style="color:#f87171">Not added</b> | "Install Unity Version Control (cm), then Add again. Or use git worktrees (a full git copy)." |
| `cm` can't read the folder (`cm status --header` fails: not signed in) | <b style="color:#f87171">Not added</b> | "Sign in to Unity Version Control, then Add again." |
| `cm` reads the folder but not the server's branches (offline) | <b style="color:#4ade80">Plastic</b>, on its current branch | The usual row, with no branch picker; no error toast (`projects.plasticBranches` is a quiet call) |
| `.plastic` and `.git` both there | <b style="color:#fbbf24">Git</b> | "Tasks use this folder's git. To use Plastic instead, open Project Settings." |
| The owner picks Git worktrees | <b style="color:#fbbf24">Git</b>, kept outside the folder | "…The first add takes a while." |

The texts live in `addedLine` (`src/shared/copy-choice.ts`); for a Plastic-mode project the row also names the branch ("…workspace and branch, from /main/dev.").

**Worked on branch.** Before a Plastic-mode folder is added, its row asks which branch its tasks start from and merge into (`projects.plasticBranches`: the main folder's branch and the server's, newest first, at most 200, one `cm find branch "order by date desc limit 200"`). **Current branch** (the default) follows the main folder, as before. A fixed branch is kept in your own settings (`projects.json`, not `beluga.json`) and the Add row sets it (`projects.setWorkedOn`) as soon as `projects.add` answers. The added row's ••• › Worked on Branch and Project Settings › General › **Worked on branch** change it later (`projects.setWorkedOn`; a branch the server lacks, or a name with a space, is refused with what to do: rename it in Plastic, or pick another). The manager's `workedOn(project)` gives the branch to new tasks, plans and their merges: the fixed one (asked fresh: gone from the server, a new task says "Plastic has no branch … now"), else the main folder's. With a fixed branch, where the main folder is (another branch, a changeset) doesn't matter. Open tasks keep the branch they began from; the merge sheet names both. The project's `base` is the worked-on branch; the main folder's row and Update from Plastic keep its own. The New task draft's Based on lists the server's branches (`workspaces.branches`), the worked-on one first: a pick applies to that task only.

Project Settings › General › **Tasks use** (`projects.setTasksUse`) switches between Plastic and Git worktrees. It is offered only for a project with no git remote (one shared through GitHub keeps its own `.git`), and refused while the project has tasks of the other kind (archived ones too: the refusal names them and says they are in the Archive), or while git's main has commits Plastic doesn't have. The Add row's line follows the choice. Switching back to Plastic puts the git copy aside (renamed, never deleted).

## A task in Plastic mode

All of it is in `src/workspaces/plastic-tasks.ts`, driven by the workspace manager. Tests use an in-process fake `cm` (`tests/fake-cm.ts`).

### Making a task

1. Take the worked-on branch `P` (above): the fixed one, else the main folder's (`cm status --header`). With no fixed branch and the main folder pinned to a changeset, `P` is that changeset's own branch (`cm find changeset where changesetid=N --format={branch}`), and the task starts at its head. Only when cm can't say that branch does Beluga refuse: "Switch the main folder to a branch in Plastic first." Check-in and merge still refuse on a pinned main folder, and their error names the branch to switch to. A branch picked in Based on stands in for `P`.
2. Make the child branch `<P>/beluga-<task>` (`-2`, `-3`… when the name is taken).
3. Make a workspace for it in Beluga's tasks folder (`cm workspace create`) and switch it to the branch.
4. Code only: a root `cloaked.conf` with the art types is written before the first switch, so art isn't downloaded, and it stays, so later updates (a rewind) bring no art either. Bring Them In deletes it and updates, and the task is a full one from then on. It is never checked in: `/cloaked.conf` goes into the user's Plastic `ignore.conf` beside `.beluga` (so the agent's `cm checkin --all --private` leaves it out; ignore rules don't touch a file Plastic already has), Beluga's own check-ins also move it out of the folder for the `cm checkin` and back after, and it never counts as pending. Once on a shared branch, it would leave the art out of every teammate's folder on their next update, so a check-in that changes a `cloaked.conf` Plastic has, or a merge of a branch whose changes include one, is refused.
5. Instant copy (`cloneWorkspace`), where the main folder's disk clones into the tasks folder (`canClone`; Automatic picks it there, Project Settings › New worktrees › Instant copy asks for it): step 3 is replaced. `cloneEntries` copies every top-level entry of the main folder except `.plastic` and `.beluga` (and what `leaveOut` names: Unity's `Temp`, `Logs`), keeping modification times. `cm workspace create` then runs in that folder, so the copy is a workspace of its own (its own name and ID). `cm switch br:<task>` keeps each file that is what the branch has, downloads the ones that differ and renames what was there to `<name>.private.N`. Beluga deletes what `cm status` then lists as private (those, and the main folder's own new files); what Plastic ignores (Unity's `Library`) stays, so Unity opens the task without a full import. A last `cm status` must list nothing. A step that fails, or a status that isn't empty, takes the folder and its workspace away and the task is made by step 3 (code only for a heavy project), with one line in the log saying why. The main folder's workspace is never touched. A hand-off, a fork and Restore still make a normal workspace. Checked with cm 11.

The task records the branch it started from and its changeset. `.beluga` and `/cloaked.conf` are added once to the user's Plastic `ignore.conf`, so a task's scratch folder and its own cloak file never show as a change.

Env files (`src/workspaces/env.ts`, `plasticEnvFiles`): a new task gets the main folder's env files, and what `.worktreeinclude` names, only when Plastic itself ignores them. Beluga asks `cm status --ignored --cutignored --machinereadable` (an ignored folder such as Unity's `Library` is one line), and only when there is a name to check. A file Plastic doesn't ignore is never copied, because the agent's `cm checkin --all --private` would check it in; the task's chat says "`.env.local` isn't in Plastic's ignore list, so it wasn't copied: the task would check it in. Add it to ignore.conf and new tasks get it." A file Plastic has (checked in) is in the task's folder from its branch, so nothing is said about it. `ignore.conf` is versioned: a file is copied only when the task folder's `ignore.conf` says the same as the main folder's (`sameIgnoreList`), because a task on an older changeset, or a main folder with an edit not checked in, would hold it as a private file. Later env checks and Restore use the same list and the same rule. A task gets no `.env.example` made for it, at its start or later (its check-in would add it, and a pending changes task would put it in the main folder); one the project has is kept in step. A received hand-off copies none unless the sender chose a full copy.

A Claude Code conversation from outside Beluga (`workspaces.importOutside`) comes in as a normal new task on `P`: there is no commit to start from, and no git runs. The conversation is copied to the task's folder and the original stays. Files it changed in the main folder and didn't check in stay in the main folder; the task's chat says so.

### Renaming a task

Renaming a task renames its branch too (`cm branch rename br:<task> <new last level>`, run in the task's own folder: cm 11 moves only the workspace it runs in to the new name, and a folder left on the old name fails its next check-in with "No checkout branch found"; the workspace follows the new name, and so does the board task it does, so a plan merges the branch by its new name), with `-2`, `-3`… when the name is taken. The branch keeps its name, and only the label changes, when any of these is true: A rename and a landing of the same task run one after the other, so a task renamed while its turn ends still lands (its branch is read after the rename). Tasks started at the same moment each get a name and a folder of their own, and a round of status reads asks the server about the branch the tasks merge into once, and the main folder's pending files once.

- Beluga didn't name the branch after the task, or a task was started under it.
- The task was handed over, or continued on another computer.
- A code review targets the branch (asked each time with `cm find review`, so a teammate's review counts).
- cm can't be reached.

### Working, checking in, numbers

- The agent checks in to the task's branch at the end of every turn that changed files (`cm checkin --all --private`). The cm commands it may run (`TASK_CM_OK`, `runsTaskCm` in `src/agent/policy.ts`, B2-84):

  | Command | In a task | In pending changes mode |
  |---|---|---|
  | `status`, `diff`, `add`, `mv`, `rm`, `find`, `cat`, `log`, `history`, `ls` | yes | yes |
  | `annotate` / `blame`, `fileinfo`, `lock list` | yes | yes |
  | `checkin` / `ci` | yes | refused |
  | `undo` / `unco` | only for paths in the task's own folder | refused (the owner's pending work is in that folder) |

  The prompt tells it to run `cm lock list` before it edits a binary file. Every other cm command is refused: Beluga runs switch, update, merge, branch, label, shelve and lock commands. The refusal says what to do instead: see another branch with `cm diff` or `cm cat <file>#cs:<n>`, let Beluga merge when the task lands, check in on the task's branch to keep work, and ask the owner for a label. The match is on cm's words, also inside an `echo`, and undo's paths are read from the folder the turn started in, so a `cd` before it is not followed: either can refuse too much, which costs the agent one retry. `cm diff` is allowed only between changesets, branches, labels or shelves, which prints text. `cm diff <file>` opens Plastic's diff window and the turn would wait on it, so Beluga refuses it and names the text ways: `cm cat <file> | diff - <file>` and `cm cat <file>#cs:<n>` (`opensCmWindow` in `src/agent/policy.ts`). It never runs git.
- The task's numbers come from cm: pending files (`cm status`), changesets on its branch (ahead), changesets on `P` since it started (behind). It counts as merged when its branch has changesets and `cm diff --integration` lists nothing, so a teammate's merge in Plastic shows here too. Check asks two tasks at a time (four cm calls each), and a branch's head is one `cm find changeset … order by changesetid desc limit 1`.
- The Changes tab joins what is checked in (`cm diff br:<task>` with counts from `cm patch`) and what is pending.

### Pending changes that come along (B2-57)

An external agent's `start_task` with `localChanges` starts the task with what is pending in the main folder, or in another task with `from` (`prepareCarry` in `src/workspaces/manager.ts`, the rules in `src/workspaces/carried.ts`). No git is involved. Another task's pending files come along only while each of them is the same file where the new task starts (`cm diff` between the two changesets); else it is refused with the files named, and the answer says to fork that task.

- The task is made as usual. The main folder's pending files are then copied over its workspace with `layPending`, as a fork does: new and changed files copied, a delete deleted, a move as "delete the old path, copy the new one". They are pending in the task. Nothing is checked in for them, and the main folder is not touched.
- Never a secret (`isDenied`), `.beluga/`, the cloak file, or what Plastic ignores. The result lists the secrets it left behind.
- It is refused before the task is made when the main folder is not on the branch tasks start from, when it is behind that branch (update it first, so the files are laid over the same revisions), over 500 files or 200 MB, or when cm can't read the folder. It is also refused for a task that would keep its work as pending changes (asked for with `then: pending`, or the project's default when `then` is left out): such a task starts with the main folder's pending changes by itself (see [Pending changes mode](#pending-changes-mode)), so there is nothing to ask for.
- The task's record keeps each carried path with its content's hash (`carried`). A carried file is "still local" while it is pending and its content is as it came.
- The agent is told the list. It checks in only the files its task needs, by path (`cm checkin <path> … --private --dependencies`), never `--all` alone.
- Beluga's own check-ins (end of turn, hand-off, Straight to main, rewind) name the task's own pending paths and leave the still-local carried ones out. A carried file the task changed is the task's own from then on and goes in whole. The Changes tab marks it "came along, taken".
- The task's numbers count only its own pending files. The carried ones show as "came along". Merge and the merge preview do not count them.
- Archive is not refused for them: they are kept as plain files beside the archive and laid back by Restore. Delete removes the task's copies, and the confirmation says how many; the main folder still has its own.
- Bringing the parent branch in (a merge conflict) is refused while carried files are still pending, because its undo would take them away: check them in or undo them first.

### Merging

- **Preview:** `cm merge br:<task> --to=br:<P>` without `--merge`. A file both sides changed counts as a conflict only when the same lines changed (Beluga's own 3-way merge on `cm cat` of base, ours and theirs). It reads the first 50 such files, 3 at a time; past them, the merge itself still stops on a real conflict.
- **Merge:** `cm merge br:<task> --to=br:<P> --merge --nointeractiveresolution`, on the server, with a 10-minute timeout. The line "There are pending file conflicts" means a conflict: Beluga stops cm there and shows the files.
- **The main folder** is updated (`cm update`) after the merge when it was on `P`'s newest changeset before the merge. On an older changeset of `P` it stays there, and the toast says so. Merges into one main folder run one at a time, so several tasks merged at once leave it on the newest changeset. A task merged in Plastic outside Beluga (a teammate, a review) is followed the same way when the next check finds it merged. When its own pending files meet the merge, each is merged as text against the changeset the folder was on (B2-146): a modified text file whose changes and the merge's are on different lines is copied aside, undone, updated, and written back merged, still pending (if the update fails, your version goes back and the copy's folder is named). When one doesn't merge that way (the same lines, not text, added, moved or deleted) it stays, and a NeedsYou item on the Mac and the phone says why until the main folder updates; `merge_worktree` with `force` then starts an agent's update there (the one Update's "Let your agent handle it" starts), which keeps those changes.
- **The agent's review:** the Merge sheet's Ask Your Agent to Review shows the agent's ship-or-hold line on the branch. Beluga reads the change from `cm patch br:<task> --integration` and writes it, binaries left out, to `<task>/.beluga/review/change.patch`; the agent reads the file with no shell. Over 1.5 MB (binaries left out), or cm printing over 32 MB, is a hold. A sentinel's "Merge if acceptable" step uses the same review (docs/sentinel.md §5). The merge itself never waits for it.
- **Moved branch:** when the main folder is on another branch now, the merge sheet names both and the merge still goes to the branch the task began from.
- **Conflicts:** Solve Conflicts brings `P` into the task's workspace (`cm merge … --keepdestination`, so Plastic records the merge), writes `<<<<<<<` markers in each file both sides changed on the same lines, and asks the agent to resolve them and check in. Merge then goes cleanly. A change or a move against a delete keeps the item, whichever side deleted it (`--automaticresolution=changedelete-src;deletechange-dst;movedelete-src;deletemove-dst`, BF-4): nothing anyone changed is lost, and the agent can delete it again. When cm didn't bring such an item back, the merge is undone and the file named. Refused, for the Plastic client, before anything changes: a binary file both sides changed (unless a side was picked); any other clash that isn't a text file both changed (two new files at one path, moves to different places), as cm would settle it with the task's side without a word. A code-only task merges too: cm loads the cloaked art it merges, and the check-in carries it (checked with cm 11). It is also refused while the task's agent is in a turn. cm 11 has no `--conflict-markers`, hence Beluga's own markers.
- **A file that isn't text, changed on both sides** (a sprite, a binary cache) is never merged. Resolve Conflicts… lists each one with both sides (size and date) and two buttons, **Keep the task's** and **Keep the branch's** (`workspaces.binarySides`, `taskBinarySides` and `pendingBinarySides` in `src/workspaces/plastic-tasks.ts`). The merge is still made and recorded in Plastic; the picked side is in the file, whole, and the agent that checks the merge in is told to leave it. A pending changes task shows the same picker when its folder is behind `P` in such a file; nothing is checked in. A plan's merge has no picker yet: it says to merge in the Plastic client.

### Updating the main folder

Update from Plastic on the project's home runs `cm update` in the main folder with your changes left in place. cm 11 waits for good on a file you changed that also changed on the server, so Beluga first lists what the update brings (`cm diff cs:<yours> cs:<head of P> --format={path}`: two changesets, because cm reads a branch as the second argument as a path). When one of your changed files is in that list, Beluga merges it as text the same way as after a merge (above). When one doesn't merge, it refuses and names the files: check in or undo them in Plastic, or Let Your Agent Handle It (the agent sets your version aside, undoes only that file, updates, and puts your change back on top, still pending). If cm stops on such a file anyway, Beluga stops cm and says which file.

### Rewind and fork

- **Restore points:** as you send a message in a task, Beluga keeps the changeset its folder is on (`taskPoint`). The agent checks in every turn, so that is the last turn's. Nothing is checked in for it: what you changed by hand since goes in with that message's turn. A message sent while a turn runs (queued, or steering) gets no restore point.
- **Rewind here** (edit a message › Rewind Here): what came after that changeset moves to a branch of its own, `<task branch>-undone-1` (`cm changeset move`, checked on Unity Cloud), and the folder updates to it. The task keeps its branch and its review. The undone branch stays on the server. It is refused when work after that point was merged, by anyone: the task has landed, or `cm find merge "where srcchangeset > <point>"` lists a merge from the task's branch. Fork from there instead. A code-only task updates with its `cloaked.conf` in place, so no art comes.
- **Fork** (and New Fork from a message): a new task on `<P>/beluga-<name>` made at the task's changeset (`cm branch create --changeset`), with its pending files copied over, Scratch and conversation. The source task is not touched.

### Archive and delete

Archive deletes the task's workspace. Files of the task's own that are still pending (a change you made by hand after the last turn) are checked in on its branch first, as "Work in progress: <task> archived"; ones that came along are kept beside the archive (see "Pending changes that come along"). A branch with work on it stays. Delete removes the workspace, and the branch too when it has no changesets; its confirmation says how many pending files go with the folder.

Before it acts (B2-85), Archive lists the task's pending files (`cm status`) and its changesets not merged into the branch it lands on (`cm find changeset` after the last one Beluga merged, none when `cm diff --integration` is empty). It asks cm only when the task's numbers show something, and keeps the answer while those numbers stay the same; a task with nothing to lose lists nothing. Delete of a task with changesets not merged names them, and says they stay on the branch in Plastic while the task, its folder and the conversation go (`deletePlan`, `unlandedChangesets` in `src/workspaces/plastic-tasks.ts`). A pending changes task has neither list.

A task that did nothing leaves no branch in the Branch Explorer (B2-58). After the workspace is gone, Archive asks the server, at that moment: does the branch have a changeset (`cm find changeset`), a code review (`cm find review`) or a branch under it (`cm find branch`)? With none of them it runs `cm branch delete`, and the task keeps the changeset it started at (`branchRemoved.at`, read from `cm status --header` before the workspace goes). The branch stays whatever is on it when the task has a Plastic review, came from or went to another computer or a friend (hand off, Continue On, Run Here), or another task in Beluga starts from its branch. When the server can't be reached, the archive still finishes, the branch stays, and one line says so.

Restore makes the workspace again on the same branch. For a removed branch it first runs `cm branch create br:<branch> --changeset=cs:<start>`, with `-2`, `-3`… when the name was taken meanwhile; the board task follows the new name. When the server no longer has that changeset, Restore makes nothing and says so in one sentence; Restore again starts the branch from the newest changeset of its parent. A step that fails takes back the branch and the folder it made. A git worktree follows the same rule (no commit of its own, nothing uncommitted, no pull request): its branch is made again at the commit it was archived on.

### Pending changes mode

A task can keep its work on this computer instead: nothing is checked in, no branch is made, and nothing reaches the Plastic server until you check in. The agent's work shows up in your main folder as pending changes, as if you had made them. The code is in `src/workspaces/plastic-pending.ts`; tests: `tests/plastic-pending.test.ts`.

**Picking it.** The new task form's **Then** has three choices for a Plastic project: Its own branch, Straight to `P`, and **Pending changes** ("Its changes go in your main folder as pending changes on `P`. You check them in"). Project Settings › General › **A task's work** sets the default for new tasks (`projects.setPendingChanges`, kept in your own settings). The default applies to a task started without a pick; it never applies to a plan's task, a task on a picked branch, or one that goes straight to `P`. Open tasks stay as they are.

**Straight to `P` (B2-171).** Such a task has no branch of its own either: its workspace is on `P` itself. Its agent never checks in (as in pending changes mode); when its turn ends, Beluga checks its work in on `P` from the task's folder, and the main folder follows. Changesets checked in on `P` meanwhile are a conflict solved in the task's folder first: Beluga brings `P` in over its pending work (markers where both changed the same lines), its agent solves them, and it lands at the end of that turn. When your own pending edits in the main folder stop it from following, an agent in the main folder merges them, keeping them pending. A held task (B2-156) keeps its work pending in its folder, and Archive refuses while it has any. Work on a Branch is refused: start a new task for a branch.

**How a branch is written.** A label names a Plastic branch by its own name with its slash: "Straight to /dev" and "Merge into /dev…" for `/main/dev`, never the full path and never a bare "main". The full path is in the text under the label or in its hover text, and in every cm call, the agent's prompt and the MCP replies. In a branch picker each row shows the short name with the full path under it, and two branches with the same own name show a parent too (`/a/fix`, `/b/fix`). The new task form asks Plastic for `P` when it opens, so its Then names the branch the task starts from at that moment, also right after the main folder switched branch.

| Step | What happens |
|---|---|
| Making the task | A workspace of its own on `P` itself (`createTask` with `noBranch`): no `cm branch create`. The record has no `branch`, so rename, review, merge and delete can never reach `P`. Code only and instant copy work as for any task. |
| Your pending changes come along | `bringPending` copies what is pending in the main folder into the task's folder, so the agent works on the files as you have them. The record keeps each file as it came (`pendingMode.came`). While a file is as it came, it is yours: it is not counted, not shown in the Changes tab, never put in the main folder and never checked in for the task. A file the agent changes since is the task's work, and it goes over your version it was made from. When the agent takes that change back, the main folder gets your version again. Left behind: secrets and `.beluga`, art in a code-only task, and a file that changed on `P` between the two folders' changesets. Nothing comes when the main folder is on another branch, or with over 500 files or 200 MB pending (the log says so). |
| The agent's turn | It works in its own folder and never checks in. Its prompt says so (`buildPlasticTaskAppend`), and its policy refuses `cm checkin`, `cm ci` and `cm undo` with what to do instead (`PLASTIC_PENDING_REASON`). |
| The turn ends | `landPending` copies the task folder's pending files into the main folder (changed and new files copied, deleted ones deleted, a move as both). `cm status` in the main folder then lists them. No cm command that writes to the server runs. |
| A later turn | Files change again in the same way. A file the agent changed back is put back in the main folder too (`cm undo` of that file, or the new file deleted with its new folders once they are empty), while it is still as Beluga left it. |
| You check in | In the Plastic client, or the branch control's **Check In…** (`workspaces.checkInPending`, with a comment): one changeset with only the files this task put in the main folder. Your other pending changes stay pending. When the main folder is behind its branch and cm asks for the newer changesets, Beluga updates the main folder and checks in again; it stops and names the file when one you changed there also changed on the server. A file of the task that you undo in the main folder waits in the task again (Put in the Main Folder). |
| Between turns | When you send a message, the task's folder catches up (`settlePending`): after a check-in it starts again from the newest changeset of `P`; else it updates when none of its own files meet incoming ones. |

**Checked with cm 11.0.16** on a real Unity Cloud workspace: no branch is made, a turn's changed, new, deleted and moved files and new folders show in the main folder's `cm status`, `cm undo` puts a locally changed file back and moves a moved file back, and Check In… makes one changeset. Two things cm does that the code allows for:

- `cm status` lists a file by its time and size, never its content. A file written back to its old content stays `CH`. Beluga compares each `CH` file with the MD5 that `cm ls --format={hash}` gives, in both folders, and does not count one with the same content.
- After a move is undone, or a moved file is checked in, the main folder can list that file as `CH` with the same content. Beluga does not count it. `cm undo` of the file clears the line.

**Your own changes are never written over.** Beluga keeps, per task, the hash of each file it put in the main folder. Before a landing writes anything, it checks every file. The landing is refused whole, with the files named in the task's chat, when:

| What Beluga finds | What the chat says to do |
|---|---|
| The main folder has other content in a file the task changed (your change, or another task's) | Nothing: Beluga solves it once by itself (B2-148). It merges the main folder's version into the task's file as text, its agent solves any lines both changed, and the work goes in when that turn ends. A file that isn't text, or that was added, moved or deleted on one side: check it in or undo it in Plastic, then Put in the Main Folder again |
| The main folder is on another branch | Switch it to `P` in Plastic, then Put in the Main Folder again |
| The file changed on `P` between the two folders' changesets, and the main folder is behind | Update the main folder from Plastic, then Put in the Main Folder again |
| The same, and the task's folder is behind | Update the task's folder in the Plastic client (it merges them), then Put in the Main Folder again |

**What you change in the main folder after the task starts** does not reach the task's folder until its work is checked in: its folder then starts again, with what is pending in the main folder at that moment.

**Two tasks in this mode** each have their own folder, so they can run at the same time. Landings into one main folder run one at a time. The second task to change a file the first one put there is refused as above, because Beluga cannot tell another task's change from yours.

**Numbers and the Changes tab** show the task folder's own pending files: only the agent's work, never your other pending changes. The branch control says where that work is:

| State | Means | Steps |
|---|---|---|
| N changes | Work in the task's folder that is not in the main folder yet | Put in the Main Folder |
| Pending in main folder | All of it is in the main folder, not checked in | Check In…, Archive |
| Checked in | Done | Archive, Delete |

**Done rule.** The task is Done when every file it put in the main folder is no longer pending there and still has the content Beluga put there, and its folder has no other work. Check finds this on its timer, so a check-in in the Plastic client counts. A file you undid instead is not checked in: the task shows it as not in the main folder yet.

| Action | In this mode |
|---|---|
| Fork | Works: a new task in the same mode on `P`'s newest changeset, with the pending files copied over |
| Rewind Here | The conversation goes back, and the task folder's pending files are put back as they were when that message started: Beluga keeps its own copy of them then (`savePoint`: the list, each file, the changeset; in `<Beluga home>/pending-points/<task>/`, the latest 20 messages, deleted with the task). What is pending now and wasn't then is undone (`cm undo`) or, when new, deleted; the copy's files are written back. When the folder is on a newer changeset now, a file of the copy the branch changed in between stays as it is and the chat names it ("…except Enemy.cs: the branch changed it since"). No copy (an older message, or files over 2 GB then): the files stay as they are, and the chat says why. Nothing is checked in or shelved; the main folder then follows at once (the files Beluga put there go back too; one you changed there since stays, and the chat says the main folder still has the later files) |
| Fork from a message | A fork with that message's copy of the files when Beluga has one (except files the branch changed since, named), else with the pending files as they are now; the chat says which |
| Archive | Works once all its work is in the main folder; else refused with the count. The folder goes, the pending changes stay in the main folder |
| Delete | Works. The folder goes; what is in the main folder stays. No branch is deleted |
| Continue on another computer | Works: its own pending files go in the package themselves (version 2: list, bytes, the changeset its folder is on, its branch `P`), at most 100 MB, with the conversation. There a task in the same mode is made on `P` (at its newest changeset) and the files are laid on it. Refused when Plastic there has no such changeset, or `P` changed one of the files since (bring `P` in first). Files still as they came from the main folder stay behind, as do secrets. Nothing is checked in. The folder here is archived once the new one is there; what it put in this main folder stays pending here |
| Hand off to someone, a friend's fork | Refused: "This task’s work isn’t checked in, so Plastic has nothing to send: check it in first" |
| Merge, Request Plastic Review, Straight to `P` | Not offered: there is no branch. The task's menu has no Check In… by the agent and no Merge…; the branch control has **Put in the Main Folder** and **Check In…** in their place |
| `P` moved on (the main folder is on a newer changeset than the task's folder) | Beluga updates the task's folder (`bringIntoPendingTask`: `cm undo` of the files both sides changed, `cm update`, then a text merge written back). With markers left, the agent is asked to solve them and checks nothing in; then the work goes in the main folder. A file that isn't text, or was moved or deleted in the task, is refused before anything changes |
| Rename | Only the label changes |

A code-only task works the same way: its folder has no art, the agent changes code, and only those files are copied. The cloak file is never copied.

## The board

In Tasks › ⋯ › Pipeline… › **Finished tasks**, a Plastic project picks where its finished tasks go (`board.setFinish`):

- **Merge into their branch** (default): the branch control leads with Merge into `P`. The task goes Done when the branch merges.
- **Request a Plastic review**: the branch control leads with Request Plastic Review. The task moves to In Review when the review opens, and goes Done when Plastic shows the branch merged, by anyone.

## Plans

A plan on a Plastic-mode project runs on the Plastic server (`src/core/plans/plan-plastic.ts`, chosen per project in `planGitOf`; tests: `tests/plan-plastic.test.ts`).

| Step | What Beluga does |
|---|---|
| The plan's branch | `cm branch create br:<P>/beluga-plan-<name>` at `P`'s head. One that is there already is the plan's. |
| Its tasks | Each on a child of the plan's branch, `<P>/beluga-plan-<name>/beluga-<task>`: two levels under `P`. |
| A task built on several unfinished tasks | A branch `<under>/beluga-<key>-base` made at the first one's newest changeset (`--changeset`), then `cm merge br:<next> --to=br:<that branch> --merge` for each other one. |
| A passed milestone | `cm merge br:<task> --to=br:<plan branch> --merge` for each finished task, with the merge timeout. One already in says "No merges detected". |
| A conflict there | The task's branch is brought into a hidden workspace (art included) on the plan's branch (`cm merge … --keepdestination`), with Beluga's markers in each file both sides changed on the same lines. The plan's agent fixes them; then Beluga checks the merge in, merges the rest and passes the milestone. A binary file both sides changed stops the merge with its name: merge it in the Plastic client, then Pass again. |
| Merged tasks | Their folders are archived. Plastic keeps their branches (they have changesets). |
| The last step | The plan's page says "merge `<plan branch>` into `P` on Plastic" and its button is **Merge into `P`**. Merge into `P` on the server (`cm merge br:<plan branch> --to=br:<P>`), and the main folder updates when it is on `P` with nothing pending. With **Finished tasks: Request a Plastic review**, it opens `cm codereview br:<plan branch>` instead, and the plan's tasks go Done once Plastic shows its branch in `P`. |

Nothing is pushed: what is checked in is on the server. There are no pull requests, so Open PR says the project isn't on GitHub and the plan finishes here. Checked with `cm` 11.0.16.10371 on a throwaway Unity Cloud repository: merge-to into a new empty branch works, a second merge-to of the same branch says "No merges detected" (exit 0), a merge checked in from a workspace makes the next merge-to find nothing, and `cm find review "where target='br:<branch>'"` finds the plan's review.

## Code reviews

In Plastic mode a review is one `cm codereview br:<task> <title>` on the task's own branch: every check-in there, now and later, is in it. Its status (Under review, Reviewed, Rework required) is read with `cm find review` on the Check timer.

With git worktrees, Beluga keeps a partial (Gluon) review workspace per project in `~/.beluga/plastic-reviews/`. Request Plastic Review makes a child branch there, loads only the changed files, applies the worktree's commits as a patch and checks them in, then opens the review (`requestPlasticReview`, `src/workspaces/plastic.ts`). Removing the project from Beluga deletes that workspace (`cm workspace delete`, then its folder).

## Sharing

A task's branch is on the Plastic server after every turn, so no code travels between computers: the sender sends the repository, the branch and the changeset, and the other computer makes its own folder from the server (with its own code-only setting).

**The same project elsewhere.** A Plastic project's identity is `plastic:<repository spec>` from `cm status --header` (for example `plastic:Cloud Repositories/game@team@unity`). It stands where a git project's origin URL stands: `remoteOf`, `projectForRemote`, a friend's shared project, a computer's info list (`src/machines/info.ts`), `projects.origin`, `.env` send and a sentinel's move. Each reads it with `identityAt` (`plastic-tasks.ts`) before its git call. A git URL never finds a Plastic project.

Two identities match on the repository's name and its organisation, in any case; Unity Cloud's `team@unity` and `team@cloud` are one organisation (`repoKey`, `src/shared/repo-key.ts`). When nothing matches, both sides' identities go to the log. Team boards key a Plastic project on its repository's GUID from `cm repo list` (the same through every server name), else on the name key (`WorkspaceManager.plasticTeamRepo`). Run New Work On picks a computer without the project only when it has cm installed (`MachineInfo.cm`).

| Flow | Sender | Receiver |
|---|---|---|
| Hand off to a peer (`remote.handoff`) | Checks in what's pending ("Work in progress: hand off to <name>"), sends the branch, the changeset it began at (`baseCs`, so "behind" counts the same there) and the conversation, no bundle | `cm workspace create`, `cm switch br:<branch>`: it takes the branch over, no new branch. The sender's folder is archived when the answer comes |
| Continue on another computer (`workspaces.move*`) | The same check-in, asked first as for git. `sendBranches` answers "via origin": the server is the origin | `takeBranches` only checks the server has the branch (`cm find branch`), then the same folder. The old folder is archived only once the new one is there |
| Your copy of a friend's project | Its identity, its main folder's branch, and whether its tasks are code only | The project you have with that identity; else a Plastic workspace from the server on that branch, code only when theirs is |
| Get Ready on one of your computers (`machines.ready.start`) | Its identity, its main folder's branch, and whether its tasks are code only | The project there with that identity; else `cm workspace create` and `cm switch` in its projects folder (the cloak file first for code only), added and set to code only when the sender's is. cm missing, not signed in or no access fails the step with what to do (`plasticTrouble`) and takes the workspace back. Move To uses the branch the project is on where it comes from |
| Run your agent on a friend's task | Nothing | A task of yours on a new branch at their task's newest changeset (`plasticTask.from` finds it again) |
| Fork a friend's task | Nothing is checked in. The pack: the changeset, and the pending files (new and changed copied, deleted and a move's old path listed; never secrets nor `.beluga/`), Scratch, conversation, session. At most 200 MB | A new branch `<P>/beluga-<name>` at that changeset (`cm branch create --changeset`), the pending files laid on it |

Only one folder per branch: cm refuses a check-in from a folder that's behind, so hand off and Continue On archive the sender's folder, and a fork or Run Here gets a branch of its own. A pending changes task has no branch and is never checked in from its folder: it goes on its own way (see [Pending changes mode](#pending-changes-mode)), and its folder here is archived after too, so its work is never in two tasks at once.

The code: `src/workspaces/plastic-tasks.ts` (identity, `openOnBranch`, `branchOnServer`, `branchHead`), `src/core/friend-share/plastic-pack.ts` (the pending pack), and the Plastic branches in `remote-work.ts`, `worktree-move.ts`, `plans/move-git.ts`, `friend-share/fork.ts` and `friend-share/service.ts`. Tests: `tests/plastic-share.test.ts`, and the main path in `tests/plastic-native-project.test.ts` (no git, no gh).

## External agents

An agent that drives Beluga through the MCP server works a Plastic project with tools named for Plastic (`plastic_status`, `plastic_changes`, `plastic_checkin`, `plastic_land`, `plastic_update_main` and others) beside the shared ones (`start_task`, `merge_worktree`). None runs git. A check-in or a merge shows you a card at every level, and the tools named for git are refused with the name of the Plastic tool. The list, the cards and the refusals are in [external-agents.md](external-agents.md#plastic-projects). The code: `src/external/adapters/tools/plastic.ts` and `session-plastic.ts`. Tests: `tests/external-plastic.test.ts`.

Pending changes mode is there too: `start_task` and `start_worktree` take `pendingChanges`, `plastic_status` lists the task's work that is pending in the main folder, and `plastic_checkin` with no paths checks it in (`workspaces.checkInPending`) after a card that lists the paths. The tools that merge a branch are refused for such a task with the tools to use.

Merging a Plastic task never asks git for a commit: its merged changeset is kept on the task (`plasticTask.merged`).

## Git worktrees (the opt-in)

Git for a Plastic workspace is kept outside it, in Beluga's folder (`src/workspaces/side-git.ts`). Adding the project writes no `.git`, no `.gitignore` and no `ignore.conf` line into the workspace, so nothing waits to be checked in. A chat in the main folder makes `.beluga/scratch/` there for its screenshots and logs; Plastic lists it as private until `.beluga` is in `ignore.conf`.

- **Where:** `<Beluga's worktrees folder>/../git/<project id>`, listed as `gitDirs` in `projects.json`. Every git run in the project folder gets `GIT_DIR` and `GIT_WORK_TREE` (`gitEnv`, `src/workspaces/git.ts`).
- **What git leaves out:** `.plastic/`, `.beluga/` and the rules in Plastic's `ignore.conf`.
- **Flows:** tasks are git worktrees merged into main on this computer; **Check In main to Plastic** (`push_main`) checks in only the files main's commits changed, and **Update from Plastic** runs `cm update` and commits what came in. The ref `refs/beluga/plastic` marks the last commit Plastic has.
- **Cost:** the first add reads every file (a 4 GB workspace takes about 50 s), and each task then costs its worktree mode.

> [!IMPORTANT]
> The git opt-in does not bring back Turns in the main folder (a turn commits there, and the main folder has no git) or sending a task to a friend or another computer (git needs an origin remote there; Plastic mode sends tasks through the server, see [Sharing](#sharing)). Rewind, fork and plans do work with it.

## On a computer with no git

Plastic mode starts no `git` process for a Plastic project: adding it, tasks, status, check-ins, merges, conflicts, archive and restore, History, Stats, plans and sentinels all go through `cm` (`tests/plastic-no-git.test.ts` traps every start of git and fails if one happens). Beluga asks "is this folder in git?" (`inGit`, `src/workspaces/git.ts`) before it would run git, so a missing git never shows as an error.

What still needs something from **Git for Windows** on a Windows computer:

| What | Needs | When it is missing |
|---|---|---|
| A Claude Code agent's turn | Git Bash (its `bash.exe`): Claude Code runs its shell commands there | This is Claude Code's own requirement on Windows (not tested here with Git for Windows removed). Install Git for Windows, or set `CLAUDE_CODE_GIT_BASH_PATH` |
| Ask Your Agent to Review, and line counts in Changes | A `diff.exe` on PATH: `cm patch` has no diff of its own | The review says "Plastic's cm needs a diff tool…" and writes no patch; counts show 0 |
| A project's setup command, and a sentinel's script step | Git Bash | "Getting ready needs Git for Windows (its bash)", "Scripts need Git for Windows (its bash)" |
| Tasks use › Git worktrees | git itself | "Git worktrees need git, and git isn't installed on this computer…"; the project stays on Plastic |

The agent's own program may still ask git about a folder (Claude Code does, as a session starts and when it searches: `git remote`, `git remote get-url origin`, `git ls-files` for its own settings file, `git grep`). That fails quietly and changes nothing. Beluga's own code starts git once, and only when you choose Tasks use › Git worktrees: `git --version`, to ask if there is a git. It asks that before anything else, so with no git the answer is always the line above, also when the project still has tasks.

## Limits

- Not compatible with a project kept on Plastic (no git remote): pull requests, and what goes with them on GitHub. Each control is shown greyed with the reason "Needs a project on GitHub", never hidden: **Create PR** (the task's ••• menu, its right-click menu and the Changes tab), **Open on GitHub** (the project's menu), the **GitHub** button on the project page, **PR titles** and **Open a pull request** (When a plan is ready) in Project Settings, and a sentinel's **Open a pull request** and **Merge if acceptable** steps (Add a Step). The reasons live in one place, `EXTRAS` and `extraWhy` in `src/shared/copy-choice.ts`; the engine refuses a pull request there with the same words (`src/core/workbench.ts`), and so does an external agent's `pr_*`, `ci_*` or `issue_*` tool. Everything else is meant to work on Plastic.
- Instant copy with caches is not a separate choice in Plastic mode: Instant copy already brings what Plastic ignores.
- Turns in the main folder is not offered in Plastic mode yet. Plastic can do it (`cm switch`, a shelve for your pending changes), so it is a gap to close, not a limit of Plastic.
- Pending changes mode: a file both you and the task changed is never merged by Beluga; it is refused and named. A task's "behind" count is always 0. A landing hashes every pending file, so a task with much pending art lands slowly. Files are matched by name as cm prints them, so a file renamed only by letter case counts as two files. A fork starts from the branch's newest changeset, not the changeset its source is on.
- Stats: when every project is kept on Plastic, the tiles say "Reviews merged" and that Plastic gives no line counts; with a git project beside it they keep the pull request words. A binary file counts 0 lines in a task's Changes.
- The phone: a Plastic merge that is refused says why in the PC's words (a locked file, a binary changed on both sides).
- History lists changesets as a straight line per branch (no merge links) and no tags. Its Path box takes a file or folder as it is in the folder now (`cm history`, the newest 500 changesets), not part of a name. Start a Worktree Here makes a task under the changeset's branch, at that changeset (`src/workspaces/history-plastic.ts`).
- A plan leaves its branch and one per task in the Branch Explorer for good (Plastic keeps branches with changesets).
- A plan's final merge into `P` that conflicts is refused with the files named: bring `P` into the plan's branch in the Plastic client, then merge again.
- A task built on several unfinished tasks takes all of them, even one already in another (each merge-to of that one brings nothing).
- A friend who can't read the repository gets no copy: "Ask <owner> for access to <repository>". Sending them the code itself (a code-only pack) isn't built.
- A branch name may have letters of any language, digits, `_`, `.`, `-` and single spaces (`/main/art pass`, `/main/sanat işi`). One with a quote, `@`, `#` or `:` is refused as the worked-on branch, and can't be handed off, continued or forked: those signs end a name in cm's queries and specs. Rename it in Plastic first.
- A task's numbers are asked of cm when a turn ends, on Check, and when a file changes in the folder of the task on screen (`src/core/folder-watch.ts`: a hand edit shows in a few seconds, and nothing is asked while nothing changes). A task that is not on screen shows a hand edit at the next Check.
- Two tasks of a project never show the same name: the second gets `-2`, as its branch does.
- On Windows, cm talks in the console's code page. Beluga runs it through `cmd` with `chcp 65001`, so file and branch names with letters outside ASCII are read and sent as they are (`utf8ConsoleLine` in `src/workspaces/plastic.ts`). File lists always go to cm on stdin, so a check-in has no file count limit; a check-in comment with line breaks goes in a `-commentsfile` (`commentInFile`), because `cmd` can't carry a line break. `cm patch` names such a file in quotes with octal bytes; `patchFileOf` reads it back.
- In a main folder reached through a junction or a symlink (what a move to a Dev Drive leaves behind), cm can't resolve `br:` names. Beluga runs such a call again from the real folder (`inRealFolder`).
- A chat made a task (**Continue in New Worktree…**) keeps its conversation, so its agent still has the main folder's instructions (questions only). The first message there carries the task's own rules (check in, the cm commands allowed) after your text, unseen. After a compaction the agent may need to be told again.
- A pending changes task can't be handed off to someone else or forked by a friend. Rewind Here can only go back to one of the latest 20 messages, and not when its pending files were over 2 GB then. Continued on another computer, it starts at the branch's newest changeset there, so it is refused when the branch changed one of its files since. The copy is made as the message starts, while the agent may already be at work, so a file the agent writes in its first moments can be in it. A binary file changed on both sides of a plan's merge is solved in the Plastic client (a task has the side picker, see Conflicts above).
- A fork carries no ignored files (What Forks Bring lists none): only the pending files, Scratch and the conversation.
- Env files deeper than three folders are copied into a task only when `.worktreeinclude` names them, and `.worktreeinclude` reads `*`, `**` and `?` only (no `!` lines).
- Changeset numbers are sent as numbers: fine on one Unity Cloud repository, not across replicated servers.
- A fork shows "No changes" until its agent checks in: the changesets it started from are its source's.
- An instant copy is made only for a new task, and only where the main folder's disk clones into the tasks folder (a Dev Drive, APFS). A hand-off, a fork and Restore download a normal workspace. A file an open editor holds locked in the main folder (Unity's `Library` while Unity runs) can make the copy fail; the task is then a normal workspace.
- On Windows 11, a Plastic project on a disk that can't clone is offered a Dev Drive: **Set Up a Dev Drive…** in the Add row's ••• and under Project Settings › New worktrees. The sheet ("Make worktrees instant with a Dev Drive") makes one, or with one there already only moves the project (Move *project* to *E:*). It does not offer Work in the Main Folder for a Plastic project. A project moved onto one keeps its path through a link, and stays the same project: `projects.json` keeps `movedTo` (old path → where the files are), and `real` (`src/workspaces/manager.ts`) answers with the old path, so its id, open tasks and settings still match. Its task folders go on the Dev Drive (`physical`). `cm` then names files by where they really are, and Beluga reads them against both paths (`within`, `src/workspaces/plastic.ts`). A move refused because the folder is in use says so in the sheet and changes nothing.
- A code-only task folder has no art, so Unity can't open it. Full copies: Project Settings.
- A code-only task in a repository that shares its own `cloaked.conf` can't check in: Beluga's cloak file is a change to it. Use full copies there. If the user's `ignore.conf` can't be written, the agent's own check-in can carry the cloak file to its branch; Merge is then refused until it is deleted there.
- A fork pack this Beluga can't read (from a newer one) says "update Beluga on both computers". A Beluga from before this check still shows the schema error.
- Merge and the main folder's update need the server; a timeout or a lost connection shows cm's error and changes nothing here.
- `cm status` output differs between Plastic versions. Beluga reads the branch, the changeset and "head" from the header, and the machine-readable lines for files. Checked with `cm` 11.0.16.10371 on Unity Cloud.
- `cm` 11 answers `cm find review --format={status}` with `Status Under review`. Beluga drops the `Status ` part.
- A project with both git and Plastic in its folder (set up by an older Beluga) keeps its git flows. To go Plastic only, remove its `.git` (or pick Tasks use › Plastic, which moves it aside) once no task is open.
