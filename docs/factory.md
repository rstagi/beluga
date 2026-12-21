# Factories

A factory is one computer that stays on and that your team works on together. It runs Beluga
all day, so work keeps going when your Mac is asleep or off. Most often it is a headless Ubuntu
server. A Mac can be one too.

A factory is not your computer and not a member's computer. It has its own identity and its own
key. Everyone on the team adds it to their Beluga, the same way they add a person.

This page is for everyone on a team. Steps that only an admin can take say so. Read
[What a factory is not](#what-a-factory-is-not) before you start.

## The general idea

- **One factory, many people.** Its chats, worktrees, plans, sentinels and queue are open to
  every member, unless an item is Claimed or Private.
- **Work runs there.** A chat, a plan or a sentinel can run on the factory. It runs while your
  Mac is off.
- **A queue keeps order.** When the factory is busy, new work waits its turn. The queue is fair
  to everyone.
- **Your own sign-ins stay yours.** Work on the factory can use your Claude, Codex or OpenCode
  sign-in there. It can also use the factory's own sign-in or key, or a local model.
- **Nothing shows until you join.** A Beluga in no factory shows none of this. Once you join
  one, the factory appears in your app, and the new parts appear with it.

## What a factory is

A factory is a Beluga that runs with no window. It has:

- its own name and its own key, kept on the factory;
- a list of its members, and whether each one is an admin or a member;
- its chats, worktrees, plans and sentinels, each with an owner;
- a queue of work, and the sign-ins and models it can run work with;
- its own Slack app, if an admin connects one.

## Set up a factory

You set up a factory once. Pick one of these two ways.

### On Ubuntu, in a Terminal

1. Install Beluga on the Ubuntu server. The steps are in [Beluga on a server](headless.md).
2. Run this command on the server:

   ```bash
   beluga factory setup
   ```

3. Type a name for the factory when Beluga asks. Press Enter to use the server's name.
4. Beluga starts as the factory. It keeps running after you log out, when lingering is on.
5. Beluga prints an **invite link** and a **12-character code**. Give one of them to your team.
   The invite works once, for 24 hours.

To set a name in one step, use `beluga factory setup --name "Build Box"`.

If this Beluga is already someone's own computer, with their account, setup stops. A factory must
be a fresh Beluga. To clear an account, run `beluga computers start-fresh` first.

### Over SSH, from your Mac

Use this when your Mac already reaches the server with `ssh`.

1. In Beluga, open **Add a Computer**.
2. Click **•••**, then **Set Up a Factory…**.
3. Pick the server from your ssh hosts, and type its name if you want.
4. Click **Set It Up**.

Beluga installs itself on the server when it is missing, sets it up as a factory, and gives you
the first invite. The setup stops, and changes nothing, when:

- `ssh` can't reach the server with your keys, without a password;
- the server runs a system other than Linux or macOS;
- the server is already a factory, or someone's own computer.

### What Set Up checks

After setup, an admin opens **Settings › Your Computers**, clicks the factory's row, and clicks **Set Up…**.
This shows the Set Up checklist. Every member can read it. It has five lines:

1. **Tools.** Beluga checks these: git, GitHub CLI, Node.js, Python, Docker, SSH server, Claude
   Code, Codex and OpenCode. Codex, OpenCode and SSH server are optional, so a missing one does
   not show as a problem.
2. **Sign-ins.** The factory's GitHub sign-in, and at least one agent of its own.
3. **Models.** Any local model you add. This is optional.
4. **Projects.** Each project is added by its git URL. Beluga clones it and makes it ready.
5. **Slack.** Optional. It shows whether the team's Slack app is connected.

The checklist also shows **History**: what admins changed, and when, with names only.

An admin can install a missing tool from this list. Beluga runs the install where it can. Some
installs need the server's administrator password. For those, Beluga shows the command. An admin
runs that command in a Terminal on the server, and types the password there. Beluga never sees
or keeps that password.

Projects also need their variables. An admin can **Paste a .env…** for a project, or type one
variable at a time. Beluga keeps the values on the factory, in a file only its own user can read.
Beluga shows only the names afterwards, never the values.

## Join a factory

You can join with an invite link or with its code.

1. Click **Join a Factory…** in Beluga. You can also find it in **Settings › Your Computers › Add a
   Computer**.
2. Paste the link (it starts with `beluga://factory#`), or type the code. The code looks like
   `BUIL-DBOX-2468`: 12 letters and digits. Spaces and dashes don't matter.
3. Click **Join**.
4. On the **Sign In There** screen, click **Sign In…** beside Claude, Codex or OpenCode to add your
   own sign-in there. You can skip this and do it later from **My Sign-Ins There…**.

An invite works once, for 24 hours, for one person. Ask an admin for a new one if it expires.

## Admins and members

Every factory has at least one admin. The first admin is the person who set it up. Admins can
do everything a member can do. They also manage the factory. A member does their own work.

| Admins can | Members can |
|---|---|
| Invite people, and approve or decline a join request | Join with an invite, and ask to join |
| Make a member an admin, make an admin a member, and remove someone | Keep their own chats, plans and sentinels |
| Change how much runs at once, and set the upkeep | Claim work, and knock on work that is claimed or private |
| Add or change the factory's own sign-ins, keys and local models | Add their own sign-ins there |
| Rename the factory, connect Slack, and update Beluga on the factory | Run their own work with their own sign-ins |
| Set up the factory: install tools, add projects, set variables | |

The factory keeps at least one admin. The last admin can't be removed, can't leave, and can't be
made a member.

To change a member's role, an admin opens **Settings › Your Computers**, and clicks the factory's
row. Its pane lists **People**, and **Asking to Join** above it when someone asked. The admin
clicks **•••** beside a name, then **Make Admin** or **Make Member**. To remove someone, the admin
clicks **Remove…** and confirms. **Invite People…** is at the top of the pane.

## Where a factory shows

A factory has its own section in the sidebar. It is not a friend, and there is no page of its own.

- **Factories.** The section is under **Projects**. Each factory you're in is one group: its mark,
  its name and a dot for whether it is online. Hover its name for your role, who is online
  ("2 of 3 online", you included while you reach it) and its line. Click the name to fold the group.
- **Mine and Others'.** In each group, your own chats and worktrees there come first. **Others'**
  holds what other members work on (Open or Claimed, and Private items you were let in to). It is
  folded until you open it, and shows how many it holds. Each window remembers, per factory, what
  you folded.
- **•••.** Beside the name: **Invite People…** (admins) and **Settings…**.
- **Your own lists.** Your Chats and Projects show only your own computers' work by default. To
  see your factory chats and worktrees there too, turn on **Settings › Your Computers ›
  Factories › Show factory work with my own**. Then they show with the factory's mark beside each,
  and the filter beside search has **Whose** (Mine, Everyone's, or one person), **Place** (This
  Mac, a computer or a factory) and **Group By** (nothing, place or person).
- **Marks.** Someone else's item shows their avatar at the start of its row. A hand means
  **Claimed**, and a lock means **Private**. The word is in the tooltip.
- **Runs on.** Starting work on the factory is the same: pick it under **Runs on**.
- **Work and Sentinel.** The factory's plans are in **Work › Plans**, and its sentinels in
  **Sentinel**, with the same marks. **Work › Queue** shows what runs and waits on the factory.
- **Settings.** **Settings › Your Computers** › the factory's row opens its pane: its people,
  **My Sign-Ins There**, and for admins its own sign-ins and models, how much runs at once,
  **Upkeep**, **Set Up**, Slack and the mailbox. Its ••• has **Show in Sidebar**.
- **Phone.** The phone shows a factory in **Work**, on a tab of its own: its people, its chats and
  worktrees with their owners, and its queue. Its Chats list has only your own computers' chats, as
  the Mac does by default.

## Open, Claimed, Private and Knock

Every chat, worktree, plan and sentinel on a factory has an owner. The owner chooses who may
see and work on it. There are three choices, shown as a control above the item:

- **Open.** Everyone in the factory sees it and can write in it. This is the default.
- **Claimed.** Everyone sees it. Only the owner works in it. Others **Knock** to ask.
- **Private.** Only the owner, and anyone the owner lets in, see it.

The owner can also let specific people in. Everyone else who can see a Claimed item sees a line
that says who is working on it.

**Knock.** When you see a Claimed item you want to work on:

1. Click **Knock**. The owner sees that you knocked.
2. The owner clicks **Allow** to let you in, or **Not Now** to say no.

Admins see every knock. An admin can also answer it.

Only the owner, the people the owner lets in, or an admin can stop, archive, merge, move or type
in a terminal on an item. The other buttons stay, and their tooltip says who can use them.

## Claim and Do It on My Mac

A plan on the factory has board tasks. A task can be claimed, so one person does it.

- **Claim.** Click **Claim** on a task nobody holds. It becomes yours. Others see your name.
- **Start Here.** Click **Start Here** on a task you claimed. Its worktree starts on the factory.
- **Release.** Click **Release** to give a task back. An admin can release anyone's task.
- **Do It on My Mac.** Click this beside **Claim**. The factory claims the task for you, and its
  worktree starts on your Mac. The team sees on the factory that you do it here, and how it
  stands as it moves. Your Mac needs the project. If it doesn't have it, Beluga says so.

When a task is done on a member's Mac, the factory shows where it is done, for example
**Theo on their Mac**.

## Which account it runs with, and signing in there

On a factory, the model selector picks the model and the account it runs with in one click. It is
the same selector as on your Mac, in a chat on the factory, and in **New Plan** and **New
Sentinel**. Your pick is kept for each factory on your Mac, and the last pick is your default there.

Each agent's models are listed under the account they use there:

1. **Mine.** Your own sign-in on the factory. Work runs with your account there. If you haven't
   signed in there, the group is greyed out, with **Sign In…** beside it.
2. **The factory's own.** A Claude, Codex or OpenCode subscription or key the admin added for the
   factory. Work from anyone can run with it. If the factory has none, the group is greyed out
   and says so.
3. **On \<factory\>.** The factory's local models, such as Ollama, in an entry of their own.

The model chip shows a small mark for the account: your avatar, or the factory's mark. Another
member's sign-in is never a choice.

**To sign in on the factory:**

1. Click **Sign In…** in the model selector, or open **Settings › Your Computers** › the factory's
   row › **My Sign-Ins There**.
2. Pick the agent, and click **Sign In There…** (or **Sign In…** on its row).
3. Open the page that appears, and sign in there.
4. Copy the code the page gives, paste it into Beluga in **Paste the code the page gives**, and
   click the button beside it.

**To sign out on the factory:**

1. Open **Settings › Your Computers** › the factory's row › **My Sign-Ins There**, or click
   **Sign In…** in the model selector.
2. Click **Sign Out…** on the agent's row.
3. Click **Sign Out** to confirm. Your sign-in is deleted from the factory. Work there that runs
   with it waits until you sign in again or pick another account.

**Admins add the factory's own runners:**

1. Open **Settings › Your Computers** › the factory's row, and click **Add…** beside **Add a
   Sign-In or a Local Model**.
2. To add a subscription, pick the agent and click **Sign In There…**.
3. To add a local model, type its **Endpoint** and **Model**, and click the add button.
4. To remove a local model, click the **x** beside it.

Each of the factory's own sign-ins says whether it is signed in, and as which account
(for example, "Signed in as k•••@example.com"). Only admins see the account.

**Admins sign out the factory's own Claude or Codex:**

1. Open **Settings › Your Computers** › the factory's row.
2. In **\<factory\>'s Own Sign-Ins and Models**, click **Sign Out…** on its row.
3. Click **Sign Out** to confirm. The factory runs the provider's own logout there. Work that runs
   with it waits until someone signs it in again or picks another account.

A factory can also keep its own GitHub sign-in. The factory uses it to clone projects and to push
work it makes for a project.

## The queue

Work on a factory waits in a queue when the factory is busy. Open **Work › Queue** to see it.

**Fair order.** The queue does not run first-come, first-served only. The next item comes from
the member who has the fewest things running right now. Among that member's items, the oldest
goes first. So one person with many tasks can't block everyone else. If nobody else is waiting,
that person gets every slot.

**Waits with a reason.** An item that waits says why, in plain words. For example:

- **Waiting: the factory runs 3 at once now.** The limit for the whole factory is full.
- **Waiting: each member runs 2 at once here.** The limit for one person is full.
- **Waiting: the local model is at its speed limit.** The model server is full.
- **Waiting: the factory is short of memory** (or processor time, disk speed or disk space).
  The factory waits until there is room again.
- **Waiting: others waited longer, or run less now.** It is next, after someone else.

Work also waits on a health problem. Beluga checks the factory's disk, its local model servers and
its sign-ins every few minutes. If the disk is too full, new work waits. If a model server stops
answering, the work that runs on it waits. If a sign-in is signed out or at its limit, its owner's
work waits, and Beluga tells the owner what to do. Work that is already running is not stopped for
these checks.

When memory is nearly gone, Beluga can ask the newest run to stop at the end of its current step.
That work goes back to the front of the line.

**Place in line.** An admin can move a waiting item with **Move to the Front**, **Move Up** or
**Move Down**. A member can move their own waiting items. Anyone can take their own item out of
the queue with **Cancel**. For a running item, the button is **Stop and Cancel**.

**How many run at once.** Admins set this in **How Much Runs at Once…**. The factory can find the
number by itself (the default). An admin can also pin a number, or set a ceiling that Auto never
passes. An admin can also limit how many each person runs at once.

**End states.** A run ends in one of these states:

- **Done.** It finished. It shows **Done overnight** if it ran unattended.
- **Stuck.** It stopped, and says why. Its work is kept. Someone can take it over.
- **Waiting for you.** It parked a question and needs an answer.
- **Failed.** It failed, and says why.

**Work › Queue** also shows what finished since yesterday.

### Unattended runs

**Unattended** lets a chat or worktree run overnight, while nobody is there.

1. Open the item's **•••** menu.
2. Click **Run Unattended**. Its owner decides this, not an admin.
3. Optionally, click **Draft Pull Request When It Ends**. The run then opens a draft pull request
   when it ends.

An unattended run follows these rules:

- Edits and commands inside its own worktree run without asking.
- Anything outside its worktree is refused, and noted. Examples: working in another folder, a
  merge, deleting a branch, or sending a file out.
- A question nobody answers is parked. The agent goes on with what it can do, and lists what it
  assumed. The run then ends as **Waiting for you**.
- If the same step fails again and again, or it makes no progress for a long time, the run ends as
  **Stuck**, with why. The queue moves on.
- At the end, the run commits its work on its own branch. If you asked for it, it opens the draft
  pull request.
- It keeps a `NOTES.md` file in its scratch folder. It says what it did, what it assumed, and
  what is left.

**Take Over.** You can take over an item from another agent or another sign-in.

1. Open the item's **•••** menu.
2. Click **Continue Here With…**, and pick the sign-in or model you want.

The conversation is kept. The same agent resumes its session. Another agent gets the recent
conversation with your next message. After a take over, the item is attended: it asks you when
it needs an answer. Only the owner, or someone the owner lets in, can take over an item.

## Moving work

You can move a chat to the factory, and move it back. Its conversation and its work move with it.

**To the factory:**

1. Open the chat's **Continue On ▸** menu.
2. Pick the factory's name. To keep the chat to yourself, pick the factory's name with
   **Private** after it. Otherwise it is Open, and everyone on the factory sees it and can work in
   it.
3. Pick what it runs with on the factory.

**Back to your Mac:**

1. Open the chat's **Continue On ▸** menu, and pick **This Mac**.

A chat that has no worktree moves as a chat, with its conversation and scratch folder.

Beluga moves the branch, the changes you have not committed, the scratch folder, and the
conversation. The project is made ready on the other side if it needs to be. The old copy is
archived once the new one is there. If the agent is at work, Beluga asks if you want to continue
once its turn ends.

**Run tests on the factory.** A chat on your Mac can run a command of its worktree on the factory:
its tests, or a build. Ask your agent to run it there. The worktree goes to the factory, the
command runs there in the queue, and the output comes back to the chat. Beluga then deletes the
temporary worktree, unless you asked to keep it. Your changes are not committed for you.

### Ready to pick up

When your computers are off, the factory can still run work for you: a Slack mention it took, a
queued run, an unattended run. When you come back, that work waits for you as a **Ready to pick up**
card in **Needs You**, on your computer and on your phone. Beluga also sends a notification. When
you open that chat on the factory, a strip under its header says the same thing, with the same two
buttons. While it moves, the strip shows what comes along.

- **Continue Here** moves it to the computer you pressed it on, with **Continue On**. The branch,
  the changes you have not committed, the scratch folder and the conversation come along. The
  factory's copy is archived. The chat then opens, ready for your next message. If its agent is
  still at work on the factory, the move waits until that turn ends.
- **Not Now** hides the card on that computer. The chat stays on the factory, and you can still
  move it later with **Continue On**.

Which chats get a card (the rule the factory keeps):

1. You are away while none of your devices is linked to the factory. Beluga counts you as away 15
   minutes after your last link went.
2. When you are back, each chat or worktree you own there that ran while you were away gets a
   card. It ran if its agent wrote anything in it after you went.
3. The card goes when the chat leaves the factory (it moved or was archived), or when a new turn
   starts in it there (you, or someone you let in, wrote in it).

Work the factory owns itself, or that someone else owns, never gets a card for you. Continue Here
moves what Continue On moves: a worktree, or a chat (with its worktree's branch and changes, or
alone as a chat). If the move can't be made, a notification says why, and the chat stays
on the factory as it was.

## Your agent using the factory

Your agent can work with the factory for you. These are the things it can do:

- see your factories, their queue, and what you may see on them;
- make one of your items Open, Claimed or Private, and say who may come in;
- knock on a Claimed or Private item, claim an item, or release your claim;
- follow a factory's sentinel, or stop following it;
- move or cancel one of your own waiting items;
- run a command of your worktree on the factory;
- let one of your items run unattended, or read how an unattended item ended;
- continue one of your items with another sign-in;
- for admins: change the upkeep, read the Set Up checklist, install a tool, add a project, and
  change the mailbox.

Each of these asks you first, every time. Nothing happens until you say yes.

## Sentinels and Follow

A sentinel on the factory reports its results. Its owner hears each result. Any member can
**Follow** a sentinel they can see, and then the results reach them too.

A sentinel made **For the Team** sends its results to every member who can see it. A Private
sentinel is only heard of by the people who can see it.

## Slack

A factory can run your Slack mentions. If your team has a factory, a mention can run there. Say
"on build-box" in the mention, for example. It keeps running even when your Macs are off.
The full steps are in [Slack](slack.md).

## Use Its Models Here

A factory can keep a local model server, such as Ollama or a llama.cpp server. When an admin adds
it as a local model (a runner, above), every member can use it from their own Mac for chats that
run on that Mac. You set up nothing:

- The model is in the picker under **Local model**, as *lucebox's models* with its model names. Codex
  and OpenCode list it in their **Local models** group too.
- It is on by default. To turn it off, open **Settings › Your Computers** › the factory's row, and
  turn off **Use Its Models Here** under **Its Models on This Mac**.
- While the factory is offline, its models stay in the picker, greyed.

Beluga carries each request to the runner's port over Beluga's own end-to-end link. The factory
opens a member's request only to the ports of its own local models, on its own `127.0.0.1`, and
never to any other port. A runner on another computer of the network is not offered. The details
are in [Local models](local-models.md#a-computers-models-use-its-models-here).

## Desktop

A factory on Linux can show a full desktop, and you can use it from your Mac. The steps are in
[Your computers](machines.md#desktop). In short:

1. Open the factory's computer page, and click **Start Desktop**.
2. Pick **View Only** or **Control**.

Control passes to you after a short notice. The desktop stops after two hours with nobody using
it. Start Desktop works on Linux only.

## SSH

You can open a terminal on the factory from any terminal or editor:

```bash
ssh build-box.beluga
```

`build-box` is the factory's name, in lower case, with dashes. Beluga sets this up for you. The
steps are in [Your computers](machines.md#ssh). No port is opened on the factory.

## The phone

Your phone shows your factories under **Work**. It shows each factory's members, its chats and
plans, its queue, and what each one runs with.

Your phone also shows the things that wait for you as **Needs You** items: a knock on your item,
a join request (for an admin), a question a run parked, a result from a sentinel, and a health
problem, and your work that is **Ready to pick up**. You can answer a knock and a join request
there, and press **Continue Here** to move your work to your computer. You can also use **Continue Here With…**
and turn an item's **Run Unattended** switch on or off.

The phone has no admin settings. Desktop and SSH for a factory are set up on your Mac, not on
the phone.

## Updates

An admin updates the factory from its pane in **Settings › Your Computers**. Click **•••**, then **Update Beluga on \<name\>**.

An admin can also let the factory update by itself. Open **Upkeep…**, and turn on
**Update Beluga by itself, when nothing runs**. Beluga then updates only when nothing is running.

**Upkeep** is also set in **Upkeep…**, by an admin:

- **Clean up finished work.** Finished work is archived after a week, two weeks or a month.
- **Keep free on disk.** New work waits when the disk has less free than this.
- **Daily backup.** Choose a folder on the factory. Once a day, Beluga saves the factory's own
  settings there: its name, its members, who owns what, the queue and its limits, what each item
  runs with, and its upkeep. Sign-ins, tokens and invites are never saved in a backup.
- **Daily spend per person.** Limit what each person spends on the factory's own keys each day.
  The presets are no limit, 5, 20 or 50. Subscriptions are not counted.

## Removing someone

An admin can remove a member:

1. Open the factory's people list.
2. Click **Remove** beside the member's name, and confirm.

The member's devices are cut off from the factory at once. They can no longer reach it.

## Lock it to your company's Tailscale

A locked factory can be reached only over your company's Tailscale network (its tailnet), and only
by a member whose Tailscale login is at your company's domain. When someone leaves the company and
loses their company login, they lose the factory at the same moment. Nobody can loosen the lock from
Beluga, an admin included. It changes only at the device itself.

### Set up a new device from nothing

Do these steps at the device's own console: its keyboard and screen, or the server's out-of-band
console. Do not do them over ssh: Beluga refuses to set the lock from a remote session.

1. Install Tailscale and join the device to the company tailnet: `curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up`.
2. In the Tailscale admin console, open **Machines**, find the device, and click **Disable key expiry**.
3. In the same place, click **Edit ACL tags** and give it a tag (for example `tag:factory`). Then it
   belongs to no one's login, and it stays when the person who set it up leaves.
4. Set Beluga up as a factory: `beluga factory setup`.
5. Lock it: `sudo beluga factory lock --tailscale --domain company.com`. Add `--tailnet <name>` to
   accept only your own tailnet. To accept more than one domain, separate them with commas. When
   `sudo` can't find `beluga`, run `sudo "$(command -v beluga)" factory lock …` instead.
6. Check the whole device: `beluga factory lock check`. It lists what still listens beyond the
   tailnet (the ssh server, a model server, any other port), each with the one line that closes it.
   It changes nothing.
7. Turn on the firewall part: `sudo beluga factory lock harden`. On Ubuntu it shows the `ufw`
   commands it will run, asks, and then lets in only the tailnet. It does not change the ssh
   server's or the model server's own settings: it says those lines, and you run them.
8. Run `beluga factory lock check` again. When it says nothing listens beyond the tailnet, invite people.

On macOS and Windows, `check` works the same, and `harden` gives the lines to run by hand.

### From the app on the device

When a screen and keyboard are plugged into the device and the Beluga app runs there, you can do
steps 5 to 8 without typing a command:

1. In the app on the device, open **Settings › Factory**.
2. Check the company domain. Beluga suggests the one from this device's Tailscale login.
3. Click **Lock This Factory…**. Read what changes, and click **Lock**.
4. Type an administrator's password in your system's own prompt. Beluga never sees it.
5. Click **Check the Device**. To turn on the firewall, click **•••** and then **Harden…**.

**Remove the Lock…** is also behind **•••**. The page shows only in the app on the device itself.
In a member's app, and on the factory's remote Desktop, the lock can't be changed: use the device's
own screen and keyboard. A device with no screen has no page: use the command at its console, or
plug in a screen and keyboard for the moment. On macOS and Windows the page shows the command to run.

### What members see

- The factory's pane in Settings and its Upkeep sheet show the lock in one line, for example: *Only through
  company.com's Tailscale. Set on the device on 19 Dec 2026. To change it, use the device itself.*
  There is no button for it. The phone shows the same line.
- The health line says **Locked**, and says when a port is still open on the office network.
- The Join sheet says the factory needs the company's Tailscale, with the tailnet's name, before Join.
- When your computer is not on the tailnet, the app says **Turn Tailscale on to reach \<name\>.**
- The mailbox for outside friends is off while the factory is locked. Its switch says why.
- Public browser access (`beluga web --public`) is off. Browsers come in only over the tailnet (`beluga web --tailscale`).

### When someone leaves

When a member's Tailscale login is gone from the tailnet, the factory refuses them at once. Then it
removes them with the usual cleanup: their devices are cut off, their sign-ins, GitHub token and
ssh keys are deleted, their work goes to an admin, and their mail is deleted. The admins get one
notice. That person could read what the factory holds, so change these:

1. The factory's own API keys.
2. The projects' variables.
3. The Slack tokens.
4. The factory's GitHub sign-in.

### Who can undo it

Only a person at the device with its administrator password can change or remove the lock:
`sudo beluga factory unlock`, at the console. Whoever holds that password is the root of the lock.
`beluga factory lock status` shows the lock to anyone, from anywhere.

### What it doesn't cover

- A secret a person already saw. Change it.
- A program someone left running on the device. Look at what runs there.
- A copy on their own computer: files, worktrees or sign-ins they took before they left.
- Other ways into the device that `beluga factory lock check` can't see, such as a remote console card.

## Leaving

To leave a factory:

1. Open **Settings › Your Computers** › the factory's row, click **•••**, and click **Leave \<name\>…**.
2. Click **Leave** to confirm.

You stop seeing the factory's chats, plans and queue, and your work there stops. A teammate can
invite you again. The last admin can't leave.

## What a factory is not

A factory is a shared computer. Read this before you add one.

- **Everything on a factory runs under one login.** Every run there uses the same user account
  on the computer.
- **Teammates there can read its files.** That includes files in another person's worktree.
- **Teammates there can read the variables sent to it,** and any sign-in kept on it.
- **A sign-in you add there is kept on the factory.** Other people's work can run with the same
  computer, so a sign-in on it is only as safe as the people who use the factory.

Use a factory with people you work with. Do not put a secret there that you would not show them.
For how the factory keeps its files and sign-ins, see [Security](security.md#factory).

## On macOS, Windows and Linux

A member can use a factory from any of the three systems. These differences apply.

| | macOS | Windows | Linux |
|---|---|---|---|
| Join a factory, work there, knock, claim | Yes | Yes | Yes |
| SSH config folder | `~/.ssh/beluga` | `%USERPROFILE%\.ssh\beluga` | `~/.ssh/beluga` |
| Adds one line to your `~/.ssh/config` | Yes | Yes | Yes |
| `ssh <name>.beluga` | Yes | Yes | Yes |
| Start Desktop | For a factory that runs Linux | For a factory that runs Linux | For a factory that runs Linux |
| Main shortcut key | ⌘ | Ctrl | Ctrl |
| Be a factory | Yes, as a launchd service | No, a factory needs a login service Beluga can install | Yes, as a systemd user service (the first target) |

A factory itself must be Linux or macOS. Set Up a Factory over SSH refuses other systems.

The shortcut keys are listed in [Beluga on Linux and Windows](linux-windows.md).

### What the factory needs on Ubuntu

- Ubuntu 20.04 or later, with curl and git (`sudo apt install git curl`).
- Beluga installed, as [Beluga on a server](headless.md) describes.
- A Claude subscription, or a sign-in for an agent you want on the factory. See
  [Signing Claude in on a server](headless.md#signing-claude-in-on-a-server).
- systemd, which Beluga uses to keep itself running. Lingering must be on for it to run after
  you log out. Beluga turns it on when it can.
- Administrator rights, only for the tools that need them (Docker, the SSH server, and the
  desktop packages). Beluga shows the command for each one, and the admin runs it.
- For **Start Desktop**: TigerVNC and a desktop session (XFCE). Beluga can install them.
- For **SSH**: the SSH server, which **Set Up…** can install.
