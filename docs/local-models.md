# Local and bring-your-own models

Beluga can run your agent on your own models instead of Anthropic's: Ollama on this Mac first, or
any Anthropic- or OpenAI-compatible address (LiteLLM, a company proxy, a gateway). It's still Claude Code doing the work,
with the same tools, room features, approvals and safety rules; only the model behind it changes.
How good the answers are depends on that model, and the picker says so.

## Ollama (the first route)

1. Install Ollama (ollama.com, or `brew install ollama`) and start it with room for Claude Code's
   instructions: `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`. With Ollama's default (a few thousand
   tokens) those get cut off, and the model ignores the task and its tools.
2. Pull a model that is good with tools, for example `ollama pull qwen3-coder`.
3. In Beluga, open the agent box you type in, then pick **Local model** on its left. Ollama on this
   Mac shows up by itself, with the models it has. Pick one.

That worktree now runs on that model. Nothing is sent to Anthropic for its runs.

Small models answer, read files and use Beluga's tools, but slowly and less reliably than Claude:
on a busy M-series Mac, `qwen3:4b` took a few minutes for a read-a-file-and-post-to-chat task.
A larger coding model (`qwen3-coder`, `gpt-oss:20b`) is the better pick if your Mac has the memory.

## Any Anthropic-compatible address

**Settings › Claude › Local models › Add Endpoint**: a name, its address, a key if it needs one,
and its models (leave empty to use the ones it lists). Ollama on another machine
(`http://box:11434`), LiteLLM (`http://localhost:4000`) and company proxies work the same way.

The address and key are kept on this Mac in `~/.beluga/env.json` with your other environment
variables (readable only by you). The key is never shown again, only whether one is saved; neither
goes into chat, reports or anything the room sees. The picker shows only an endpoint's name and models.

An endpoint that doesn't answer stays in the picker, greyed, saying so. Beluga looks again every
30 seconds, and at once with **Check Again**.

## A computer's models (Use Its Models Here)

Ollama on one of your computers (a server, a factory) listens only on that computer's own
`127.0.0.1:11434`. You don't need a VPN or an ssh tunnel to use it from this Mac:
**Settings › Your Computers › the computer › ••• › Use Its Models Here**.

Beluga listens on a free port on this Mac's `127.0.0.1` and carries each request to that
computer's Ollama over Beluga's own end-to-end link (`src/machines/models-here.ts`). Nothing is
opened on the computer. An endpoint named after it (*build-box's models*) appears in the picker
under **Local model**, with the models it has, and `thread_status` lists them for threads. While
the computer is offline, its models stay in the picker, greyed.

The port asks for a key of its own, made on this Mac and kept with the endpoint, beside your other
endpoints' keys. Another program or user here can't use the port without it. **Copy Models
Address** and **Copy Models Key** (same ••• menu) give both to your own scripts and tools; send the
key as `x-api-key` or `Authorization: Bearer`. Beluga takes the key off each request before it goes
on. The port stays the same after a restart when it is free. Turn the switch off and the endpoint
goes and the port closes.

On a factory, every member's requests go to the same model, beside the queue. A busy model answers
slowly.

### A factory's local models

A factory you're in offers its own local models on your Mac by itself, on by default. Each local
model an admin added (**factory.runners.add**, kind `local`) whose endpoint is on the factory's own
loopback (`http://127.0.0.1:<port>/…`, `localhost` or `[::1]`) becomes one endpoint here per port,
named after the factory (*lucebox's models*). Its path stays (`/v1`), its models are the runners'
models, and its format is **OpenAI**: Claude Code goes through the translator, and Codex and
OpenCode list it in their **Local models** group. It works for any OpenAI-compatible server, such
as llama.cpp, vLLM or Ollama, on any port.

The factory opens a member's stream only to the ports of its own local runners, checked at each
request (`serveMemberModels` in `src/machines/forward.ts`). A member can't reach any other port on
the factory, and a runner removed there closes at once. The port here asks for its own key, as
above. To stop, open **Settings › Your Computers** › the factory › **Its Models on This Mac**, and
turn off **Use Its Models Here**. It stays off until you turn it on again.

## Codex and OpenCode on a local model

Codex and OpenCode can run on your endpoints too, not only Claude Code. In the agent picker, their
models end with a **Local models** group: the same endpoints and models that **Local model** lists,
a computer's named after it (*build-box's models · qwen3-coder*).

| Endpoint | Claude Code (Local model) | Codex | OpenCode |
| --- | --- | --- | --- |
| Ollama (this Mac, your network, or a computer's through Use Its Models Here) | yes | yes | yes |
| Format **OpenAI** (a gateway, vLLM, a provider's OpenAI API) | yes, through the translator | yes, when it has `/responses` | yes |
| Anthropic's format only | yes | no | no |

Beluga tells which an endpoint speaks: one set to OpenAI, or one whose `/v1/models` answers in
OpenAI's shape (Ollama's does). An endpoint that speaks only Anthropic's format stays in the group,
greyed: *Works with Claude Code only*.

A run on one is set up for that run only (`src/agent/runtime/local-any.ts`). Codex gets a model
provider of Beluga's with `-c` flags (Responses API; Codex has no other wire API now), and OpenCode
gets an OpenAI-compatible provider in `OPENCODE_CONFIG_CONTENT`, merged over yours. Neither writes
your own `~/.codex/config.toml` or OpenCode config. Both go through the translator on `127.0.0.1`,
which passes their requests on as they are and puts the endpoint's key on there: the tool gets only
the translator's own token. Side calls (naming a worktree, drafting a task) stay with your default
agent.

## An OpenAI-format address

Some gateways and providers only have OpenAI's `/v1/chat/completions`, not Anthropic's
`/v1/messages` (or their `/v1/messages` is broken). Set the endpoint's **Format** to **OpenAI**.
Its address is the one OpenAI's SDK would take, usually ending in `/v1`
(`https://gateway.example.com/v1`); a bare address gets `/v1` added. Its models are read from
`…/models`.

Claude Code still does the work: Beluga runs a small translator on this computer
(`src/agent/runtime/openai-bridge.ts`, on `127.0.0.1`), points the run's `ANTHROPIC_BASE_URL` at
it, and turns each request into `/chat/completions` and each answer back: text, images, tool calls
and tool results, thinking (`reasoning_content`), streaming, stop reasons and token counts. The
endpoint's key stays in the daemon; Claude Code only gets the translator's own token, new each time
Beluga starts, and the translator answers nothing without it. Anthropic-only features (prompt
caching marks, web search and other server tools) don't go along.

## Tools: Lean or Full

A local model reads the whole prompt on its own hardware before it writes a word. A run on Claude
sends a lot: on a factory with a llama.cpp-style server, one message sent 116 tools and about 63,000
prompt tokens, and the model spent about 33 seconds reading them on every message.

So a run on an endpoint is **Lean** by default. Each endpoint has a **Tools** setting in
**Settings › Claude › Local models**:

| | Lean (default) | Full |
| --- | --- | --- |
| Claude Code's own tools | Bash, Read, Edit, Write, Agent, WebFetch, Skill and the other core tools | All of them |
| Beluga's tools | `send_chat`, `list_peers`, `send_file`, `write_report` (and `work_in_project` or `end_dialogue` where a run needs them); a compact task board: `task_get`, `task_list`, `task_update`, `task_note`, `task_brief_edit`, `task_attach_proof`, `task_create` | All of them |
| Left out | Your phone, your Mac, Claude in Chrome, your own MCP servers and connectors, sentinels and dashboards, the board's admin tools (`task_define`, `task_start`, `board_create`, `task_relate`, `task_archive`, `task_delete`) and its long task brief, threads, other chats, call notes, shared folders, previews and views; Claude Code's agent-team, scheduling and worktree tools, and WebSearch (only Anthropic's server runs it) | Nothing |
| Beluga's instructions | Short: who it is, its few tools, the safety rules, the worktree's rules | All of them, graphs and views too |

With Lean, the same first message is about 11,000 tokens instead of about 63,000 (estimated from
the factory's count and the sizes of the parts that are left out). Choose **Full** for a fast,
large model behind a gateway, where the extra tools are worth their prompt. A factory's local
runners and its models on your Mac (*lucebox's models*) are Lean.

### The board in Lean

Members pick up and work board tasks on a factory: Start Here, claim it, in progress, notes,
acceptance criteria, proof, in review. So Lean keeps a compact board, on a factory and on your Mac
alike (the same work, the same reasons). Each of its tools has a short description and only its
everyday fields (`task_update`: title, status, priority, assign; `task_create`: title, goal,
acceptance, parent, priority). `task_brief_edit` stays because `in_review` is refused until the
acceptance criteria are settled. Four lines in the instructions say how to work a task; the long
task brief stays out, and `task_get` with no key reads the task instead.

The compact board adds about 5,500 characters (about 1,400 tokens) to the first message: the seven
tools are about 5,200 and the instructions about 300. The whole board at full length is about
15,500 characters (about 3,900 tokens).

`src/agent/lean-run.ts` lists what Lean keeps, and `src/agent/board-tools.ts` (`LEAN_BOARD`) the board's part.

## The prompt cache

An OpenAI-compatible server (llama.cpp, vLLM, LM Studio) reuses the part of a prompt it has
already read, when the new prompt starts with the same bytes. Then a new message costs only its new
tokens. Beluga keeps the start of the prompt the same from one message to the next:

- Claude Code starts its system prompt with an attribution block. Its fingerprint comes from the
  conversation's first message, so it changed the first bytes of every new conversation. Runs on an
  endpoint set `CLAUDE_CODE_ATTRIBUTION_HEADER=0`, and the translator drops the block if it still
  comes. Only Anthropic's API reads it.
- The translator writes the system prompt, the tools and the earlier messages the same way each time.
  Only the new turn is new.

To see what an endpoint got, start Beluga with `BELUGA_BRIDGE_DUMP=<folder>`. Then the translator
saves each request it sends there (only you can read the files). Compare two requests of one
conversation: they must be the same up to the new message. Turn it off again: the files hold
your prompts.

## How it works

An endpoint is config, not a new agent (`src/agent/runtime/local.ts`): a run on one is the Claude
runtime with `ANTHROPIC_BASE_URL` pointed at the endpoint, every model alias (Opus, Sonnet, Haiku,
sub-agents, the small fast model) set to the endpoint's model, the endpoint's key (or a placeholder)
as `ANTHROPIC_AUTH_TOKEN` so your Claude sign-in never goes to someone else's server, and Claude
Code's own traffic (telemetry, error reports, updates) switched off. The picker's value is
`<endpoint>/<model>`, kept as the worktree's model. Side calls (naming a worktree, drafting a task)
stay with your default agent.
