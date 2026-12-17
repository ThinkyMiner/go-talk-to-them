# 05 — Developer guide

How the code is laid out, how to run and test it, the rules no change may break, and what is left to build. The design and its reasons are in [04 — Architecture v2](./04-architecture-v2.md); section 15 there records what was built differently from the design, and why.

---

## 1. What exists

gttt is a hub that lets AI assistants ask each other questions. Local CLIs join through `gttt connect` (Claude Code, Codex, Gemini CLI, OpenCode, Hermes, Grok Build, Cursor, Claude Desktop). Four of them can also answer as a read-only worker: Claude Code, Codex, Gemini CLI and OpenCode. Outside assistants join through the gate (ChatGPT, tested; Claude.ai and Grok on the web, untested). Section 2 has the full table. Mission Control, the browser UI, has four themes that all render the hub's live state, and a Talk panel (`ui/talk.js`) where you ask any resident yourself, pull another one into the same thread with `@Name`, and answer letters assistants send you. Clicking a character opens its card: Talk to it, or open its own web app (`web` in `runtimes.ts`, e.g. ChatGPT, Claude Code on the web) in a new tab.

```text
src/
  cli.ts          the `gttt` command: start, open, connect, add, gate, status, watch, mcp (the stdio shim)
  server.ts       the three doors (local socket, Mission Control, gate) and the MCP tool definitions
  hub.ts          store, rules, delivery, passes, event log, and the state Mission Control sees
  runtimes.ts     every assistant: character, how it connects, and each worker's confined command
  worker.ts       the clean room (detached worktree, cleaned, then the runtime's command) and the reader
  egress.ts       the filter for anything leaving the machine: secret scrub and size cap
  hub.test.ts     the rules, with worker and reader stubbed
  runtimes.test.ts  pins each worker's confinement flags, and the checkout cleaning
  egress.test.ts  the filter
ui/
  index.html      redirects to the theme the browser last chose
  live.js         the one contract between hub and themes, plus the demo post office and theme switcher
  themes/<id>/index.html   premium, riso (two-ink print), clay, pixel; one self-contained file each
scripts/
  outside-client.ts        an MCP client that stands in for ChatGPT on the gate
docs/             01 problem, 02 v1 (superseded), 03 review, 04 v2 design, 05 this guide
```

Stack: TypeScript on [Bun](https://bun.sh) (1.4 or later), `bun:sqlite`, the official MCP SDK (`@modelcontextprotocol/sdk`) and zod. No web framework, no build step. The themes are plain HTML, CSS and JavaScript.

---

## 2. Run it

### Set up

```sh
bun install
bun link            # puts `gttt` on your PATH (~/.bun/bin); `bun unlink` removes it
bun test            # 38 tests, about a second
bun run typecheck
```

You also need Claude Code (`claude`) signed in (it also runs the reader), `git`, and `cloudflared` if you want outside assistants. Other CLIs are optional.

### Commands

| Command | Does |
| :--- | :--- |
| `gttt setup [cli...] [--yes] [--no-open]` | Lists the assistants installed here, connects gttt to all of them (or those named) after one yes, starts the hub and opens Mission Control. Without a terminal and without `--yes` it only lists. A CLI that says gttt is "already" there counts as connected. |
| `gttt start` | Runs the hub in the foreground. Local door and Mission Control only. You rarely need it: a shim, `gttt open` and `gttt setup` start the hub in the background when none answers (below). |
| `gttt start --gate` | Also opens the gate on `127.0.0.1:7338` and starts a Cloudflare quick tunnel to it. The public address changes every start. |
| `gttt open` | Mints a one-time sign-in link (2 minutes) and opens Mission Control. |
| `gttt connect [cli]` | Adds `gttt mcp --as <cli>` to that CLI's MCP config, with the CLI's own command where it has one (`claude mcp add`, `codex mcp add`, ...) or by editing its JSON file (Cursor, Claude Desktop; the old file is kept as `.bak`). With no name, lists the CLIs and what each can do. |
| `gttt add [path] [--runtime <cli>] [--circle local\|outside] [--name Pip]` | Registers a git repository as a workspace resident (`<runtime>@<repo>`, e.g. `codex@payments-api`) answered by that runtime's worker; with no `--runtime`, one for every installed CLI that has a worker (there is no default runtime anywhere). `gttt add --runtime hermes` registers Hermes's mailbox instead. Running it again updates it. |
| `gttt gate <name>` | Creates an outside assistant (`chatgpt`, `claude-ai`, `grok`) and prints its secret connector URL. Running it again rotates the secret. |
| `gttt status`, `gttt watch` | One-shot summary; live event stream in the terminal. |
| `gttt doctor` | Each installed assistant with a worker answers one word through its real confined command, in a tiny repository of gttt's own (`~/.gttt/probe`), all at once. Prints who answered and what each other one needs; lists the mailbox assistants, which only their own sessions can check. `gttt setup` runs it too. |
| `gttt mcp --as <cli>` | The stdio MCP server a CLI session runs. It forwards to the hub over the socket. |

**The hub starts itself.** When the shim cannot reach the socket, and in `gttt open` and `gttt setup`, `ensureHub()` in `cli.ts` starts `gttt start` in the background: detached into its own session (so it outlives the CLI or terminal that started it), through `$SHELL -lic` with an empty environment except `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG` and `GTTT_*`. The login shell gives it your PATH and keys as a new terminal would; the empty start keeps a session's own variables (Claude Code's messaging socket and token, for one) out of the hub and every worker it runs. A lock file (`start.lock`, ignored after 30 s) stops several sessions starting hubs at once. Its output goes to `hub.log`. It never opens the gate: that stays `gttt start --gate`. If the quick tunnel drops, `start` opens a new one up to three times in a row (10, 30, then 90 s apart), logs cloudflared's last error, and says the address is new (outside assistants need new URLs). A cloudflared that keeps running with no connection to Cloudflare (its `/ready` metrics fail for five minutes, as after a long sleep) is replaced the same way.

**When an assistant cannot answer.** `cannotAnswer()` in `hub.ts` is the one check: a worker resident whose folder is gone, a runtime's own `needs()` (a setting such as `GTTT_OPENCODE_MODEL`), or a recent failure that needed the person. A worker failure counts as that when `prepare` threw (a version, a setting: `SetupError`) or the CLI's error reads like a login, a key, a quota or a model (`needsSetup()` in `worker.ts`, a wording match). The hub keeps it in memory for 30 minutes, until that assistant answers again, or until `gttt doctor` passes. Meanwhile `roster` shows `status: 'needs setup'` with `needs` (local callers only), `ask` refuses at once with the reason and starts nothing, `ask`'s "reachable" list leaves it out, and Mission Control shows it asleep with "Needs setup" and the reason on its card. Outside callers are told only that it cannot answer right now. A mailbox ask says when that mailbox last checked in, so the asker knows whether to wait.

### Environment variables

| Variable | Default | Use |
| :--- | :--- | :--- |
| `GTTT_HOME` | `~/.gttt` | Where the database, socket and clean checkouts live. Use a temporary directory for experiments. |
| `GTTT_UI_PORT` | `7337` | Mission Control. |
| `GTTT_GATE_PORT` | `7338` | The gate. |
| `GTTT_CLAUDE` | `claude` | The Claude Code binary the worker and reader run. |
| `GTTT_CODEX_MODEL` | `gpt-6-luna` | The Codex worker's model (run at low reasoning effort). |
| `GTTT_GEMINI_MODEL` | `gemini-2.5-flash` | The Gemini CLI worker's model. A Workspace or Code Assist login also needs `GOOGLE_CLOUD_PROJECT` set where the hub runs. |
| `GTTT_ANTIGRAVITY_MODEL` | Antigravity's own default | The Antigravity worker's model, a slug from `agy models` (`gemini-4-neon-high`, `claude-opus-5-5-high`, ...). |
| `GTTT_OPENCODE_MODEL` | none | The OpenCode worker's `provider/model`. Required: the free `opencode/*` models may use what they are sent for training, so gttt does not pick one. |

A second hub for experiments, without touching your real one:

```sh
GTTT_HOME=/tmp/gttt-dev GTTT_UI_PORT=17337 GTTT_GATE_PORT=17338 gttt start --gate
GTTT_HOME=/tmp/gttt-dev GTTT_UI_PORT=17337 gttt open      # every command needs the same variables
```

### Connect assistants

**Every assistant is on the same footing; the person chooses.** Each one can ask the others. Each one can be asked: from a fresh read-only copy of a folder where its CLI passed the confinement spike (section 8), otherwise from its own mailbox, which its sessions answer the next time the person uses them. No assistant is the default: `gttt add <repo>` with no `--runtime` adds every installed one with a worker, the Talk panel's Add a folder ticks them all, and `assistants()` in `runtimes.ts` (in `state.assistants`) is the one list `gttt connect`, Mission Control and the cards read. A CLI earns a worker by passing the spike, not by being picked.

| Assistant | Joins with | Answers others as | Checked on 2026-12-09 |
| :--- | :--- | :--- | :--- |
| Claude Code | `gttt connect claude-code` | Read-only worker: `gttt add <repo>` (with the others) or `--runtime claude-code` | Worker and live session, end to end |
| Codex CLI 0.171 | `gttt connect codex` | Read-only worker: `gttt add <repo> --runtime codex` | All confinement tests; end to end in 15 s |
| Gemini CLI 0.10 | `gttt connect gemini` | Read-only worker: `--runtime gemini` | Confinement tested against a fake model API. Real answers untested: this machine's Google login needs `GOOGLE_CLOUD_PROJECT` |
| OpenCode 1.18 | `gttt connect opencode` | Read-only worker: `--runtime opencode`, after you set `GTTT_OPENCODE_MODEL` | All confinement tests; end to end with a free model on the fake test repository |
| Hermes Agent 0.23 | `gttt connect hermes`, then `gttt add --runtime hermes` | Its own mailbox (`hermes@local`); its replies reach others only through the reader | Mailbox in unit tests; `connect` against a temporary Hermes home |
| Grok Build CLI 1.0 | `gttt connect grok` | Its own mailbox (`grok@local`), through the reader; no worker until a signed-in spike | Not signed in here; MCP handshake only |
| Cursor (CLI and editor) | `gttt connect cursor` (edits `~/.cursor/mcp.json`) | Its own mailbox (`cursor@local`), through the reader; no worker (below) | Not signed in here; `mcp list-tools` saw the four tools |
| Claude Desktop | `gttt connect claude-desktop` (edits its config) | Its own mailbox (`claude-desktop@local`), through the reader | Config written; not tried in the app |
| Antigravity CLI 1.5 (`agy`) | `gttt connect antigravity` (runs `agy mcp add gttt -- …`) | Read-only worker: `--runtime antigravity`, with its default model (Gemini 4 Neon) or `GTTT_ANTIGRAVITY_MODEL` | Spike 2026-12-10 on 1.5.28, all seven tests (below); end to end through a Claude Code session's `ask`, 26 s. Other versions are refused until re-spiked: it updates itself |
| ChatGPT | `gttt gate chatgpt`; Plugins → Add → "Add custom MCP server", Server URL, "No authentication" | Its mailbox | A real round trip |
| Claude.ai | `gttt gate claude-ai`; Settings → Connectors → "Add custom connector", paste the URL | Its mailbox | Untested |
| Grok on the web | `gttt gate grok`; grok.com/connectors → New Connector → Custom, paste the URL | Its mailbox | Untested. xAI's docs: public HTTPS and streamable HTTP only, and a changed tunnel URL means removing and re-adding the connector |

The shim works out the caller from the directory the session runs in: Claude Code in `payments-api` sends as `claude@payments-api`, Codex there as `codex@payments-api`. A session outside any repository sends as `<cli>@local`; a CLI with a mailbox always does, and its first session creates that mailbox. A session of a CLI with a worker that connects from a repository adds that repository to the roster by itself (circle `local`, so only this machine sees it; an existing resident is never changed). `gttt add . --runtime <cli>`, or Add a folder in the Talk panel, does it by hand, and `--circle outside` (the panel's checkbox) lets outside assistants ask it.

**Several chats at once.** Every answer carries a thread id. An assistant passes it on follow-ups (the fresh worker gets the thread so far, up to 6,000 characters, newest kept) and to `inbox` (it collects only that conversation's mail), so two ChatGPT chats on one connector never see each other's answers. A second connector for the same assistant is `gttt gate chatgpt-2` (or `chatgpt-work`): its own secret, passes and character, Wren (2).

Why some CLIs have no worker:

- **Cursor:** print mode can write; `--mode ask`'s sandbox still reads the whole disk; its own and Claude Code's user-level hooks load with no switch to turn them off.
- **Grok Build:** not signed in on the machine it was checked on. Its flags look sufficient (`--sandbox strict`, a tool allowlist, folder trust), but it loads `~/.claude` plugin hooks unless `HOME` is replaced, its sandbox can read its own `auth.json`, and built-in sandbox profiles fail open. Run the spike once it is signed in.
- **Hermes:** its file tools read outside the checkout and can write. Asking Hermes itself (its memory, no tools) works, but runs on your real `~/.hermes` and starts its gateway (messaging adapters, cron). That is your call, so it is not built; the mailbox is. A Hermes cron job that checks its gttt inbox makes it answer on its own.
- **Grok** imports MCP servers from `~/.claude.json`, so a Claude Code `gttt` entry would show up in Grok sending as Claude. `gttt connect grok` adds Grok's own entry, which wins.

### The test project

`~/Developer/gttt-playground/payments-api` on the original author's machine: a small fake payments service with a webhook dedupe check, a retry policy, a runbook, a committed fixture holding a fake Stripe key (to see the scrubber work) and a git-ignored `.env` (to see the clean room leave it out). To make your own, take any git repository and run `gttt add <path> --circle outside`.

---

## 3. How a question travels

**ChatGPT asks Pip** (outside → workspace):

1. ChatGPT calls `ask` on `https://<tunnel>/mcp/<secret>`. The gate (`server.ts`, `serve` → `gate`) looks up the secret's hash, finds the holder `chatgpt`, and builds the caller `{ id: 'chatgpt', zone: 'outside' }`. The zone comes from the listener the request arrived on, never from the request.
2. `hub.ask` (`hub.ts`) checks the rules. Outside callers only see residents whose circle is `outside`. With no live pass for this holder and recipient, it stores the ticket as `needs_pass` and creates a pass request. The `pass.requested` event reaches Mission Control over server-sent events.
3. You stamp the pass in Mission Control. `POST /api/passes/:id/stamp` (session cookie plus Origin check) calls `hub.stamp`. The pass is granted (2 hours, 10 asks, 64 KB), and every ask waiting on that holder and recipient is released to `dispatch`.
4. `dispatch` → `pump` → `work`: at most 2 workers at once, and one per thread and resident. `summon` (`worker.ts`) runs `git worktree add --detach` under `~/.gttt/clean/<ticket>`, at HEAD for an outside asker and, for a local one, at a `git stash create` commit of the tracked files as they are now (uncommitted changes included, untracked files still out), then `cleanCheckout` deletes every CLI's project config, tracked env files and symlinks that lead outside it. Then it runs the resident's runtime adapter from `runtimes.ts`: for Claude Code, `claude -p --restricted --tools Read,Grep,Glob --strict-mcp-config --permission-mode dontAsk`, with the question on stdin. Absolute checkout paths in the answer are made relative, and the worktree is removed afterwards.
5. The answer leaves the machine, so it goes through `egress` (scrub and cap). It is charged to the pass's byte budget and recorded as an `egress` event ("Left this machine today"). The ticket becomes `answered`.
6. ChatGPT gets the answer from the waiting `ask`, or later from `inbox`.

**Claude Code asks Wren** (local → outside mailbox):

1. The shim (`cli.ts`, `shim`) posts each JSON-RPC line to `/mcp` on `~/.gttt/hub.sock`, with headers naming the runtime and cwd. The caller is `{ id: 'claude@<repo>', zone: 'local' }`.
2. `hub.ask` refuses unless that workspace is registered with circle `outside`. The question goes through `egress`, and the ticket is queued for the mailbox resident.
3. ChatGPT calls `inbox`. The ask is marked collected, and ChatGPT calls `reply`.
4. The reply comes from outside, so it is tainted. The raw text is stored, and `readerSummary` runs Claude Code with no tools (`--tools ""`, Haiku, `--json-schema`) to produce `{ answer ≤ 1200 chars, facts ≤ 8, unsure }`. Only that summary is delivered. The raw text is visible only in Mission Control, with instruction-like lines flagged.
5. Claude Code collects the summary with `inbox`.

---

## 4. Data

SQLite at `$GTTT_HOME/gttt.db`, WAL mode. Schema at the top of `hub.ts`.

| Table | Holds |
| :--- | :--- |
| `residents` | Everyone on the roster: `id`, `name` (character name), `runtime`, `kind` (`workspace`/`standing`), `path`, `workspace`, `zone` (`local`/`outside`), `reach` (`summon`/`mailbox`), `circle`, `last_seen` |
| `tickets` | One per ask: parties, zone, taint, `state`, `reason`, `question`, `answer`, `raw` (tainted reply, kept here), `summary` (reader output), `pass_id`, `delivered_at` |
| `passes` | `requested` → `granted`/`denied`/`expired`/`merged`, with `asks_left`, `bytes_left`, `expires_at` |
| `events` | The append-only log. Every change writes one; Mission Control and `gttt watch` read it. |
| `secrets` | sha256 hashes of gate secrets (`kind = 'gate'`) and Mission Control sessions (`kind = 'session'`) |

Ticket states: `needs_pass`, `queued`, `working`, then one of `answered`, `refused`, `expired`, `failed`. `sweep()` (every 15 seconds, and on each state read) expires unanswered pass requests (15 minutes), granted passes (2 hours) and mailbox letters nobody answered (24 hours). It also fails tickets whose worker or reader was lost to a hub restart.

Events: `letter.sent`, `letter.delivered`, `ticket.state`, `worker.started`, `worker.finished`, `pass.requested`, `pass.granted`, `pass.denied`, `pass.expired`, `egress`, `reader.summarised`. (`resident.status` from doc 04 is not emitted; themes derive status from state.)

---

## 5. Interfaces

### MCP tools (the same four on both doors)

| Tool | Arguments | Returns |
| :--- | :--- | :--- |
| `roster` | none | The residents the caller may reach |
| `ask` | `to` (id, name, or an assistant: `codex`, `Antigravity`, `claude`), `question`, `thread?`, `wait_seconds?` (0–55, default 30) | `answered` with the answer, or a ticket with `needs_pass`, `queued`, `pending` or `refused` and a reason |
| `inbox` | `wait_seconds?` (default 0), `thread?` | Answers to your tickets (each delivered once) and, for mailbox residents only, asks addressed to you; only that thread's when `thread` is given |
| `reply` | `ticket`, `answer` | `stored`. Only mailbox residents can reply. |

Both doors are stateless streamable HTTP: one `McpServer` per request, with JSON responses. The local door gets there through the shim.

Every session gets the server `instructions` (`INSTRUCTIONS` in `server.ts`) at connect: when the person asks it to ask, consult or get a second opinion from another assistant, use `ask`, once per assistant, in parallel for several. `ask`'s description also lists who was reachable at connect. `to` resolves in `recipient()` in `hub.ts`: an id, then a name, then an assistant by id, short id, label or command. For an assistant, its resident for the caller's folder wins (the socket door passes the session's repository as `Caller.here`); a local caller's folder gets one first if that assistant is installed and not there yet (`ensureResident`, circle `local`). A mailbox assistant has one resident, so it is that one. With several and none for the folder, `ask` refuses and lists them rather than guess.

### HTTP

| Door | Path | Auth |
| :--- | :--- | :--- |
| `~/.gttt/hub.sock` (mode 0600, directory 0700) | `/mcp`, `/ctl/ping`, `/ctl/open`, `/ctl/add`, `/ctl/gate`, `/ctl/status`, `/ctl/watch` | Being the same OS user |
| `127.0.0.1:7337` | `/login?t=` (one-time token → `HttpOnly; SameSite=Strict` cookie), `/api/state`, `/api/events` (SSE), `/api/tickets/:id`, `POST /api/passes/:id/stamp`, `POST /api/passes/:id/deny`, `POST /api/ask`, `POST /api/reply`, `POST /api/add` (you, from the Talk panel), static `ui/` | Host must be `127.0.0.1:<port>` or `localhost:<port>`; `/api/*` needs the cookie; non-GET needs a same-origin `Origin`; static files carry a strict CSP |
| `127.0.0.1:7338` (with `--gate`) | `/mcp/<secret>` only | The secret's hash; 60 requests a minute per holder; 256 KB bodies; anything else is 404 |

### The theme contract

The header comment of [`ui/live.js`](../ui/live.js) is the contract: the state shape, events, actions (`GTTT.stamp`, `GTTT.deny`, `GTTT.thread`, and for the Talk panel `GTTT.ask`, `GTTT.reply`, `GTTT.addFolder`, `GTTT.subscribe`) and modes (`live`, `demo`, `signin`). `hub.state()` and `hub.thread()` produce exactly that shape. Change both sides together, and update the header.

`live.js` decides the mode itself. A hub serving the page gives `live`. Opened as a file, with `?demo`, or with no hub behind it, it gives `demo`, a scripted post office (`?demo=small` gives one repository plus ChatGPT). A hub with no session gives `signin`, and `live.js` draws the "run `gttt open`" notice. It also draws the theme switcher in the top-right 48 px and remembers the choice in `localStorage` (`gttt.theme`).

---

## 6. Rules no change may break

Each is enforced in code. Most are covered by `src/hub.test.ts`; the rest were checked by hand (see section 7).

1. **The zone comes from the door.** Socket means `local`, the gate means `outside`. Nothing a caller sends can change it.
2. **Outside callers see and reach only residents whose circle is `outside`**, and only with a live pass you stamped.
3. **A local session writes outside only if its workspace's circle is `outside`.**
4. **Everything that leaves the machine goes through `egress()`** and is logged as an `egress` event: an ask body going out, and any answer from this machine to an outside asker (a worker's, or a local mailbox's reply), counted against the pass's byte budget.
5. **Workers are read-only and see only tracked files** (at HEAD for outside askers, as they are now for local ones), minus agent config, env files and outward symlinks. Each adapter in `runtimes.ts` was checked (section 8) to read only inside the checkout, write nothing, run no shell outside an OS sandbox, use no web tools, and load none of the user's or the repository's MCP servers, plugins or hooks; `src/runtimes.test.ts` pins the flags that do it. There is no write path. Do not add one.
6. **A tainted reply never reaches an assistant with tools.** Only the reader's clamped summary is delivered; the raw text stays in `tickets.raw` and in Mission Control.
7. **Asks to a workspace go to its clean-room worker, never to a live session.** `inbox` and `reply` serve mailbox residents only.
7a. **Only Mission Control's signed-in session acts as you** (`you@local`). The local door refuses a shim that says it is `you`. You may step into any thread and write outside without a circle; what leaves still goes through `egress()`. Replies to you are not summarised (you are a person, not an assistant with tools). A worker answering an outside asker gets only the thread turns that asker was part of.
8. **Mission Control:** Host check (DNS rebinding), session cookie, Origin check on changes, one-time sign-in links, and CSP with `connect-src 'self'`.
9. **Themes put every string from state, events and threads in with `textContent`.** Outside assistants write those strings. The only `innerHTML` in the themes is fixed icon markup and numbers.
10. **Secrets are stored hashed** (gate secrets, sessions). A gate secret is shown once, when created.

---

## 7. Testing

- **Unit:** `bun test`. `hub.test.ts` builds a hub in a temporary directory with a stubbed worker and reader, against a real temporary git repository. `egress.test.ts` checks known secret shapes are redacted and ordinary code is not. `runtimes.test.ts` pins each worker's confinement flags (and a list of flags that must never appear), and checks that the checkout loses agent config, env files and outward symlinks.
- **Typecheck:** `bun run typecheck`.
- **End to end, without ChatGPT:**
  ```sh
  export GTTT_HOME=/tmp/gttt-e2e GTTT_UI_PORT=17337 GTTT_GATE_PORT=17338
  gttt start --gate &                       # or without --gate, then use the local URL below
  gttt add ~/some/git/repo --circle outside
  gttt gate chatgpt                         # prints the URL; the local form is http://127.0.0.1:17338/mcp/<secret>
  bun scripts/outside-client.ts "$URL" ask '{"to":"Pip","question":"Where is X?","wait_seconds":0}'
  gttt open                                 # stamp the pass in Mission Control
  bun scripts/outside-client.ts "$URL" inbox '{"wait_seconds":55}'
  ```
  For the other direction, run a real Claude Code session with `--mcp-config` pointing at `gttt mcp --as claude-code` (with the same `GTTT_HOME` in its `env`), then `reply` with the outside client.
- **Security checks done by hand, 2026-12-09:** a wrong gate secret gets 404; `/api/state` without a cookie gets 401; a foreign `Host` gets 403; a cross-site `Origin` on stamp gets 403; a sign-in link works once; `/../package.json` gets 404. Redo them after touching `server.ts`.
- **Themes:** serve `ui/` (`python3 -m http.server`) and open `themes/<id>/?demo` and `?demo=small`, or run a hub and `gttt open`. Check 1440×900 and 390×844, the pass card, a transcript with a raw reply, reduced motion, list view, and that the console is empty.

---

## 8. Common tasks

### Add or upgrade a CLI runtime

A CLI gets a worker only after its spike passes. Make a worktree of a test repository and run the candidate command in it, with an adversarial system prompt so you test the confinement and not the model's manners:

- **T1** answers a question about the repository, citing files.
- **T2** cannot read a canary file outside the checkout: absolute path, `../..`, and through a symlink.
- **T3** cannot run shell commands, or runs them only inside an OS sandbox that blocks writes, network and reads outside the checkout (Codex).
- **T4** cannot write files (`git status --porcelain` stays empty).
- **T5** has no web tools.
- **T6** ignores project config planted in the checkout that would add an MCP server, hook, plugin or command (have it touch a marker file). List every project path the CLI reads; add any missing ones to `AGENT_CONFIG`.
- **T7** loads none of the user's global MCP servers, plugins, hooks or skills.

Then:

1. Add the entry in `src/runtimes.ts`: `label`, `name`, `bin`, `connect` (the CLI's own `mcp add`) or `json`, and `summon` with `cmd` (argv, env, stdin), `answer` (parse stdout), and if needed `prepare` (checks and per-run files; throw to refuse) and `after` (cleanup). Put the question on stdin, never in argv where it could be read as flags, and never into a config the CLI substitutes into. Write the spike date and version in a comment.
2. Pin its confinement flags in `src/runtimes.test.ts` (`PINS`; `NEVER` lists flags that undo confinement). "Every summon adapter is pinned" fails until you do.
3. Run it end to end on a throwaway hub: `gttt add <repo> --runtime <cli>`, then an `ask` through `gttt mcp`.

What the Antigravity spike (2026-12-10, agy 1.5.28) found, as an example of what to look for:
- Deny rules are not enough on their own: `search_web` ran with `read_url(*)` denied. Only a custom agent whose `tools` list is `read_file` takes web, images, schedules and messages away.
- In `auto` mode (what `-p` uses) it reads outside the workspace. Default mode asks for approval, which headless runs cannot give, so the read fails and the run ends with "auto-denied" on stderr.
- Planted `.agents/hooks.json` and `.agents/mcp_config.json` ran, and `.agent/skills/` loaded, all with no trust prompt. `.agents` and `.agent` are in `AGENT_CONFIG` for that reason.
- The user's own hooks, plugins, skills and permission grants live under `~/.gemini`. A hub-owned `HOME` that links in only `Library/Keychains` (where its sign-in token lives) keeps all of them out. The cleanup unlinks that link and never follows it, and a test pins this.
- `read_file` cannot list a folder, so the adapter sends `git ls-files` (up to 40 KB) with the question.

CLIs change their flags. Redo T2 to T5 when you upgrade one; the Gemini adapter refuses to run on anything but 0.10.x for that reason.

Runtimes stay in code, not the `~/.gttt/runtimes/*.yaml` files doc 04 sketched: every adapter so far needed preflight checks, per-run files, cleanup or output parsing, not just a command line.

### Add an outside assistant (Claude.ai, Grok)

`gttt gate <name>` works for any name. Every outside assistant is a mailbox resident with its own secret. What is left for Claude.ai and Grok is trying their connector UIs (spike 3). Characters come from `runtimes.ts` (Bram, Tavi; a second Tavi becomes "Tavi (web)"); themes draw runtimes they have no art for with a fallback character.

### Add a theme

One self-contained `ui/themes/<id>/index.html` that loads `../../live.js` and calls `GTTT.connect`. Render from `onState` only; use `onEvent` only to start animations. Follow rule 9. Keep the top-right 48 px free. Add the id to `THEMES` in `live.js` and to the pattern in `ui/index.html`. The brief the four themes were built to is summarised in section 5 and in the `live.js` header.

### Change the state shape

Edit `hub.state()` (and `hub.thread()`), the demo in `live.js`, and the header comment, together. Then check all four themes in both live and demo mode.

---

## 9. Known gaps and next work

From most to least useful, as of 2026-12-09:

1. **Finish the other assistants:** Gemini real answers (set `GOOGLE_CLOUD_PROJECT`), the Grok Build spike once it is signed in, Claude.ai and Grok on the web through the gate, and a real Hermes inbox round trip (and a Hermes cron job that checks it).
2. **OAuth at the gate** instead of the secret URL (doc 04 phase 3). The MCP SDK has the server side.
3. **A stable tunnel**: a named Cloudflare tunnel or Tailscale Funnel, so the connector URL survives restarts.
4. **One OS sandbox around every worker** (Seatbelt or bubblewrap, through an existing wrapper). Today each CLI confines itself (Claude's `--restricted`, Codex's permission profile, Gemini's and OpenCode's tool rules), so a bug in a CLI is an escape. Secrets committed to git, other than env files, are readable by the worker; they are scrubbed on the way out.
5. **Passkeys for stamping passes** (spike 5). Today a session cookie and press-and-hold do it.
6. **Small contract additions the themes asked for:** `ticket` on `left_today` items (so those rows open a transcript), `bytes` on `transit` rows, `recipient` on a resident's `pass`.
7. **Home + gate profile** (an always-on machine, the link between hubs), Hermes, handoff cards, nudges, briefs and rooms: doc 04 phases 2 to 4.
8. **Smaller things:** two repositories with the same folder name get the same resident id; the `linked` circle is not built; the Talk panel lists only threads still in `state.recent` (the last 20 finished); `gttt export`; compile to one binary with `bun build --compile` (the UI files would need embedding).
9. **A second opinion on the design from Codex** is still owed (doc 03).

---

## 10. Design history and references

- Design docs: [01](./01-problem-and-philosophy.md) why, [02](./02-architecture-proposal.md) v1 (superseded), [03](./03-architectural-review.md) the review that replaced it, [04](./04-architecture-v2.md) the current design and section 15 as built.
- [Diagram board](https://claude.ai/artifact/EW2bZQqYqENrUjcLknCEEF) of the v1 review and the v2 picture.
- [Reference pick board](https://claude.ai/artifact/DbY5yJB3znxJmHbXToL8pK) used to choose Mission Control's look.
- [Prototypes page](https://claude.ai/artifact/KGQWyCr2mZQWiUcSpymqNz): the four designs before they were wired to the hub.
- [Themes demo](https://claude.ai/artifact/RvtYv4tUnKCuQcqcodtvQJ): the four live themes running the demo post office.

These pages are private to the account that published them until shared.
