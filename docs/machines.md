# Your computers

Your Beluga app stays on the device in front of you, with its own windows, menus and shortcuts.
Your other computers (a Mac mini, an AWS, Google Cloud or Azure server, a Linux box under the desk,
a Raspberry Pi) do the work: worktrees, Claude Code and Codex runs, plans, sentinels, setups and dev
servers run there, and this Mac and your phone show it as it happens, the way you already see a
friend's work.

It isn't the browser version: nothing about the app comes from the computer. Only what you do and
what it shows cross your end-to-end link, so the app feels like a Mac app because it is one. When
to use which: [Beluga on a server](headless.md#a-computer-of-yours-or-a-browser).

Everything here is in **Settings › Your Computers**.

## Adding a computer

**Add a Computer…** opens on plain steps (BLG-1404):

1. Install Beluga on the other Mac or PC (**Get Beluga**).
2. Open Beluga there and click **I Already Use Beluga**.
3. On the same Wi-Fi, it shows up in the list by itself: click **Add…**, and pick the four pictures
   it shows. Otherwise, type the code it shows in the box and click **Add**.

Can't type on this Mac? **Show a Code Here Instead** shows a code here. On the new device, click
**I Already Use Beluga › Type a Code** and type it. The new device then hands its own pairing to
this Mac, and it goes on the same way: the four pictures here, **Allow** there, **Join** here. The
code works once, for 10 minutes (`src/machines/invite.ts`).

A Mac or PC with the Beluga app always joins as one of **your** devices, using your account. It
never keeps an account of its own on the network. (Before BLG-1401, a Windows PC was taken for a
headless server, because the app there is `beluga-mac.exe`.)

The **•••** next to the title has the other ways:

- **Add Over SSH…** Pick one of your hosts (from your ssh config) or type `you@host`, then **Add**.
  Beluga reaches it with your own ssh (your keys, your agent; it never asks for or keeps a
  password), puts Beluga on it and starts it when it needs to, and opens a pairing there. The
  pictures the computer printed over SSH have to match the ones the app shows; then you're asked
  to add it. From a terminal: `beluga connect you@host --pair`.
- **A Server Without the App…** On the computer, run `beluga pair --computer`: it prints a link, a
  12-character code and a QR, good once, for 10 minutes. Type the code (or paste the link) in the box
  on the first screen and press **Add**. On Windows, the installer puts the `beluga` command on your
  PATH (BLG-1400).

Either way you see **four pictures** here and on the computer. When they match, press **Join**:
your identity signs the computer in, and from then on it lets in your Beluga apps and phones, and
nobody else. You can add it from any Mac or PC of yours with the app, not only the one you set up
first: each one keeps a copy of your identity, signs the new device in, and your other devices
list it on their next sync. One without that copy says which device to add from, and when that
device is offline it says so. It never needs a port opened: it reaches you directly when the network allows, and
through a relay that carries only ciphertext when it doesn't.

### Names, icons and kinds

A computer works out what it is on its own, and each kind has its own mark:

- **A cloud server**: AWS, Google Cloud, Azure, DigitalOcean and Hetzner with their logo and
  region; Oracle Cloud, Akamai (Linode), Vultr, Scaleway, OVHcloud, Alibaba Cloud, UpCloud and
  Exoscale with their logo.
- **An app host** that says so in its environment: GitHub Codespaces, Fly.io, Railway, Render, or
  a Kubernetes pod.
- **A Linux computer** by its distribution (Ubuntu, Debian, Fedora, Arch, Alpine, CentOS, Red Hat,
  Rocky, AlmaLinux, openSUSE, NixOS, Linux Mint, Manjaro, Pop!_OS, Gentoo, Kali), with its logo and
  version ("Ubuntu 24.04"); any other Linux gets Tux.
- **A Raspberry Pi, or a Docker or Podman container**, with its logo; **WSL** shows its
  distribution ("Ubuntu 24.04 · WSL").
- **A virtual machine**: VMware and QEMU/KVM (Proxmox, UTM) with their logo; VirtualBox,
  Parallels, Hyper-V and Apple Virtualization in Beluga's own icon.
- **A Mac by model** (Mac mini, Mac Studio, iMac, MacBook) or **a Windows PC**, each drawn in
  Beluga's own icons: Apple and Microsoft don't let others use their logos.

That gives it a fitting mark and a name you can keep. Click its name to rename it, or use its **••• › Rename…**; **••• › Icon** picks Server,
Cloud, Desktop, Laptop, Chip or Box instead of its kind's.

Each row says, in a line, how it is: its kind, the memory it has free and how many tasks it runs,
or **Offline · seen 2 h ago**. What runs there now is listed under it; click one to open it.

### On another version

A computer on another version of Beluga is still listed, read-only, with why in plain words. Where
the computer is the older one, **Update It** updates it, but only once nothing runs there (no agent
working, no program in a terminal); otherwise it says what runs and offers **When They're Done** or
**Now**. Before your app updates to a version a computer couldn't follow, the update sheet names
the computers it would leave behind and offers to update them first.

Whatever their versions, your app reads each computer's state whole (`src/ipc/state-compat.ts`). A
part an older computer doesn't have, or a field it doesn't have inside one, reads as empty, never
as missing. An action from a newer computer that your app doesn't know is skipped, and a fresh copy
of its state follows within a few seconds. An action your app can't apply brings a fresh copy at
once. The computer's cached state on this Mac (`machines/cache.ts`) skips such an action the same way.

## Your other Macs and PCs

Every Mac or PC of yours that runs the Beluga app is the same you. There is no main one: each one
drives the others, and the others drive it.

- **Adding one.** On the new Mac or PC, click **I Already Use Beluga** on the welcome (BLG-1398).
  On the same network, your Beluga app asks **Add “name”?** by itself: click **Add…**, pick the
  four pictures the new one shows (out of three sets), then click **Allow** on the new one.
  Elsewhere, type the code it shows in **Add a Computer…**, or click **Show a Code Here Instead**
  there and type that code in **Type a Code** on the new one. (`beluga pair --computer` on it does
  the same from a terminal.) Because that Mac has the app, it joins as one
  of your devices, not as a computer that only does work.
- **How it is found.** While I Already Use Beluga shows, the new device says so over mDNS
  (`_beluga-pair._tcp.local`, `src/machines/nearby.ts`), with its pairing link. Anyone on the
  network can read that link, so it joins only when both sides say yes: Allow on the new device
  (the pairing holds the app's Join until then), and the right pictures picked on the app. A
  device you can't see can't be added by a blind click. Not Now keeps one device's offer away
  for 10 minutes.
- **Each drives the other.** Your other Mac is in **Your Computers** on this one, and this one is in
  its list. **Runs on** in either app can start a worktree, a run or a chat on the other.
- **Added as a computer, but it has the app.** A Mac or PC added before Beluga saw its app (an older
  Beluga there) joined as a computer you only drive. Each time your app asks it what it has free, it
  says it has the app. Your app then makes it one of your devices, with no step from you (BLG-1409):
  from then on each lists and drives the other.
- **Let My Other Devices Run Work Here** is on by default. Turn it off on a Mac, and your other
  devices can't start work there. Their **Runs on** says why.
- **Each one is you on the network.** Every Mac or PC of yours runs your friends network itself,
  so friends reach you on whichever is awake, with nothing to hand over and nothing to choose (see
  [Your friends network on every computer](#your-friends-network-on-every-computer)).
- **A headless computer only does work.** A Linux server or a Mac mini without the app is driven
  by your apps. It never drives a Mac.

## A copied Beluga

Migration Assistant, a Time Machine restore or a copy of `~/.beluga` brings your account to another
computer whole. Beluga sees that the hardware changed. Before anything goes online, it stops the
copy, so there is never a second you on the network. The copy asks once what it becomes:

- **Make It One of My Devices.** The copy gets its own key and address, and joins your devices as
  one more Mac, on your friends network beside your other computers. The Mac it came from lists it
  after their first sync.
- **Start Fresh.** The copied account goes into a folder in `~/.beluga` (it is kept, not deleted),
  and this computer starts as someone new.

**This Mac Is Me**, in Settings › Your Computers, is for one case only: the computer the copy came
from no longer runs Beluga as you (you replaced it). Then this computer becomes you on the network.
From a terminal: `beluga computers make-mine` or `beluga computers start-fresh`.

## Work another device asked for

When your MacBook starts a worktree on your Mac mini, the work belongs to the MacBook.

- **On the MacBook**, the work shows as usual, and its questions and approvals ring there.
- **On the Mac mini**, it is in its project in the sidebar (a chat is in Chats), with a laptop mark
  that says **For MacBook**. Its conversation is watch-only. It doesn't ring there while the MacBook is around.
- **Take Over Here** makes it the Mac mini's own work: the mark goes, the message box comes back, and its questions ring on the Mac mini.
- If the MacBook is gone for 15 minutes, the Mac mini rings for that work itself, so nothing waits
  where nobody sees it.

Your phone shows who asked for the work, and offers **Take Over Here** too.

## Your agent on your other devices

Your agent finds your other devices in `who_can`, by the name the app shows, marked `yours`.
`run_on` runs one command there and `get_file` copies one file here, as you: nobody is asked.
They go over the same link your app drives the device with (`machines.exec` and
`machines.download.piece`), and the result comes back as a friend's does.

- An offline device says so, with when it was last seen.
- A device with **Let My Other Devices Run Work Here** off says to turn it on.
- A device on an older Beluga says to update it.
- Secrets stay off-limits, as for every command and file. A quiet line on the device says what ran.

`ask_person` hands a whole job to the agent on your device (BLG-1420). The device starts a chat of
its own for it (`machines.ask`), in the project you name or as a plain chat, so you can follow or stop
it there. Your agent waits with short calls (`machines.ask.wait`), each over a fresh link, and the
chat's final answer comes back into the conversation that asked, as a friend's answer does.

- A device that is offline when you ask says so. One that goes offline while it works is tried again
  for 15 minutes, then the task ends in words; the chat there keeps what it did.
- Cancel stops the chat's run there too (`machines.ask.stop`).
- The job reads there as a message from an agent in another chat, not from you: it approves nothing.

## When you quit Beluga

**Keep Running**, in Settings › Your Computers, keeps Beluga running on this Mac after you quit the
app, and starts it again when you log in. Your other devices and your phone still reach this Mac
while the app is closed. It is off on a Mac you use, and on by itself on a computer of yours.

## Where new work runs

### Run New Work On

**Settings › Your Computers › Run New Work On** says where the worktrees, runs, plans and
sentinels you start from now on go:

- **This Mac** (the computer in front of you), the default.
- **A computer of yours**, by name.
- **Best Available**: the computer with the most room right now. It weighs which ones are online,
  on your version, have the agent signed in and under its usage limit, already have the project
  (or can clone it), and how much memory, disk and load they have. When this Mac is the least busy,
  work stays here. Its line says which computer it would pick now, and why.

The setting says where new work goes now, and why: when the computer you chose is offline, on
another version or doesn't have your agent signed in, new work runs on this Mac for now, and it
says so. A computer is judged for the agent the work runs on: with Codex as your agent (or as the
project's), a computer with Codex signed in takes the work, Claude or not.

### Runs on, per task

Once you have a computer, a **Runs on** chip sits beside the mode and model wherever work is made:
the chat's box, a project's home, New Plan and New Sentinel. It starts from Run New Work On and
remembers your last pick per project.

Its menu lists **This Mac**, each computer with its line, and **Best Available**. The agent it
checks for is the work's own: the one picked for it, else the project's, else yours. A computer that
can't run that agent is greyed, with why: **Codex isn't signed in there**, **Claude's limit resets
at 16:00**, **On another version: update it in Settings**.

A computer that doesn't answer now (**Offline since 14:02 · reached when you send**) can still be
picked: it may only be asleep. When you send, the work's page says **Reaching …** while your app
tries it again; once it answers, the work starts there as usual. If it still doesn't answer, the
page says so in plain words, with **Try Again**, and nothing is lost. Work is never quietly made
somewhere you didn't choose.

Without a computer paired, there's no chip and nothing changes.

### What it looks like

A worktree on a computer is in your sidebar like any other, its computer's icon beside it, under
**On your computers** where that helps. Its toolbar names the computer, and says **Slow** or
**Reconnecting** when the link is. Its chat, files, changes, terminal and Background tab work as
they do here: everything runs on the computer, and only what you see crosses.

The bell and the Dock count every computer's notices. Each says which computer it's from, opens
there, and an answer you give goes back to that computer. Do Not Disturb here silences them all.

## Getting a computer ready

When you start work on a computer that doesn't have the project yet, the new worktree shows
**Getting … ready** and each step as it goes, on the computer's own system with its own git, gh and
tools:

1. Its projects folder.
2. A clone of the project (with gh's sign-in there, when it has one; **Sign gh in on …** when a
   private GitHub repository needs it).
3. The tools the project's own files ask for (a Node version, Python, Go…). What's missing is named
   first; **Install Them** installs it the system's own way, as your user when it can.
4. Its setup, worked out for that system and kept there for the next worktree.

Errors are said in plain words, and nothing installs without your say. The next worktree in that
project starts at once.

## Use Its Models Here

A computer with a local model server (Ollama) can share its models with this Mac.

1. Open the computer's **•••** menu.
2. Turn on **Use Its Models Here**.

While it is on, the computer's models appear in this Mac's model picker, named after the
computer. Turn it off to remove them. While it is on, **Copy Models Address** and **Copy Models Key**
give you the address and key for your own scripts and tools. For the models themselves, see
[Local models](local-models.md). A factory has the same switch. See [Factories](factory.md).

## Desktop

A Linux computer can show its full desktop in Beluga. A Mac or a Windows PC has its own screen,
so it has no **Start Desktop**.

1. Open the Linux computer's page, and click **Start Desktop**. Beluga starts a desktop there and
   shows it in the page. The picture fits the pane.
2. Pick **View Only** to watch, or **Control** to work in it.
3. Use **Full Screen** for the whole window, or **Stop Desktop** to end it.

When someone asks to take control, the person in control sees the request for five seconds. Then
control passes to them. A desktop stops by itself after two hours with nobody using it.

Start Desktop needs TigerVNC and an XFCE desktop on the Linux computer. Beluga can install them.
A factory has the same desktop. See [Factories](factory.md#desktop).

## SSH

Every computer you drive can be reached with `ssh` from any terminal or editor, as
`<name>.beluga`. The name is the computer's name in lower case, with dashes:

```bash
ssh build-box.beluga
```

Beluga uses your own ssh: your keys and your agent. It never asks for or keeps a password. No
port is opened on the computer. The connection goes through Beluga.

Beluga keeps its own files in one folder: `~/.ssh/beluga` on a Mac or Linux, and
`%USERPROFILE%\.ssh\beluga` on Windows. There is one config file in it, with one block for each
computer, and a list of the computers' keys. Your own `~/.ssh/config` gets one `Include` line at
its top, after you say yes once. Every other line of it stays as it was.

To open a computer's folder in an editor, see [Open in Editor](#files) above. A factory is
reached the same way. See [Factories](factory.md#ssh).

## .env files

### Your devices with the app

Your Macs and PCs with the app keep the same .env files and the same variables, with no ask. Each
project's .env files (in its main folder, for a project both devices have: the same origin, or the
same name when it has none) go both ways on the sync your devices already run, every 30 seconds and
on a change. The newest change wins, and a file removed on one device is removed on the others. When
a sync replaces or removes a file, the old copy stays in `~/.beluga/env-replaced` on that device,
readable only by you; it is never sent. New worktrees copy the files from the main folder as always.
Your variables from **Settings › Environment** go the same way.

**Settings › Your Computers › Keep the Same .env Files and Variables** says so, and turning it off
on one device turns it off on all of them. Values are never logged, never in a message, and never on
the phone. Keys, certificates, anything in `.ssh` or `.aws`, links, and Beluga's own files are never
sent, and the receiving device checks this again.

### Headless computers

A worktree made on a computer needs the project's .env files, which are on this Mac. When the
computer's copy of the project lacks ones this Mac has, the new worktree (in its conversation and on
the project's page) asks with **their names only**:

- **Send Once**: sent over your end-to-end link and written there for this project's worktrees,
  readable only by you.
- **Don't Send**: nothing goes.
- **••• › Always for This Project**: sent without asking from then on.

**Settings › Your Computers › Env files sent without asking** lists the projects you said always
for, and **Ask Again** takes it back. Values are never logged, never in an ask, and never on the
phone. Templates (`.env.example`…) are ordinary files and aren't asked about. Keys, certificates,
anything in `.ssh` or `.aws`, and Beluga's own files are never sent, whatever you choose.

Dropping a file from Finder on a chat that runs on a computer sends it there, a piece at a time
with its progress in the box. An env file dropped there asks the same way (**Send Once** or
**Don't Send**); a key or a file from a credential folder is refused, with why.

### Your own variables

The variables you set in **Settings › Environment** are yours, not a project's. They go to a headless
computer only when you say so: a computer's **••• › Keep My Secrets in Sync With …** asks once,
then sends them over your end-to-end link and keeps them in step both ways. **Stop Syncing My
Secrets** stops it; the ones already there stay.

## Ports

A dev server in a worktree on a computer opens on this Mac as if it ran here. The worktree's
**Background** tab lists each server under **Ports**, with **Open** at `localhost:<port>`. It uses
the same port when it's free, so OAuth callbacks, CORS and hot reload keep working; when this Mac
already uses that port, the next free one, and the tab says which.

The other way round, **Share a Port from This Mac** lets the computer reach a service running here
(a local database, an emulator): type the port and **Share**. Only the ports you shared are
reachable from the computer, and **Unshare** closes one at once.

## Files

A computer's files open in Files and the reader as this Mac's do. What you read is streamed: the
file under the pointer is fetched ahead, so it opens at once, and the next part is there before you
scroll to it. Searching and diffs run on the computer, and only their results come back.

- A file there is copied to this Mac when you use it: **Show in Finder**, **Open** and **Copy Path**
  act on that copy, so the path you copy is a file here. Opening a picture big copies it too.
  Nothing is copied before you use it.
- A picture a chat there shows comes as a small preview the computer makes (720 px on its longest
  side, a JPEG of a few tens of KB). The preview is kept here, so scrolling back fetches nothing, and
  a picture that did not change is never sent again. Offline, the kept preview and copies still
  show; with nothing kept, Beluga says so.
- **Open in Editor** opens the computer's folder in VS Code or Cursor over Remote-SSH, for a
  computer you added over SSH.
- Pictures you paste or drop go as they do here.

What you looked at is kept on this Mac (capped, the oldest going first), so it stays readable when
the computer is offline. The copies of files you used and the previews are kept the same way (up to 1 GB, the least
used going first). Secrets are never kept or copied. Forgetting a computer clears what was kept of it.

## Moving work

- **Move to This Mac** (BLG-1466). A worktree that runs on another computer of yours shows one line
  above its message box: **Runs on Lenovo**, and that you drive it from here. Work you started on
  that computer itself shows there too; there is nothing to take over, because it is already yours.
  **Move to This Mac** moves it here, as **Continue On ▸ This Mac** does.
- **Move When It's Back.** The move needs that computer on: its changes not committed and its
  conversation are only there. While it's offline, the line says so (**Runs on Lenovo, which is
  offline, seen 2 h ago**) and offers **Move When It's Back**. The move then waits on this Mac, even
  after you quit the app, and starts by itself once the computer answers. **Cancel** takes it back.
  If the move fails, the line says why, with **Try Again**, and the worktree stays where it was.
- **A worktree's Runs on chip** (beside the model, in a worktree that has started) and its
  **⋯ › Continue On ▸** move it to another of your computers (or back to This Mac) with its branch,
  its changes not committed (they arrive not committed, as they were), its `.beluga/scratch` folder
  and its conversation. On the chip, a pick moves nothing yet: it says **Continues on build-box with
  your next message**, and its ✕ takes the pick back. Send moves it, and its agent there answers that
  message. If its agent is at work, it continues there once the turn ends, and the chip says so. The project is
  got ready there if needed, the .env is asked about as for any new worktree, and the old one is
  archived once the new one is there (**Continued on …** in its details). Your next message there
  picks up the conversation.
- **A plan's ⋯ › Move To ▸** moves it between milestones (**Pause and Move** while something runs in
  it). Its worktrees' changes not committed and scratch files go along as they are, never committed
  for you: each milestone's next agent there finds them in its new worktree (a patch that no longer
  applies is kept in its scratch folder as `carried-changes.patch`). A computer that's asleep is
  listed too, and woken first. It lands paused and resumes there if it was running; the old copy
  stays as its record (**Moved to …**), and only the new one is listed and asks you things.
- **A sentinel's ⋯ › Move To ▸** moves it, its runs, kept numbers and dashboard tiles, so an
  always-on computer watches for you. Its sources are checked with that computer's variables, and
  it's turned on there if it was on and nothing stands in the way; otherwise it waits there,
  paused, saying why.

Nothing is dropped halfway: until the copy is in, the original stays where it was as it was.

## Your sentinels follow you

Your sentinels are the same on every computer of yours that's one of you on your friends network
(BLG-1499). Make one, change it, turn it on or off, or delete it on one computer, and the others
show the same in a moment. A computer that was off catches up when it's back.

- **Each run happens once.** Your linked computers pick one to run each scheduled time and each
  event (see What still has one runner). When that one sleeps, the next one takes over, and a slot
  that already ran is never run again.
- **Its project, there.** A sentinel's project is found on the other computer by its git origin,
  else by its name. When the project isn't there, the sentinel still shows there and says **Its
  project … isn't on the Mac: your other computers run it**. It never runs there until you add
  the project.
- **What stays on each computer.** Its runs, its kept numbers, how many runs failed in a row, what
  its trigger saw last and a webhook's secrets.
- **What never goes.** A webhook sentinel (its address belongs to one computer), one that wakes a
  chat (the chat belongs to one computer) and one another device asked for.
- **Two changes while apart.** The later one wins. A delete wins over a change made before it.
- **Move To** is for a computer that only does work and isn't one of you on the network. A
  sentinel already on the other computer through the network isn't moved: it says it's there.

## Your settings follow you

Your models, effort, notifications, Run New Work On and the rest follow you to every computer by
themselves. Each computer keeps what belongs to it: its paths, shell, service, browser access and
phones. A change goes at once; a computer that's offline gets it when it's back, and what changed
there meanwhile comes back the same way. The same setting changed in two places while they were
apart keeps the latest, and **Your Settings** says so, with **Got It**.

## Your friends network on every computer

Every Mac and PC of yours is you on the network, all at once (BLG-1486). Nothing moves between them
and nobody picks one: friends see one of you, whichever of your computers is awake.

- **Each runs it as itself.** Every computer of yours goes on the network with your account's key,
  at an address of its own. Your account keeps a signed list of those addresses, and friends link to
  each one, so a message reaches every computer of yours that's on. Your friends, chats, groups and
  what you've read stay the same on all of them.
- **A computer that just joined** is known to the others after their first sync, which carries the
  list both ways. **Forget** takes a computer off the list too: friends and your other computers stop
  talking to it, and it leaves the network and says so.
- **A computer without the app.** A server or a Mac mini that only does work can be one of your
  computers on the network too, always on, so friends reach you while your Macs and PCs sleep.
  **Add a Computer…** asks once, when it's added: **Let it be one of your computers on your friends
  network?** Say **Let It**, and your app gives it a copy of your account's key over your end-to-end
  link; your friends and chats follow it over the network. **Not Now** keeps it a computer that only
  does work. Its **•••** › **Be Me While My Devices Sleep** changes your answer; turned off, its copy
  goes and it leaves the network.
- **What still has one runner.** A few things must happen once, not on every computer. Your
  computers that are linked pick one for each, and when that one sleeps or quits, the next one takes
  over in a moment, with nobody seeing it:
  - A **sentinel** kept on more than one of your computers runs each scheduled time, and each
    GitHub, Stripe, uptime, Sentry or Plastic event, on one of them. Run Now runs where you ask. A
    Beluga event (a task done, a pull request merged) runs on the computer where it happened.
  - A **friend's ask** runs on the computer that has the project it names, else on the one **Run New
    Work On** names, else on the one your computers picked. The computer it reached passes it there,
    and an ask that arrives twice (a resend, the mailbox) still runs once.
  - **Your phone** is told what friends say by one of your computers, so one message is one
    notification.
- **Friends on an older Beluga** reach you at your account's address from before: one of your
  computers keeps it open for them, and another takes it over when that one goes.
- **Delivered and Seen.** A friend's message to you shows **Delivered** as soon as one of your
  computers has it, and **Seen** once you open it on a Mac or your phone.
- **Your phone** reaches your friends through any of your computers whose link is open: People and
  chats read from it, messages you send go from it, and new messages still notify.
- **From before.** Always On and the lease are gone. A computer that was your Always On is simply one
  of your computers now. While a computer of yours still runs an older Beluga, it keeps your network
  as it did, and the account's address from before stays with it until it's updated; your updated
  computers run beside it at their own addresses.

### Team-ups on all your computers

A team-up belongs to your account, not to one computer (BLG-1484). Every computer of yours with the
app runs the network and its own team-ups, and talks to your teammates itself. No computer is in
charge of the others.

- **A team-up is per repository.** The same GitHub repository on two of your computers is one
  team-up and one board. Each computer works on its own project with that repository; a computer
  without it knows the team-up, and shows nothing for it.
- **Your computers keep it in step.** Who you teamed up with, offers, Not Now, who left, who's on
  each team, and what your friends' Macs said they have, stay the same on every computer of yours
  (the `team` store, `src/core/team/account.ts`). Each repository's board does too (a store per
  repository, `src/core/team/board-sync.ts`): a task changed on one computer reaches your teammates
  from it, and your other computers from it as well. Your computers compare when they link up, so
  one that was asleep catches up.
- **A friend's message finds the right computer.** A friend's Mac sends to whichever computer of
  yours it has the best link to. That computer handles finding teammates, teaming up, leaving and
  the roster itself. A message for a project it doesn't have goes over your own link to a computer
  of yours that has it (`src/core/team/siblings.ts`), and a knock goes to the computer whose
  worktree does the task. The friend's Mac keeps the message until a computer that can take it
  has it, also while that computer sleeps. A request (a knock, an `.env` ask, a review) is handled
  once, never on two computers.
- **You're one person to your team.** Your teammates see you once, whichever computers you use. You
  are working on a task while any computer of yours is. When two tasks get the same number, one
  computer of yours settles it (the first with the repository by its address), the same one
  whichever of them sees the clash.
- **Every computer shows the same team.** **Team Up**, **Leave Team** and **Remove** work on any
  computer that has the project. An offer or an invite is announced once, by one computer that has
  the repository.
- **Team-ups from before.** Team files written while one computer kept every team-up said which
  computer had each project. When that computer starts, it fills in the repository, and the team's
  roster and any invite on its way move over to it. Your other computers learn the rest when they
  link up. Nothing is lost.

## Your phone without this Mac

Your phone already knows your computers: this Mac tells it about each one, and the phone reaches
each directly with the pairing it has, so work goes on while this Mac sleeps or is closed.

On the phone, **Work** lists each computer under **Your Computers**, with its icon and line;
its conversations open over its own link, and read-only from the phone's copy while it's away.
**Needs You** gathers every computer's, each saying which, and an answer goes back to that computer.
**New Task › Runs on** lists your computers with the same lines as the Mac's menu; picking one
lists its projects and starts the work there.

## Offline computers

A computer of yours stays awake by itself while it's on power, so it doesn't drop off while it's
idle (a Mac mini, a desktop). A laptop on battery still sleeps, and closing its lid still sleeps it:
macOS doesn't let an app stop that.

A computer that's offline stays in your list, greyed, with when it was last seen. Its worktrees
stay in your sidebar and open from what this Mac last saw, read-only, files you looked at included.
Calls that need it say so at once instead of waiting. When it's back, each window catches up by
itself, terminals included; nothing to reload.

- **Messages wait for it.** A message you send to its conversation while it's offline waits above
  the message box as **Waiting for <computer>**, with **Cancel**. It sends itself, in order, when the
  computer is back, also after this Mac restarts. Up to 50 messages wait for each computer. Other
  actions (stop, approve, git) say at once that the computer can't be reached.
- **Waking it.** When a computer on the same network doesn't answer, Beluga sends it a Wake-on-LAN
  packet, then asks again. A Mac wakes for it with **Wake for network access** on (System Settings ›
  Energy). Off that network, Beluga doesn't try.
- **Your phone** lists the messages that wait, on Home, each with **Cancel**.

A link that drops while you work doesn't freeze anything: the toolbar says **Reconnecting**, and the
app dials again by itself.

## Your account

Your account is a file you can save, sign out of and sign back in with, on any of your devices.
See the [accounts guide](guide/accounts.md).

## Forgetting a computer

**A computer's ••• › Forget …** (or `beluga computers forget <name>` on any of your devices) cuts it
off at once there, and on your other devices as soon as they hear. What this Mac kept of it goes
with it. On the computer, `beluga computers` lists the apps and phones that may drive it.

What crosses the link, and what a computer may and may not ask of your app:
[docs/security.md](security.md#machines-your-computers).
