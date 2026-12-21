# External agents

Other agents can control Beluga through one MCP server: a Claude Code or Codex in your own terminal, a local model, or a hosted agent such as GrokBot. An agent is you on another screen, like the phone or a browser: its chats run with your own logins. It has its own grant and its own name on what it does. You can see what it did, and you can stop it or revoke its grant at any time.

The server is off until you turn it on. Read [the risks](security.md#external-agents) before you connect an agent.

Everything here is in **Settings › External agents** on the Mac. The `beluga` command does the same. It is the engine's command line (`node dist/cli.js` in a build of this repository).

## Get the URL

```sh
beluga mcp on
beluga mcp url
```

This gives the local URL, `http://127.0.0.1:7778/mcp`. Only programs on this computer reach it. `BELUGA_EXTERNAL_PORT` in Beluga's environment moves it to another port: then use the URL that `beluga mcp url` prints.

When Beluga is not running, `beluga mcp on` and `off` (with or without a route) save the choice for the next start. The other commands need Beluga running: open the app, or run `beluga up`.

For an agent on another computer, open an HTTPS route. Plain http off this computer is refused.

| Route | Command | Who reaches it | Address |
| --- | --- | --- | --- |
| Your tailnet | `beluga mcp on --tailscale` | Devices on your tailnet (Tailscale Serve on port 8443, never Funnel) | `https://<machine>.<tailnet>.ts.net:8443/mcp` |
| Public | `beluga mcp on --public` | Anyone with the address, and each agent still needs a pairing code | `https://<name>.trycloudflare.com/mcp` |

```sh
beluga mcp url --tailscale
beluga mcp url --public
beluga mcp status
```

**A public address changes when its tunnel restarts**: after you restart Beluga, after your Mac sleeps for a long time, or when Cloudflare drops the name. A token works only at the address it was issued for. Through a new address, the old token gets a 401 that says to sign in again, and you make a new pairing code for that sign-in. Tailscale's address does not change.

`beluga mcp off --public` or `--tailscale` closes one route. `beluga mcp off` closes the port and every route. Routes that you leave on open again when Beluga starts.

## Approve a sign-in

An agent that uses OAuth opens a sign-in page. The page names the agent and says where its access goes: this computer, another computer, or a hosted service by its host. It asks for a pairing code that you make:

```sh
beluga mcp pair --level trusted --project my-project
```

For an agent outside this computer, add `--remote`:

```sh
beluga mcp pair --remote --level trusted --project my-project
```

You can also make a code in **Settings › External agents › Make a Code**. The code works once, for 10 minutes. It sets what the agent may do and what it reaches. With no flags, a code gives what you reach in the app: level `full`, all projects (also later ones), your chats with no project, direct messages and groups. With `--remote` and no level, the level is `trusted`. Each flag restricts it: `--level ask` or `trusted`, `--project <name>` (repeat; only these, and `--project chats` adds your chats with no project), `--no-dms` and `--no-groups`. The sign-in page cannot raise them. An agent that signs in through a route, or with a `--remote` code, is remote.

A remote agent gets `full` only by your explicit choice for that one code:

```sh
beluga mcp pair --remote --level full --allow-remote-full --project my-project
```

**This gives the hosted service your full power on this Mac, with no card. It can reach Beluga's own token, and anyone who runs that service gets it.** The sign-in page shows this warning and asks again. A `full` code made without `--remote` gets 403 through a route and makes no grant. You get a notice when such a grant is made, and the agent list marks it. Delete and merge still ask you once, and secret files and answering approvals stay refused.

The sign-in lasts 30 days. Then the agent signs in again with a new code.

## Claude Code

```sh
claude mcp add --transport http beluga http://127.0.0.1:7778/mcp
```

Then run `/mcp` in Claude Code, choose `beluga`, and enter your code on the page that opens.

## Codex

```sh
codex mcp add beluga --url http://127.0.0.1:7778/mcp
```

Codex prints a sign-in address. Open it and enter your code. If that wait ran out, start it again:

```sh
codex mcp login beluga
```

Codex has its own approvals for MCP tools. A `codex exec` with no one at its screen refuses these calls before they reach Beluga, unless you tell it to approve this server's tools. Beluga's own level still applies, and your card still shows:

```sh
codex -c approval_policy='"never"' -c 'mcp_servers.beluga.default_tools_approval_mode="approve"' exec -s read-only 'Call the beluga_capabilities tool of the beluga MCP server.' < /dev/null
```

## Claude (claude.ai)

Claude connects from Anthropic's servers, so it needs a public address, also when you use Claude Desktop.

1. Run `beluga mcp on --public`, then `beluga mcp url --public`.
2. In claude.ai, open **Customize › Connectors**, select **Add connector**, then **Add custom connector**.
3. Enter a name and the public URL, and select **Continue**.
4. Keep what Claude detected (**Sign in now** and **Use Claude's published identity**), and select **Add**.
5. Run `beluga mcp pair --remote --level ask --project my-project`, select **Connect**, and enter your code on the page that opens.

Claude has its own permission prompt for each tool (**Allow once**, **Always allow**). Beluga's level and your card still apply after it. When the public address changes, remove the connector and add it again with the new URL.

To remove it: open the connector in **Customize › Connectors**, select **More options**, then **Remove**. This does not end the grant, so also run `beluga mcp revoke <id>`.

## ChatGPT

ChatGPT needs a public address. Custom MCP servers depend on your plan and your workspace's settings ([OpenAI's guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)).

1. Run `beluga mcp on --public`, then `beluga mcp pair --remote --level ask --project my-project`.
2. In ChatGPT, open **Plugins**, select the plus button, then **Add custom MCP server**.
3. Enter the public URL, and choose OAuth for authentication.
4. Select **Scan Tools**, and enter your code on the page that opens.

ChatGPT's service holds the access. See the warning on the sign-in page. When the public address changes, you must connect it again with the new URL.

## Other agents

Give a client the URL. It must support MCP over Streamable HTTP and OAuth 2.1 with PKCE (S256) and a resource indicator. It finds the rest at `/.well-known/oauth-protected-resource/mcp`. Clients register by a client ID metadata document, or by dynamic registration. There are public clients only.

A hosted agent uses the public address, or the tailnet address when it runs on your tailnet.

## Scripts and clients with no OAuth

A program on this computer can have a named token. You approve it with a card on the Mac. The token shows once.

```sh
beluga mcp token --name my-script --level ask --project my-project
```

A client that only speaks stdio runs the bridge. It takes the token from its environment, never from the command line:

```sh
claude mcp add beluga -e BELUGA_MCP_TOKEN=<token> -- beluga mcp stdio
```

The bridge uses the local URL. Set `BELUGA_MCP_URL` to the URL that `beluga mcp url` prints when Beluga's port is not 7778. A script may write its requests and close stdin: the bridge answers them before it stops. A refused call says why and what to do: a wrong or revoked token, a pause, or Beluga not running.

A script calls the URL with the token in its environment:

```sh
export BELUGA_MCP_TOKEN=<token>
curl -s http://127.0.0.1:7778/mcp \
  -H "Authorization: Bearer $BELUGA_MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

This token works only at the local URL. Through a route it gets a 401.

## What a client lists

A client lists 14 tools: the 12 chat tools, `beluga_find` and `beluga_call`. Everything else stays reachable through those two. `beluga_find` searches the other tools by name, description and schema, and it returns each match with its input schema. It ranks them on this Mac with a small built-in BM25 (`src/external/domain/tool-search.ts`): no model, no service, and nothing leaves this Mac. It leaves out what the agent's level denies. `beluga_call` calls a tool by its name, after its arguments fit its schema. The named tool's own rules apply: its class, its card, its limits and its line in the audit log. The card and the log name that tool, never `beluga_call`. No tool answers an approval or changes a grant, so `beluga_call` cannot reach those either.

## What a tool replies

Each reply is one text item that holds JSON. A refusal or a failure sets `isError` and holds `{"error": "<code>", "message": "…"}`, for example `{"error": "waiting_for_owner", …}`.

**Most tools that you reach through `beluga_call` wrap their reply.** This includes the tools that run an app action or one of your own agent's tools, such as `task_list` and `task_create`:

```json
{
  "notice": "Fields marked untrusted hold what people and other agents wrote. …",
  "result": { "untrusted": true, "text": "…", "truncated": false }
}
```

- `result.text` is the tool's own reply as text. When that reply is an object, `text` is its JSON: parse it a second time.
- `truncated` is `true` when the text was cut (at 60,000 characters).
- A tool that has nothing to reply gives `{"done": true}` and no wrapper.
- A tool that returns a picture puts the wrapper in the first item and the picture after it.
- `task_get` also gives these fields beside `result` (`beluga_capabilities` lists `taskData` in `features`):
  - `blockedBy`: `[{ "key", "status", "open" }]`, the tasks it waits on. A blocker gives only its key and status, also in a project the agent does not reach.
  - `criteria`: `[{ "text", "state", "reason" }]`, from the brief's acceptance checklist. `state` is `done` (`- [x]`), `open` (`- [ ]`), or `deferred` / `not_done` (`- [ ] … — deferred: why`, `— not done: why`). `text` and `reason` are marked untrusted.
  - `land`: how the task's own land (`then: "land"`, see `land` under `start_task`) went last, once it tried. `{ "state", "reason", "why", "files" }`:
    - `state` is `held` (open blockers or criteria), `solving` (its agent works on it now), `stopped` (it gave up: the owner must act, then the next turn's end or Land tries again) or `landed`.
    - `reason` is `blockers` or `criteria` (held); `conflict`, `dirty`, `unsolved` or `moved` (solving or stopped); `wrong_branch`, `turn` or `error` (stopped).
    - `why` is the words the chat shows, for example `it waits on B2-4 (In Progress)`. `why` and each of `files` (at most 50) are marked untrusted. Match on `state` and `reason`, never on `why`.
    - `tries` (solving or stopped): how many times in a row its agent was asked to solve it. The limit is one ask per kind in a row: one for a conflict, one for your own changes in the main folder (`dirty`). A second refusal of the same kind in a row stops, with `tries` as it was. A land that goes in starts the count again.
    - `mainFolder` (landed, a Plastic task with its own branch): what the main folder did after the merge on the server, as `merge_worktree` reports it: `{ "kind": "updated" | "up_to_date" | "skipped" | "failed", "message" }`. `message` is marked untrusted.
    - Each change of `land` moves the task's `updatedAt`, so a watch on the task hears of it.
  - `start`: `{ "state": "preparing" }` while a `start_task` makes the worktree, or `{ "state": "failed", "reason", "why" }` when that start failed. `reason` is a code: `interrupted` (a Beluga restart cut the start short) or `error` (anything else). `why` is the text, marked untrusted. Not there otherwise.
  - `chat`: the task's worktree chat id, whenever that worktree is there and not archived (also after a restart). It is the id `beluga_chat_wait` takes as `chat`.

**The `beluga_*` tools do not use this wrapper.** Their reply is the object itself, with its own fields at the top. A field that holds what people or agents wrote is marked in place as `{"untrusted": true, "text", "truncated"}`, and a `notice` goes with it.

**`start_task`** starts a task from a board by its `key`, like `BOB-12`. `task_list` with `project` lists a project's tasks. To make a new one, call `task_create` with `project`, `title` and `goal`: its reply names the key. Reach both through `beluga_call`. A first task looks like this:

```json
{ "tool": "task_create", "arguments": { "project": "my-project", "title": "Say hello", "goal": "Reply with the word hello." } }
{ "tool": "start_task", "arguments": { "key": "BOB-12" } }
```

`start_task` replies without the wrapper too, when the task's worktree is made and its first message has gone in:

```json
{ "chatId": "<chat id>", "runId": "<run id>", "delivery": "started" }
```

With `checkinPaths` it also has `checkedIn`, and with `localChanges` it has `carried` (both below).

- `chatId` is the task's new worktree chat. Give it as `chat` to `beluga_chat_wait`, `beluga_chat_read` and `beluga_chat_send`.
- `runId` is the first run. `beluga_chat_wait` with it tells you how that run ends.
- `delivery` is how the message went in: `started`, `queued`, `steered` or `restarted`. It says nothing about how the run ends.

**Answer at once (`wait: false`).** When `beluga_capabilities` lists `startAsync` in `features`, `start_task` accepts `wait: false`. It then replies as soon as the start is accepted, before the worktree is made, with no `chatId` or `runId`. The card and the model check still come before the reply.

```json
{ "key": "BOB-12", "state": "preparing", "note": "..." }
```

- While Beluga makes the worktree (with either `wait`), `task_get` gives `start: { "state": "preparing" }`, and `list_work` lists the task under its project's `starting`. A second `start_task` for it is refused.
- Once its agent starts, `task_get` gives `chat`: the chat id. Give it as `chat` to `beluga_chat_wait`, `beluga_chat_read` and `beluga_chat_send`.
- When the start fails, `task_get` gives `start: { "state": "failed", "reason", "why" }`, and `list_work` lists it with `state: "failed"` and `why`. Beluga archives a worktree it made for it, so nothing half-made stays. A start that a Beluga restart cut short shows failed too. Call `start_task` again to try once more.

## When the work is done

A task is done when its agent has stopped working, not when a chat looks quiet. Use these rules before you merge.

**One status word.** `beluga_chat_list` and `list_work` give each chat a `status`:

| `status` | Meaning |
| --- | --- |
| `running` | An agent works for the chat: a turn is queued or running, it waits on a card or a question, or a thread it started still works after its own turn ended. |
| `idle` | No agent works there now. This does not say that the work was finished, or how a run ended. |
| `archived` | The chat is archived. |

**How a run ended.** Only `beluga_chat_wait` says it. Read `terminal`, not only `status`:

| Result | Meaning |
| --- | --- |
| `terminal: true`, no `chatBusy` | The run ended and nothing works for the chat. `status` says how: `completed`, `failed`, `cancelled` or `interrupted`. Only `completed` means the agent finished with an answer. |
| `terminal: true`, `chatBusy: true` | You gave a `runId`. That run ended, but the chat still has work going. Wait again with no `runId`. |
| `terminal: false`, `timedOut: true` | The work goes on. `status` is `queued` or `running`. `timeoutMs: 0` gives this at once for a chat that works. |
| `terminal: false`, `pendingApproval` or `hasPendingQuestion` | The run waits for a person, or for an answer. It has not ended. |
| `status: idle` | The chat has no run at all. |

With no `runId`, `beluga_chat_wait` answers for the chat, so it stays `running` while a thread under the chat works.

**Wait for any change.** `beluga_watch` replaces polling `beluga_chat_list`, `beluga_needs_list` and `task_list` on a timer. It returns on the first task or chat change in the projects your grant reaches, or after `timeoutMs` (default 30000, at most 120000). Pass back the `cursor` from each answer, so a change between two calls is in the next answer. An event has only keys, ids and states:

- A task: `key`, `project`, `status`, `updatedAt`. `status: gone` says it left (deleted, made private, or moved out of your reach).
- A chat: `chat`, `project`, `state` and `lastAt`. `state` is `working`, `waiting` (a card or a question waits on a person), `idle`, `archived` or `gone`. It comes from the whole chat, so `idle` means nothing works there, also when a message that joined a running turn says its own run finished.

`reset: true` says Beluga did not know your cursor (it keeps the last 500). Read the lists again, then go on with the new cursor. `beluga_capabilities` lists the feature `watch`.

**A merge is refused while the agent works.** `merge_worktree` returns `{ "merged": false, "reason": "busy" }`, and `plastic_land` returns `{ "landed": false, "reason": "busy" }`. Beluga checks this when the merge runs, also after a card waited, so there is no gap between your check and the merge. `busy` is not an error: nothing is merged, no card is shown, and it does not count toward a suspension. Treat it as "still running", wait, and call again.

**Open blockers never stop a merge you ask for.** When the worktree's task still waits on open tasks, the result of `merge_worktree` also has `openBlockers` (their keys) and `blockersNote`. The merge itself is as it would be without them.

**A forced merge.** `merge_worktree` with `force: true` merges without a second call. It merges while the agent works, and it commits the worktree's uncommitted changes first. Uncommitted changes in your main folder do not stop it: git keeps them. When the merge would overwrite one of them, the worktree's agent does the merge instead: it sets your changes aside, merges, and puts them back, still uncommitted (`reason: dirty` with `resolving: true`). A conflict goes to the worktree's agent, as with `handleConflicts`. A main folder on another branch still stops it, and so do a Plastic task's pending files. The card says the merge is forced. Without `force`, nothing of this changes.

## See and stop

```sh
beluga mcp agents
```

**Settings › External agents** lists each agent with its level and when it was last seen, and **Activity** shows what it did and who decided, and also when you stopped, paused or revoked it. A chat that an agent drives shows a strip with its name and **Stop**, and each of its messages says who sent it. The phone can also list, stop and revoke agents.

- **Stop** ends what the agent has going. Its grant stays.
- **Pause all agents** refuses every agent, stops what they had going (as **Stop all**), and keeps their grants. Each call then gets 403 (`paused`), so a client does not sign in again.

The command line does the same:

```sh
beluga mcp stop <id>      # or --all
beluga mcp pause          # beluga mcp unpause lets them in again
beluga mcp activity --agent <id> --kind refused --limit 50
```

`activity` shows the newest 20 records unless you give `--limit` (1 to 500). `--kind` is `allowed`, `asked` or `refused`. `beluga mcp --help` lists every command and flag.

## Limits

| | Remote agent | Local agent |
| --- | --- | --- |
| Requests per minute | 120 | 1200 |
| Requests in flight | 8 | 32 |
| Runs at once | 3 | 16 |
| Request body | 256 KB | 4 MB |
| Text of one tool result | 64 KB | 1 MB |

Past a limit, a request gets 429 (`rate_limited`) and the audit log shows it, or a body gets 413. A flood with no token shows in the log too, as the agent `visitor`, with one record per kind per window so that a flood cannot grow the log. A longer result is cut and says so. 
**Wrong pairing codes can stop new remote sign-ins.** Through a route, 5 wrong codes from one visitor stop that visitor, and 20 in all, from anyone, stop every new remote sign-in, the right code included, for up to 10 minutes. This guard fails closed, so a stranger who knows the public address can cause it. You get one notice. Wait, or close the route with `beluga mcp off --public` (a new public address starts with a new name, and the lockout still counts until the 10 minutes end). Agents that are connected keep working and can refresh, and a sign-in on this computer is not affected.

Invalid tokens do not count toward this. At `/token`, 10 failures in 10 minutes stop that visitor, and 300 failures in a minute through a route stop every invalid token, with 429 (`slow_down`). The audit log shows it. A valid code or refresh token always goes through.

**A remote agent that is refused 10 times in 10 minutes is suspended.** Its work stops, you get a notice, and each call gets 403 (`grant_suspended`) until you choose **Resume** or **Revoke**:

```sh
beluga mcp resume <id>
```

## An agent is you, from another UI

A chat that an agent starts is your own run on this Mac. It uses your installed Claude Code or Codex and your login.

| Level | What its chats do |
| --- | --- |
| Full | The same as a chat you start: your tools, your variables, your MCP servers, your `.env` rule, your "My agent asks before commands" setting, and the Codex row of your own runs. |
| Trusted | Your tools, inside the chat's folders. A shell step, a step outside its folders and each Beluga tool show a card. It gets no secret, no variables and no MCP servers of yours. |
| Ask | The same as Trusted, and each step shows a card. It needs Claude, because Codex does not ask before each step. |

On Codex, a level below Full holds in the sandbox: your home is denied, your Codex tools are off, and it gets only the core environment. Codex does not stop at Beluga's gate before each step, so a level you change counts at the next run.

Below Full, a run needs Claude or Codex. OpenCode, Copilot, Antigravity and other ACP agents read files without asking Beluga and have no sandbox of Beluga's, so they could reach your home and `.env` files. A launch or a message on one of them is refused (`level_denied`), and `beluga_capabilities` lists them as unavailable with the reason. At Full they run as your own chats do.

`beluga_chat_launch`, `start_worktree` and `start_task` take an optional `model` and `effort` (low, medium, high, xhigh, max, or auto) for the agent they start. The model must be one that the chat's agent lists in `beluga_capabilities` (Claude also takes a full id, like `claude-opus-5-5`). Any other model is refused (`invalid_request`, with the models it has), and nothing is made. Left out, the chat gets your defaults, as a chat you start does. The pick stays on the chat, as the chat's model and effort menus would set it.

`archive_worktree` keeps the conversation, the uncommitted work and a branch with work on it. A branch with nothing on it (no commit or changeset of its own, nothing uncommitted, no pull request or review) is removed, in git and on the Plastic server, and `restore_worktree` makes it again where it started, with `-2` at the end when the name was taken (B2-58). In a Plastic project, when the changeset it started at is gone, `restore_worktree` fails with one sentence that says so, and a second call starts the branch from the newest changeset.

`start_task` in a Plastic project also takes `checkinPaths` (B2-52): up to 50 paths in the main folder, relative to it, like the card files a board writes there. Beluga checks in only those (a folder: what is pending under it; a moved file: by its old or new path) on the main folder's branch before it makes the task, so the task's branch starts from them, and the `cm update` after the merge does not stop on them. Other pending changes in the main folder stay as they are. A main folder behind its branch is updated first, your changes kept. The result says what went in (`checkedIn`: the paths and the changeset). Checking in reaches teammates, as pushing main does, so a `start_task` with `checkinPaths` asks you with a card at every level, Full too, and the card lists the paths. Its Always holds for that project until Beluga quits. A `start_task` without paths asks as before. It is refused before anything is checked in, and no task is made, in a git project, when a path is outside the main folder, is `cloaked.conf` or holds secrets (as in `plastic_checkin`; a folder with a secret file pending under it too), or when the main folder is not on the branch tasks start from. When the task then can't start, the check-in stays. A file the board writes again after the check-in is pending again, and the update after the merge still stops on it.

`start_task` also takes `localChanges` (B2-57): with `true`, the task's folder starts with a workspace's local changes. In a git project that is everything not committed there: changed, new, deleted and moved files, staged or not. In a Plastic project it is what is pending there. `from` names the workspace by its id from `list_work`; left out, it is the project's main folder. In a Plastic project another task's pending changes come along only while their files are the same where the new task starts; else the answer names the files and says to fork that task. Left out, a task starts as before.

- The changes arrive as local changes: no commit, no check-in, and the workspace they come from is not touched. Secrets, `.beluga/` and ignored files stay behind.
- The result lists them: `carried: { from, count, paths, skipped }` (`paths`: the first 200; `skipped`: secrets left behind).
- The task's agent is told the list. It commits or checks in only the files its task needs. Beluga's own commits and check-ins (end of turn, hand-off, Straight to main) leave the others out, so they never reach its branch, a pull request, the merge or the Plastic server. A carried file the task changes goes in whole, and the Changes tab marks it.
- At the merge (git), a carried file the task changed replaces your uncommitted copy in the main folder while that copy is still as it came: the task's version has your change in it. If you changed that copy again since, `merge_worktree` answers `dirty` with that file, and nothing is merged.
- It is refused before the task is made, with the reason: no such workspace, an archived one, more than 500 files or 200 MB, a rebase or merge in progress there, changes that do not apply where the task starts (git), or a Plastic main folder that is behind its branch or on another one.
- A git task takes only the local changes of another task, never its commits.

`start_task` also takes `then`, the same three choices as the new task form's **Then**. Left out, the task starts as the project is set.

| `then` | Where the task's work goes |
| --- | --- |
| `branch` | A branch of its own. You merge it, or open a pull request, when you like. |
| `land` | Straight to main: each time its agent finishes, its work lands on the branch it began from (git: committed in your main folder, nothing pushed, and the worktree has no branch of its own: its folder is a detached HEAD on that branch's commit, so `branch` is absent; Plastic: its own branch, checked in and merged on the server). This merges with no `merge_worktree` call, so it asks you with a card at every level, Full too, with an Always for the project. The card comes once, in `start_task`, before it answers (also with `wait: false`), never when a turn lands. While the task has an open blocker, or an acceptance criterion that is `open` or `not_done`, the turn's work is committed in the worktree and does not land (`landHold` in `features`). The task and its chat say why. When the last open blocker is Done, Canceled, deleted or unlinked, Beluga wakes the agent, and the end of that turn lands it. A conflict goes to the task's agent once in a row (git: it rebases; Plastic: Beluga brings the branch in and it solves the markers); a second conflict in a row stops. In git, your uncommitted changes in the same files (`dirty`) go to the task's agent once in a row, as `merge_worktree` with `force` does: it sets them aside, merges, and puts them back, still uncommitted. A second `dirty` in a row stops. `task_get` gives how each land went as `land`. Do not call `merge_worktree` for these tasks. |
| `pending` | Plastic projects only: its work goes in your main folder as pending changes, and nothing is checked in until you check in. Its folder starts with what is pending in your main folder, and those files stay yours. Refused in a git project, and together with `localChanges` (it has them already). |

The agent stays a separate name. Its grant goes with each run, so you see the label "Sent by", the strip with Stop, the activity list and the first-use notice. A friend sees the label on each request, also on `ask_agent` and `run_on_peer`, as "kay (via GrokBot)", and the friend's own rules apply. **Stop** and **Revoke** end its runs and its queued messages, and your own runs and other agents' runs go on. Each step reads the level again, so a lower level counts at the next step. No friend limit applies: no turn limit, no time limit and no limit on cards.

The phone follows its own setting, as your own runs do: Off refuses, Ask shows a card, Use and Full run. Below level Full each action also shows a card.

What the app keeps for you also has a tool, with a card each time at every level and no Always: setting trust, invites, settings, turning a sentinel on, approving a plan, and the like. The card says in plain words what changes, for example "GrokBot wants to set kay to full trust". A no leaves everything as it was.

These stay refused at every level: answering an approval, reading or changing a grant, and secret values. On a factory, an agent reads the factory and acts on your own work there: your items' access, claims, knocks, the queue, running there, unattended work and Take Over. Everything about the factory itself stays with its people in the app: who is in it, roles, sign-ins, keys, runners, limits, upkeep, Set Up, Slack and the mailbox. An agent at Full has what you have on this Mac. Give Full only to an agent that you trust as you trust yourself.

## Plans

An agent drives a plan the way the Mac app's buttons do (B2-68). `tests/external-planning.test.ts` checks that each planning method in the API has a tool, or a reason why not.

1. `start_plan` starts a plan with the New Plan sheet's picks: `autonomy`, `testsAt`, `agent`, `planner` and `checker`. Without `plan: true`, you write the draft with `plan_write`. With `plan: true`, the goal goes to the plan's conversation as your message, and the planner cuts the plan. Follow that run with `beluga_chat_wait` on the `chatId` it returns.
2. `plan_here` plans in a chat you are in (Advanced Planning). `chat_set_plan_mode` turns on Plan First. `chat_set_build_with` picks who builds what a chat plans.
3. `plan_set_style` sets your planning style.
4. `plans_verify` and `plans_approve` approve the draft. Each asks you with a card every time.
5. The plan's conversation is its orchestrator: `beluga_chat_send` and `beluga_chat_read` reach it. `plan_start_task`, `plan_pass`, `plan_send_back`, `plan_recheck`, the `plan_set_*` tools and the pull request tools work as the plan page's buttons do.

Full Autopilot (`plans.setFullAuto`, `session.setAutopilot`) stays refused: it answers approvals for you. Moving a plan to another computer and showing a conflict in Finder stay with you too.

## Plastic projects

A Plastic project is a folder with `.plastic` and no `.git`, whose tasks use Plastic ([plastic.md](plastic.md)). `list_work` marks it with `scm: "plastic"`. An agent does a task's whole flow there with the tools below. None of them runs git or needs a `.git` folder, and each answers in Plastic's words: branch, changeset, check in, pending.

| Tool | What it does in a Plastic project |
| --- | --- |
| `list_work` | Lists the project with `scm: "plastic"`, and its tasks with their Plastic branch. |
| `start_task` | Starts a board task: a Plastic workspace on a child branch of the branch tasks start from, with an agent that checks in each turn. `checkinPaths` checks in main-folder files first (see above). `then: "pending"`: see Pending changes mode below. |
| `start_worktree` | The same for a message of yours. `baseRef` is a Plastic branch. |
| `plastic_task_at` | Makes a task at a changeset, under that changeset's branch. No agent runs. |
| `plastic_status` | Asks Plastic now. A project: the branch and changeset of its main folder, whether newer changesets wait (`behind`), the branch tasks start from, and the pending files. A task: its branch, the branch it merges into, `changesetsAhead`, `changesetsBehind`, `merged`, and the pending files. |
| `plastic_changes` | A task's changesets and its files, checked in and pending. With `file`: that file's diff. |
| `plastic_changesets` | A page of changesets of a project or a task: number, owner, date, comment. |
| `plastic_changeset` | One changeset with its files and diffs. |
| `plastic_merge_preview` | Before a merge: the branch it goes into, its changesets and files, the pending count, and the files that would conflict. |
| `plastic_checkin` | Checks in only the pending paths you name. A task: on its own branch. A project: in its main folder. |
| `merge_worktree` | Merges the task's branch into the branch it began from, on the Plastic server. `mainFolder` says if the main folder then updated: it follows when it was on that branch's newest changeset before the merge, and stays on an older one. When its own changed files meet the merge it stays too, and with `force: true` an agent updates it around them in a chat of its own (`resolving: true`, with that chat in `note`). It is refused while the task has pending files, and it answers `busy` while the task's agent works. With `handleConflicts: true`, a conflict goes to the task's agent: Beluga brings the other branch into the task's folder, the agent resolves the conflicts and checks in, and Beluga merges when that turn ends. The agent asks the other task's agent what a change meant where it can. The result says `resolving: true`, and `beluga_chat_wait` says how it ends. In a git project the worktree's agent does the merge in the main folder itself. |
| `plastic_land` | Checks in everything pending in the task, then merges its branch on the server. A conflict goes to the task's agent by itself. `merge_worktree` with `handleConflicts` or `force` does the same for a task with pending files. |
| `plastic_update_main` | Updates the main folder to the newest changeset of its branch. Your pending changes stay. |
| `start_task` with `then: "land"` (own branch) | Each turn's end checks in and merges on the server with the same merge as `merge_worktree`, so the main folder follows by the same rule: only from that branch's newest changeset, and not when its own changed files meet the merge. `land.mainFolder` in `task_get` says how it went (`updated`, `up_to_date`, `skipped` or `failed`). But with your own changes in the way (`skipped` or `failed`), no agent updates it around them, as `merge_worktree` with `force` does: use `plastic_update_main` when you need that. A conflict goes to the task's agent once in a row. |
| `archive_worktree` | Deletes the task's workspace and keeps its branch on the server. |
| `restore_worktree` | Makes the workspace again on the same branch. |

**Reviews and files that are not text.** `plastic_review` requests or updates a Plastic code review: the task is checked in to its own child branch, with a review on it. `plastic_agent_review` asks an agent whether the task's branch should ship: `ship` or `hold`, with one line. `plastic_binary_sides` lists the task's files that are not text and changed on both sides, with each side's size and time.

**Setting up a Plastic project.** Each step that the Add Projects sheet and Project Settings take has its tool. `plastic_workspace_info` says whether a folder is a Plastic workspace with no git. `plastic_branches_at` lists its branch now and the server's branches. `project_add` adds it. `project_set_worked_on` picks the branch that tasks start from and merge into. `project_set_tasks_use` switches tasks between Plastic and git worktrees. `project_set_pending_changes` sets the default for new tasks, with a card at every level. `project_dev_drive_plan` says what Beluga would do to put the project on a Dev Drive. `project_make_dev_drive`, `project_move_to_dev_drive` and `project_dev_drive_chat` do it, each with a card.

The other tools work as in any project: the chat tools, the board tools, the file tools, `chat_fork`, `project_branches` (the server's branches) and `worktree_info`.

**Cards.** A check-in and a merge reach the Plastic server, so teammates see them. `plastic_checkin`, `plastic_land` and `merge_worktree` ask you with a card at every level, Full too. The card of `plastic_checkin` lists the paths, and only those paths go in. An Always on these cards holds for that project until Beluga quits. The cards of `merge_worktree` and `archive_worktree` have this Always at every level for an agent on this computer, in git projects too. The Always of `merge_worktree` also covers a merge with `force` where an agent works now. Like every Always, it holds until Beluga quits. **Stop** or **Revoke** on the agent in Settings › External agents takes it back. The card of an archive where an agent works now says that it stops that agent, and has the Always too. The read tools and `plastic_update_main` follow the level, as the git tools do.

**The tools named for git are refused in a Plastic project.** The refusal is `invalid_request`, and its message names the tool to use:

| Refused | Use |
| --- | --- |
| `worktree_commit` | `plastic_checkin` |
| `git_fetch`, `git_fetch_if_stale` | `plastic_status` |
| `git_update_main`, `git_stash_and_update`, `git_move_and_update`, `git_switch_to_default`, `git_ask_agent` | `plastic_update_main` (check in a file that is in the way with `plastic_checkin`) |
| `git_push_main` | Nothing to push: a check-in is on the server. `plastic_checkin` for what is pending |
| `git_log`, `git_commit_show` | `plastic_changesets`, `plastic_changeset` |
| `git_merge_preview` | `plastic_merge_preview` |
| `git_filters` | `project_branches` |
| `git_worktree_at` | `plastic_task_at` |
| `pr_merge_to_base`, `pr_quick` | `plastic_land` |
| The other `pr_*`, `git_*`, `ci_*` and `issue_*` tools | `merge_worktree` and `plastic_status`: the project is not on GitHub |

A `plastic_*` tool on a git project is refused the same way, with the git tool's name. No tool was removed or renamed: in a git project each one works as before. A Plastic project that uses Git worktrees (Project Settings › Tasks use) is a git project here, and takes the git tools.

**Why two sets.** A tool with a neutral name (`start_task`, `merge_worktree`, `list_work`) answers for both kinds of project. A tool whose name or result is git's (`git_log` answers in commits and hashes) has a `plastic_*` twin. One tool that changes its words by project would still be named for git.

### Pending changes mode

A task in pending changes mode ([plastic.md](plastic.md#pending-changes-mode)) has no branch. When a turn of its agent ends, Beluga puts its work in the main folder as pending changes. Nothing is checked in until someone asks. An agent works such a task with these tools (B2-59):

| Tool | What it does for a task in pending changes mode |
| --- | --- |
| `start_task`, `start_worktree` | `start_task` takes `then: "pending"` (see `then` above), and `start_worktree` takes `pendingChanges`: `true` starts the task in this mode, and `false` gives it a branch of its own. Left out, the project's setting decides (Project Settings › Pending changes). The result has `pendingChanges` (`onBranch`, `checkedIn: false` and a note) when the task is in the mode (with `wait: false`, `start_task` answers before its worktree exists: `plastic_status` on its chat says `pendingChanges: true`), also when the project's setting put it there. The input is refused on a git project. |
| `plastic_status` | `pendingChanges: true`, the branch the task is on (`onBranch`), its work that is pending in the main folder (`inMainFolder`, `inMainFolderCount`), how many of its files are not there yet (`notInMainFolderYet`: they go there when its turn ends), `checkedIn`, and the pending files of its own folder. Your own pending changes in the main folder are not listed: `plastic_status` on the project lists everything pending there. |
| `plastic_changes` | The task's files and a file's diff. `changesets` is empty: the task checks nothing in. |
| `plastic_checkin` | With the task and no `paths`: checks in, from the main folder, all the work Beluga put there for this task, in one changeset. Your other pending changes stay pending. The task's folder then starts again from the newest changeset. |
| `archive_worktree`, `restore_worktree` | As in the app: archive works once all the task's work is in the main folder. |

**The card.** `plastic_checkin` on such a task asks you at every level, Full too. The card lists the paths (the first 200, then how many more). Only what the card listed goes in: the call is refused, and nothing is checked in, when some of the task's work is not in the main folder yet, or when the task's work there changed after the call came in. The agent then calls again and you get a new card.

**`plastic_land` is Put in the Main Folder** for such a task: its work goes in the main folder as pending changes, nothing checked in. When the main folder has its own edits in a file the task changed, Beluga merges them into the task's file and its agent solves what both changed; the result says `resolving` (B2-148).

**Refused, with the tool to use.** The task has no branch, so `merge_worktree` and `plastic_merge_preview` are refused before any card. The message names `plastic_status` and `plastic_checkin`. `plastic_checkin` with `paths` is refused too: all of the task's work goes in together. An agent changes the project's default (`project_set_pending_changes`) only after your card, at every level.

## When a call waits for you

A call that needs your card waits at most 50 seconds. A client gives up sooner than a card ends (claude.ai after about 2 minutes, a card after 5), so Beluga then answers `waiting_for_owner`: nothing ran, and the client can tell its user. Your card stays open. When the client calls again with the same arguments, it gets your answer. One answer runs one call, and an answer that no call comes back for is dropped after 10 minutes. A tool never runs for a client that has left. An agent has at most 3 cards waiting at once: a call past that shows no card and gets `rate_limited`, so it waits for your answers and calls again.

## Remove an agent

```sh
beluga mcp revoke <id>
```

It takes effect at once: its next call gets a 401, its runs stop, and what it has waiting on you is declined.

## Removing this feature

The feature comes out in one change, with the build and the existing tests still passing. This list was proven in a throwaway worktree (BLG-272, again at the head in BLG-290): with all of it removed and staged, typecheck has no errors at the root, in the Mac app and in the phone app (beyond the phone's known errors from `src/net` and `archive-git.ts`, which `upstream/main` has too), `npm run build` passes, and `tests/boundaries`, `tests/parity` and `tests/companion-coverage` pass. `tests/boundaries` keeps `src/external` in its list of core folders.

Delete these files:

- `src/external/`, and `tests/external-*.test.ts`
- `src/ipc/external-api.ts` and `src/ipc/external-handlers.ts`
- `src/cli/mcp.ts` and `src/cli/chat.ts`
- `packages/mac/src/dialogs/ExternalAgentsSettings.tsx` and `packages/mac/src/chat/DrivenStrip.tsx`
- `packages/mac/e2e/external-agents.spec.ts`, `external-card.spec.ts` and `external-via.spec.ts`
- `packages/companion/app/agents.tsx`

Remove these lines:

- `src/ipc/api.ts`: the `EXTERNAL_API` import and its spread. `src/ipc/handlers.ts`: the same for `EXTERNAL_HANDLERS`.
- `src/daemon/core.ts`: the `launchExternal` import, `stopExternal` and its two uses, and the comment above the launch.
- `src/cli/main.ts`: the `mcp` and `chat` cases. `src/cli/args.ts`: the `mcp` and `chat` commands.
- `src/companion/coverage.ts`: the `external.*` rows. `src/companion/calls.ts`: the `external.*` entries and their comment.
- `packages/mac/src/dialogs/Settings.tsx`: the import and the `external` pane. `packages/mac/src/dialogs/settings-index.ts`: the `external` pane entry (line 20) and the `// External agents` block of search rows: `rows('external', …)` with Let other agents connect, Pause all agents and MCP URL; the groups Connect an agent, Connected agents and Activity, each with its `rows('external', …)`. `packages/mac/src/lib/settings-search.ts`: `'external'` in `SettingsPane`. `packages/mac/src/views/ChatView.tsx`: `DrivenStrip` and its line.
- `packages/companion/app/settings.tsx`: the External agents row and `supportsAgents`. `packages/companion/lib/link/calls.ts`: the `external*` calls. `packages/companion/lib/link/demo/transport.ts`: the `external.*` cases.
- `docs/parity.md`: the `external.*` rows.
- `tests/mac-settings-search.test.ts`: the `external` line in `PANE_SOURCES`. `'Nothing yet'` in `NOT_SETTINGS` can stay.

What stays, harmless with no caller:

- `via` on chat, agent and gateway frames, and its labels on the Mac and the phone. With no agent, no frame carries it.
- In `src/core/agent-host.ts`: `runExternal`, `stopExternal`, the external gates, `asOwner`, `asksFirst`, and the card's `signal`. Nothing calls them.
- `src/core/acting-agent.ts`, `session.askForPlan` and the pilot's timer: with no agent's tool call they do nothing.
- `ext:` requesters in `src/core/trust.ts`, `mayCall` in `src/daemon/server.ts`, `Actor.external` on the board, `startedByAgent` on a chat, and `SINCE.externalAgents` in the phone protocol.
- The Codex row `agent`, the hardening in `src/agent/policy.ts`, the 0600 terminal config file, the `.GIT` refusal, and Codex's real path, which all runs use.
