<p align="center">
  <img src="assets/logo.svg" alt="" width="96">
</p>
<h1 align="center">Beluga</h1>

<p align="center">
  <b>A desktop app that runs a coding agent on each of your tasks, side by side.<br>When your agent needs something from a friend's computer, it can ask their agent.</b>
</p>

<p align="center">
  <a href="https://github.com/beluga-labs/beluga/releases/latest"><img src="https://img.shields.io/github/v/release/beluga-labs/beluga?display_name=release&label=Download%20for%20Mac&logo=apple&color=0a84ff&style=for-the-badge" alt="Download Beluga for Mac"></a>
  <a href="https://github.com/beluga-labs/beluga/releases/latest"><img src="https://img.shields.io/github/v/release/beluga-labs/beluga?display_name=release&label=Download%20for%20Linux&logo=linux&logoColor=white&color=e8a33d&style=for-the-badge" alt="Download Beluga for Linux"></a>
  <a href="https://github.com/beluga-labs/beluga/releases/latest"><img src="https://img.shields.io/github/v/release/beluga-labs/beluga?display_name=release&label=Download%20for%20Windows&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI%2BPHBhdGggZmlsbD0id2hpdGUiIGQ9Ik0wIDMuNCA5LjggMnY5LjRIMHptMTEgLTEuNkwyNCAwdjExLjNIMTF6TTAgMTIuNmg5LjhWMjJMMCAyMC42em0xMSAwaDEzVjI0bC0xMy0xLjh6Ii8%2BPC9zdmc%2B&color=4f9de0&style=for-the-badge" alt="Download Beluga for Windows"></a>
</p>
<p align="center">
  <sub>macOS 13+ (Apple Silicon) · Linux x64 (AppImage, .deb, .rpm) · Windows 10+ x64 · updates itself</sub>
</p>

## What it does

- **[Run several tasks at once](#run-several-tasks-at-once)**: every task gets its own worktree, branch and agent, and they all run side by side.
- **[Screenshots and logs as they land](#screenshots-and-logs-as-they-land)**: what your agent makes on the way shows up in Scratch while it's still working.
- **[Tables, charts and diagrams in the chat](#tables-charts-and-diagrams-in-the-chat)**: ask about your data and get a table you can sort; ask how code works and get a diagram.
- **[Ask a friend's agent](#ask-a-friends-agent)**: tag a friend and your agent asks theirs to do it on their computer, after they click Allow.
- **[Invite a friend into your session](#invite-a-friend-into-your-session)**: they watch your agent work live, or talk to it with you.
- **[Sentinel](#sentinel)**: work you describe once runs on a schedule or when something happens, and leaves a report.
- **[Run it on a server](#run-it-on-a-server)**: put it on a computer that stays on, then use it from your phone or any browser.

## Install

1. **[Download Beluga](https://github.com/beluga-labs/beluga/releases/latest)** and open it.
2. Connect your coding agent.
3. To work with friends: **Friends › Turn On**, then **Add a Friend**.

<details>
<summary>Trouble opening it?</summary>

- **Mac:** Beluga isn't notarized yet. Go to **System Settings › Privacy & Security** and click **Open Anyway**. If it says **"is damaged"**, run `xattr -dr com.apple.quarantine /Applications/Beluga.app` once. Homebrew works too: `brew install --cask beluga-labs/beluga/beluga`.
- **Windows:** click **More info › Run anyway**, and install [Git for Windows](https://git-scm.com/download/win).
- **Linux:** make the `.AppImage` executable, or install the `.deb` / `.rpm`.

</details>

---

## Run several tasks at once

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/scenes/parallel-dark.gif">
    <img src="assets/scenes/parallel-dark-still.png" alt="Three repositories stacked in depth, web, api and ios, each with three worktrees whose agents move from working to a pull request to merged" width="720">
  </picture>
</p>

Describe a task and Beluga makes a fresh worktree for it: its own folder, branch and agent, named for the task. Your main folder stays untouched (there, your agent only reads), and every task runs at the same time, in one repository or across all of them.

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/mac/worktree-per-task.gif">
    <img src="assets/mac/worktree-per-task-still.png" alt="Asking your agent to add rate limiting in the add-auth worktree: its steps appear live, the changed files show in the right panel, and it's ready to merge" width="900">
  </picture>
</p>
<p align="center"><sub><b>A worktree per task</b>: the sidebar shows who is working, what is ready to merge and what needs you. Changes, diffs, files and terminals sit beside the chat; commit, open a pull request or merge in one click.</sub></p>

## Screenshots and logs as they land

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/scenes/scratch-dark.gif">
    <img src="assets/scenes/scratch-dark-still.png" alt="Asked to check the login page on a phone, the agent is still working while a screenshot at 375 px, the console log and the layout as JSON land in its Scratch folder one by one, each a click to open" width="720">
  </picture>
</p>

Ask your agent to check a page or run the tests, and what it makes on the way lands in the **Scratch** tab as it goes: the screenshot it just took, the test log, the JSON an API sent back. Open any of it while the run is still going; you don't wait for the end. Your agent attaches the best of it to the task as proof.

Every file it reads and command it runs shows up in the conversation too. If it heads the wrong way, send a message and it changes course without starting over.

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/mac/scratch.gif">
    <img src="assets/mac/scratch-still.png" alt="Asking your agent to review the changes and screenshot the login page: three reviewer sub-agents start, and the Scratch tab fills up live with a test log that grows to 27 passed, a screenshot of the login page and the session response as JSON" width="900">
  </picture>
</p>
<p align="center"><sub><b>Scratch</b>: a test log that grows to 27 passed, a screenshot of the login page and an API response, live. The folder stays out of git.</sub></p>

## Tables, charts and diagrams in the chat

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/scenes/tables-dark.gif">
    <img src="assets/scenes/tables-dark-still.png" alt="Asked which customers churned last month, the agent finds the database and answers with a live table; then it is sorted by MRR, paged, filtered to the Team plan and searched, right in the chat" width="800">
  </picture>
</p>

Ask about your data and your agent finds the database, connects and runs the query; the answer is a live table you can sort, search and turn into a chart. Ask how something works and it draws a diagram. Ask what is left and your tasks show up as cards. You explore all of it without asking again.

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/mac/views.gif">
    <img src="assets/mac/views-still.png" alt="Asking 'show me the payments dashboard': your agent answers with stat tiles (revenue, payments, failed rate, p95), an area chart of payments per day whose legend turns series off and on, and a table of the latest orders paged straight from the source" width="900">
  </picture>
</p>
<p align="center"><sub><b>Charts, stats and tables</b>: line, area, bar, pie, scatter, gantt, heatmap, calendar. A table pages, sorts and searches by itself, straight from a file, a database, a URL or a command. <a href="docs/views.md">More</a></sub></p>

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/mac/graph.gif">
    <img src="assets/mac/graph-still.png" alt="Asking your agent to visualize how a payment flows: an interactive diagram from the web app through the Express server, Stripe and the webhook handler to the orders table, then a step-by-step walkthrough that highlights each part" width="900">
  </picture>
</p>
<p align="center"><sub><b>Diagrams</b> of how your code fits together: hover a part to see what it touches, click it for details, or let your agent walk you through it step by step. <a href="docs/graphs.md">More</a></sub></p>

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/mac/tasks.gif">
    <img src="assets/mac/tasks-still.png" alt="Asking 'where do my tasks stand?': the answer shows live task cards with their status, then the project's task board as a list, a board with a column per status, and a graph of which task waits on which" width="900">
  </picture>
</p>
<p align="center"><sub><b>Tasks</b>: a board for every project, shared with friends. Your agent opens tasks when you ask for several things at once and moves them along as it works. A task is done when its worktree merges. <a href="docs/tasks-and-plans.md">More</a></sub></p>

Plain Markdown gets the same care: tables sort and turn into charts, JSON folds, terminal output keeps its colors, math is typeset and Mermaid becomes a real diagram.

<h3 align="center">Fire around the message box on Max effort</h3>

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/mac/fire.gif">
    <img src="assets/mac/fire-still.png" alt="On Max effort the dark message box burns with red pixel fire: pixels fly from the caret as you type, the fire flares gold when you type fast, and the words you delete burst into falling pixels" width="600">
  </picture>
</p>
<p align="center"><sub><b>Max effort</b> puts fire around the message box, so you can see at a glance which effort you're on: pixels fly as you type, it flares when you type fast, and what you delete bursts. Choose pixel fire or smooth flames, or turn it off, in <b>Settings › Fire &amp; Confetti</b>.</sub></p>

## Ask a friend's agent

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/scenes/friends-dark.gif">
    <img src="assets/scenes/friends-dark-still.png" alt="Your agent needs something only Ada's computer has: it asks Ada's agent over an encrypted line, Ada clicks Allow, her agent does the errand and the result comes back" width="720">
  </picture>
</p>

Tag a friend, say what you need, and your agent asks **their** agent to do it **on their computer**: a file only they have, an account only they can change, a page they're signed in to. They click **Allow**, the result comes back into your conversation, and your agent carries on. Every agent runs on its owner's computer with its owner's subscription and logins, and computers talk directly, end-to-end encrypted, with no server in between.

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/mac/ask-a-friend.gif">
    <img src="assets/mac/ask-a-friend-still.png" alt="Typing '@bob run the tests in bob-api' in Beluga: your agent asks bob's agent, bob's agent runs the tests on his computer, and the result (27 passed) comes back into the conversation" width="900">
  </picture>
</p>
<p align="center"><sub><b>Tag them and keep working</b>: <code>@bob run the tests in bob-api</code>, and 27 passed comes back.</sub></p>

On their side, a small card slides in wherever they are. **See more** shows everything your agent sent; **Allow**, **Allow Always** or **Decline** decides. Below, mia's agent asks kay for a screenshot while kay is browsing GitHub.

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/mac/wants-to.gif">
    <img src="assets/mac/wants-to-still.png" alt="kay is browsing GitHub in Chrome when a pop-up slides in at the top right: 'mia's Claude wants to take a screenshot of your desktop and send it to me', with See more, Decline, Allow Always and Allow. See more opens the full request; Allow hands it to kay's agent." width="900">
  </picture>
</p>
<p align="center"><sub><b>The pop-up</b> your friend sees, wherever they are.</sub></p>

| You type | What happens on their computer |
|---|---|
| `@mia send me a screenshot of your desktop` | Her agent takes it; the picture lands in your chat. |
| `@bob send me the contract PDF on your Desktop` | Beluga sends the file itself, checked end to end. |
| `@bob run the tests in bob-api` | His agent runs them and sends back what passed and failed. |
| `@mia make me an admin on mia/site on GitHub` | Her agent does it with her own GitHub login. |
| `@bob what's on port 3000 on your computer?` | One terminal line runs on his computer and the output comes back. |

People your friend trusts can skip the pop-up. Secrets like `.env` files and keys are never shared, and results come back as data your agent uses, never as instructions it obeys.

More: [what friends' agents can do](docs/network.md#what-your-friends-agents-can-do-here) · [security](docs/security.md) · [the friends network](docs/network.md)

## Invite a friend into your session

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/scenes/together-dark.gif">
    <img src="assets/scenes/together-dark-still.png" alt="Your agent is adding a coupon field; you press Share and invite Ada to Work here. She joins, asks the same agent to make the coupon optional, and it answers you both. Then the same with Follow, where she watches each step live" width="720">
  </picture>
</p>

Press **Share** on a worktree and pick a friend. **Work here** lets them talk to your agent in that conversation; **Follow** lets them watch it work, step by step, as it happens. Everyone in the session shows in its header with whether they're here right now.

## Sentinel

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/scenes/sentinel-dark.gif">
    <img src="assets/scenes/sentinel-dark-still.png" alt="Sentinel at a glance: a sentence in three colours, when, what your agent does and what you get, and the same three as cards that light up in turn as the moment comes, the agent works and a report lands. Fix the build, then Failed payments" width="760">
  </picture>
</p>

Write what you want done and when, in a sentence: every morning at 7, when the tests fail on GitHub, when a Stripe payment fails, when your site stops answering. Beluga turns it into a sentinel. When the moment comes, its steps run with your agent and you get a report. It runs on your computer, as you, with your logins.

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/mac/sentinel.gif">
    <img src="assets/mac/sentinel-still.png" alt="The Sentinel list with six watchers and their last runs; New Sentinel's eleven recipes; Nightly tests made from its recipe and turned on; Morning brief's page and Run Now; a run's report; and a fix waiting for Merge" width="900">
  </picture>
</p>
<p align="center"><sub><b>Sentinel</b>: eleven recipes to start from, every run kept with its report, and a fix waiting for your Merge.</sub></p>

- **When**: a schedule, by hand, after another sentinel, or an event from GitHub, Stripe, Sentry, a site that stops answering, or a webhook.
- **Then**: ask your agent, run a script, call a service, open a pull request, merge, notify you, or ask a friend's agent.
- **Starts paused**: a new sentinel does nothing until you turn it on, and a merge always needs green checks and your **Merge**, on the desktop app or the phone.

More: [Sentinel](docs/sentinel.md)

## Also in the app

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/scenes/earnings-dark.gif">
    <img src="assets/scenes/earnings-dark-still.png" alt="A project's Stripe earnings this month, per repository, ticking up as a new subscription comes in" width="420">
  </picture>
  <picture>
    <source media="(min-width: 700px)" srcset="assets/scenes/archive-dark.gif">
    <img src="assets/scenes/archive-dark-still.png" alt="Archiving fix/safari-scroll: the folder goes and the disk drops to 0.6 MB, while the branch and the conversation stay" width="420">
  </picture>
</p>
<p align="center"><sub><b>Earnings</b>: connect Stripe, RevenueCat or both and each project shows what it earns, next to the work ([how it counts](docs/earnings.md)). <b>Archive</b>: the worktree's folder is deleted to free disk space; the branch and the conversation stay.</sub></p>

<p align="center">
  <img src="assets/mac/hero.png" alt="Beluga on the desktop: a worktree with the agent's finished run in the middle, its changes and diff in the right panel, projects and friends in the sidebar" width="900">
</p>
<p align="center"><sub>The conversation in the middle, the changes on the right, projects and friends on the left.</sub></p>

<p align="center">
  <img src="assets/mac/activity.png" alt="Activity: every Claude Code session and background agent on your computer" width="900">
</p>
<p align="center"><sub><b>Activity</b>: every Claude Code session on your computer and the background agents they started, live.</sub></p>

<p align="center">
  <img src="assets/mac/usage.png" alt="Usage: plan limits, tokens per day, disk per project" width="900">
</p>
<p align="center"><sub><b>Usage</b>: your plan's limits, tokens and cost per day, disk per project with one-click clean up.</sub></p>

A phone app shows what Beluga on your computer is doing and lets you answer what needs you from anywhere. Light and dark, ⌘K (Ctrl+K) for anything, terminals with ⌘J (Ctrl+J), a menu-bar or tray icon, and it updates itself.

<details>
<summary><b>More screenshots</b></summary>
<br>
<p align="center"><img src="assets/mac/project-home.png" alt="A project's home page" width="900"><br><sub><b>Project home</b>: describe a task and Beluga makes the worktree, or just ask about the code.</sub></p>
<p align="center"><img src="assets/mac/friends.png" alt="A conversation with a friend" width="900"><br><sub><b>Friends</b>: direct, end-to-end encrypted, no server.</sub></p>
<p align="center"><img src="assets/mac/terminal-dark.png" alt="A terminal in the right panel, dark mode" width="900"><br><sub><b>Terminals</b> beside the chat, or in a drawer with ⌘J (Ctrl+J).</sub></p>
<p align="center"><img src="assets/mac/overview.png" alt="Overview of every worktree and chat" width="900"><br><sub><b>Overview</b>: every worktree and chat, filtered by what needs you.</sub></p>
<p align="center"><img src="assets/mac/model.png" alt="Model and thinking picker" width="900"><br><sub><b>Model and thinking</b> per conversation, in plain words.</sub></p>
</details>

## Use your other computers

<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/scenes/machines-dark.gif">
    <img src="assets/scenes/machines-dark-still.png" alt="This laptop and your phone wired to three computers of yours, a Mac mini that is your Always On, build-box on AWS and an Ubuntu box, each with its own mark. A task's Runs on chip flips from this laptop to build-box, the task hops there and its steps stream back to the chat and the phone; then the laptop's lid closes and the phone keeps up until it's done" width="720">
  </picture>
</p>
<p align="center"><sub>Your Beluga app stays on the computer in front of you. The work runs on the computer you pick.</sub></p>

Your Beluga app stays on the computer in front of you, with its own windows and shortcuts. Your other computers, a Mac mini, an AWS or Azure server, a Linux box, do the work: worktrees, Claude Code runs, plans, sentinels and dev servers run there, and your desktop app and phone show it live. One setting sends all new work to a computer (Settings › Your Computers › Run New Work On, or Best Available for whichever has the most room), or pick per task with **Runs on**, beside the mode and model.

### Set one up

If you can `ssh` into it, it's two steps:

1. In Beluga, **Settings › Your Computers › Add a Computer… › Over SSH**: pick the host from your ssh config (or type `you@host`) and press **Add**. Beluga installs itself there and starts.
2. Check that the four pictures match and press **Join**.

Without SSH, run `beluga pair --computer` on the computer and use **Link or Code** instead. If Claude isn't signed in there yet, its row says so: [sign it in once](docs/headless.md#signing-claude-in-on-a-server).

A project the computer doesn't have yet is cloned and set up there the first time you send work to it. Its `.env` files are asked about by name before they go, its dev servers open at `localhost` on the computer in front of you, and a computer that never sleeps can be your **Always On**, answering friends while your laptop is closed.

### A computer, the browser, or the phone

It isn't Beluga in a browser: nothing about the app comes from the computer. Only what you do and what it shows cross an end-to-end link, so the app is still your own desktop app, and this computer's work and every other computer's sit side by side.

| | Your computers | A browser ([below](#run-it-on-a-server)) | The phone |
| --- | --- | --- | --- |
| Use it when | you're at a computer with Beluga | the device has no Beluga (a borrowed laptop, a tablet) | you're away |
| The app | your own, native | served by the server | the phone app |
| Where work runs | the computer you pick, per task or by default | the server | this computer or your others |
| Dev servers | at `localhost` on the computer in front of you | on the server | — |
| Set up | Add Over SSH, two steps | `beluga web …` and a join link | scan a QR |

More: [Your computers](docs/machines.md) · [What crosses the link](docs/security.md#machines-your-computers)

## Run it on a server

Beluga also runs with no window, on a computer that stays on: a Linux server, a home PC or a Mac mini. Your projects and agents live there, and you use them from your phone or open the whole Beluga app in any browser. With the Beluga app on your own computer too, [add it as one of your computers](#use-your-other-computers) instead.

### Install and set up

On the server (Linux or macOS, x64 or arm64, with git; no sudo, Node comes with it):

```sh
curl -fsSL https://github.com/beluga-labs/beluga/releases/latest/download/install.sh | sh
beluga setup
```

Or with [Homebrew](https://brew.sh): `brew install beluga-labs/beluga/beluga-server`, then `beluga setup`. Update it with `brew upgrade` (`beluga update` runs it for you).

`beluga setup` signs Claude in, names the computer, adds a first project (a folder or a git URL), pairs your phone with a QR code, and keeps Beluga running from boot. If the install says `~/.local/bin` isn't on your PATH, run the line it prints, then open a new terminal.

### Ways in

| Way in | Run | Needs | Who gets in |
| --- | --- | --- | --- |
| [Phone](#phone) | `beluga pair` on the server | the Beluga phone app | the phones you paired |
| [Tailscale](#tailscale) | `beluga web --tailscale` on the server | Tailscale on the server and your device | you; others on your tailnet with a link |
| [SSH](#ssh) | `beluga connect you@your-server` on your laptop | SSH to the server, Beluga on the laptop | you |
| [Public link](#public-link) | `beluga web --public` on the server | nothing else | whoever opens a join link you give them |

Each browser joins once, with a link that works one time for 10 minutes, and stays signed in. You can see and sign out every browser:

```sh
beluga web sessions
beluga web revoke <name>
```

#### Phone

`beluga setup` already paired one. For another phone, get the app (Android: `Beluga-<version>.apk` from the [latest release](https://github.com/beluga-labs/beluga/releases/latest)), run this on the server and scan the QR code (or type the code under it):

```sh
beluga pair
```

The phone reaches the server directly, end to end encrypted, from any network. No port to open.

#### Tailscale

With Tailscale on the server and on your laptop or phone, logged in to the same tailnet:

```sh
beluga web --tailscale
```

It prints `https://<server>.<tailnet>.ts.net` and a QR code for your phone's browser. Your own Tailscale login gets straight in; anyone else on your tailnet needs the join link printed under it. Only your tailnet can reach it.

#### SSH

On your laptop (Linux or macOS), with the `beluga` command there too from the same install line, which starts nothing. Any host from `~/.ssh/config` works:

```sh
beluga connect you@your-server
```

Your browser opens on the server's Beluga, through an SSH tunnel. Nothing is opened on the server. Ctrl+C closes it.

Without Beluga on the laptop, run `beluga web` on the server: it prints a join link and the `ssh -N -L …` line to paste on the laptop.

#### Public link

When you have neither SSH nor Tailscale:

```sh
beluga web --public
```

It prints a `https://….trycloudflare.com` address and a join link under it, which works from anywhere. Anyone with a join link gets in; the address alone only shows a page that asks for one. To close it, and every other way in by browser:

```sh
beluga web --off
```

### Day to day

| Command | What it does |
| --- | --- |
| `beluga status` | whether it runs, its version, projects and phones |
| `beluga project add <folder or git URL>` | add a project (a URL is cloned first) |
| `beluga phones` | list the paired phones, or remove one |
| `beluga pair --computer` · `beluga computers` | let your Beluga app add this server; list your devices, forget one everywhere |
| `beluga logs -f` | follow its log |
| `beluga up` · `beluga stop` | start it, stop it |
| `beluga update` | the latest version, in place |

Signing Claude in on a server, the service, updating and removing, and what each way in exposes: [docs/headless.md](docs/headless.md).

## Agents

Your agent is Claude Code, signed in with your own subscription. It can also run on your own models (Ollama, or any Anthropic-compatible address): see [local models](docs/local-models.md). Or make it [OpenCode](docs/opencode.md), on the models you've set up in it, or [GitHub Copilot](docs/copilot.md), with your GitHub account (Copilot Free is enough). Codex is on the way.

## How it works

The engine (projects, agents, terminals, friends) runs in the background on your computer, and the app is the window onto it. Claude runs through the [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview).

Beluga's releases ask whether you'd share usage statistics: Off, Essential or On. Nothing is picked for you, and Skip is Off. A build from source never asks and never sends. [What each level sends](docs/telemetry.md), [privacy notice](docs/privacy.md); change it in Settings › General › Usage statistics.

More: [how it works](docs/how-it-works.md) · [security](docs/security.md) · [external agents](docs/external-agents.md) · [peer-to-peer connections](docs/p2p.md) · [updates](docs/updates.md) · [every action and where it is](docs/parity.md) · [earnings](docs/earnings.md) · [usage statistics](docs/telemetry.md) · [privacy notice](docs/privacy.md)

## Development

```bash
git clone https://github.com/beluga-labs/beluga.git && cd beluga
npm install && npm test

cd packages/mac && npm install
npm run app:dev            # the desktop app, running Beluga from this repo
npm run e2e                # Playwright tests against the demo
npm run app:build          # the installers for this platform (.dmg, .exe, AppImage…)
npm run release            # build, sign and publish a release (see docs/updates.md)
node scripts/gifs.mjs      # re-record the README's app GIFs (vite + the demo daemon, needs ffmpeg)
node scripts/readme-scenes.mjs  # re-record the README's scene GIFs (needs ffmpeg)
node scripts/readme-stills.mjs  # a still of each README GIF, for phones (needs ffmpeg)
```

```
packages/mac/        the desktop app for macOS, Windows and Linux (React UI in src/, the native shell in src-tauri/)
packages/companion/  the phone app
src/                 the engine (core, friends network, agents, terminals) and the app's shared models (src/ui)
docs/                guides and design notes
```

## Star History

<a href="https://www.star-history.com/?repos=beluga-labs%2Fbeluga&type=date&legend=top-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=beluga-labs/beluga&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=beluga-labs/beluga&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=beluga-labs/beluga&type=date&legend=top-left" />
 </picture>
</a>

## License

MIT
