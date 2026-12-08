# 05 — Developer guide

How the code is laid out, how to run and test it, the rules no change may break, and what is left to build. The design and its reasons are in [04 — Architecture v2](./04-architecture-v2.md); section 15 there records what was built differently from the design, and why.

---

## 1. What exists

gttt is a hub that lets AI assistants ask each other questions. Two assistants are wired up today: **Claude Code** (local, and summonable as a read-only worker) and **ChatGPT** (outside, through a custom MCP connector). Mission Control, the browser UI, has four themes that all render the hub's live state.

```text
src/
  cli.ts          the `gttt` command: start, open, add, gate, status, watch, mcp (the stdio shim)
  server.ts       the three doors (local socket, Mission Control, gate) and the MCP tool definitions
  hub.ts          store, rules, delivery, passes, event log, and the state Mission Control sees
  worker.ts       the clean room (Claude Code worker on a detached worktree) and the reader
  egress.ts       the filter for anything leaving the machine: secret scrub and size cap
  hub.test.ts     the rules, with worker and reader stubbed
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
bun test            # 10 tests, under a second
bun run typecheck
```

You also need Claude Code (`claude`) signed in, `git`, and `cloudflared` if you want outside assistants.

### Commands

| Command | Does |
| :--- | :--- |
| `gttt start` | Runs the hub in the foreground. Local door and Mission Control only. |
| `gttt start --gate` | Also opens the gate on `127.0.0.1:7338` and starts a Cloudflare quick tunnel to it. The public address changes every start. |
| `gttt open` | Mints a one-time sign-in link (2 minutes) and opens Mission Control. |
| `gttt add [path] [--circle local\|outside] [--name Pip]` | Registers a git repository as a workspace resident (`claude@<repo>`). Running it again updates it. |
| `gttt gate <name>` | Creates an outside assistant (for example `chatgpt`) and prints its secret connector URL. Running it again rotates the secret. |
| `gttt status`, `gttt watch` | One-shot summary; live event stream in the terminal. |
| `gttt mcp --as claude-code` | The stdio MCP server a CLI session runs. It forwards to the hub over the socket. |

### Environment variables

| Variable | Default | Use |
| :--- | :--- | :--- |
| `GTTT_HOME` | `~/.gttt` | Where the database, socket and clean checkouts live. Use a temporary directory for experiments. |
| `GTTT_UI_PORT` | `7337` | Mission Control. |
| `GTTT_GATE_PORT` | `7338` | The gate. |
| `GTTT_CLAUDE` | `claude` | The Claude Code binary the worker and reader run. |

A second hub for experiments, without touching your real one:

```sh
GTTT_HOME=/tmp/gttt-dev GTTT_UI_PORT=17337 GTTT_GATE_PORT=17338 gttt start --gate
GTTT_HOME=/tmp/gttt-dev GTTT_UI_PORT=17337 gttt open      # every command needs the same variables
```

### Connect assistants

- **Claude Code:** `claude mcp add --scope user gttt -- gttt mcp --as claude-code`. The shim works out the caller from the directory Claude Code runs in: a session in `payments-api` sends as `claude@payments-api`.
- **ChatGPT:** run `gttt gate chatgpt`. In ChatGPT, open Plugins, then Add, then "Add custom MCP server". Set Connection to "Server URL" with the printed URL, and Authentication to "No authentication". Tested on 2026-12-09: ChatGPT asked Pip, the pass was stamped, and the answer came back.

### The test project

`~/Developer/gttt-playground/payments-api` on the original author's machine: a small fake payments service with a webhook dedupe check, a retry policy, a runbook, a committed fixture holding a fake Stripe key (to see the scrubber work) and a git-ignored `.env` (to see the clean room leave it out). To make your own, take any git repository and run `gttt add <path> --circle outside`.

---

## 3. How a question travels

**ChatGPT asks Pip** (outside → workspace):

1. ChatGPT calls `ask` on `https://<tunnel>/mcp/<secret>`. The gate (`server.ts`, `serve` → `gate`) looks up the secret's hash, finds the holder `chatgpt`, and builds the caller `{ id: 'chatgpt', zone: 'outside' }`. The zone comes from the listener the request arrived on, never from the request.
2. `hub.ask` (`hub.ts`) checks the rules. Outside callers only see residents whose circle is `outside`. With no live pass for this holder and recipient, it stores the ticket as `needs_pass` and creates a pass request. The `pass.requested` event reaches Mission Control over server-sent events.
3. You stamp the pass in Mission Control. `POST /api/passes/:id/stamp` (session cookie plus Origin check) calls `hub.stamp`. The pass is granted (2 hours, 10 asks, 64 KB), and every ask waiting on that holder and recipient is released to `dispatch`.
4. `dispatch` → `pump` → `work`: at most 2 workers at once, and one per thread and resident. `summonClaude` (`worker.ts`) runs `git worktree add --detach` at HEAD under `~/.gttt/clean/<ticket>`, then `claude -p --restricted --tools Read,Grep,Glob --strict-mcp-config --permission-mode dontAsk`, with the question on stdin. The worktree is removed afterwards.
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
| `ask` | `to` (id or name), `question`, `thread?`, `wait_seconds?` (0–55, default 30) | `answered` with the answer, or a ticket with `needs_pass`, `queued`, `pending` or `refused` and a reason |
| `inbox` | `wait_seconds?` (default 0) | Answers to your tickets (each delivered once) and, for mailbox residents only, asks addressed to you |
| `reply` | `ticket`, `answer` | `stored`. Only mailbox residents can reply. |

Both doors are stateless streamable HTTP: one `McpServer` per request, with JSON responses. The local door gets there through the shim.

### HTTP

| Door | Path | Auth |
| :--- | :--- | :--- |
| `~/.gttt/hub.sock` (mode 0600, directory 0700) | `/mcp`, `/ctl/ping`, `/ctl/open`, `/ctl/add`, `/ctl/gate`, `/ctl/status`, `/ctl/watch` | Being the same OS user |
| `127.0.0.1:7337` | `/login?t=` (one-time token → `HttpOnly; SameSite=Strict` cookie), `/api/state`, `/api/events` (SSE), `/api/tickets/:id`, `POST /api/passes/:id/stamp`, `POST /api/passes/:id/deny`, static `ui/` | Host must be `127.0.0.1:<port>` or `localhost:<port>`; `/api/*` needs the cookie; non-GET needs a same-origin `Origin`; static files carry a strict CSP |
| `127.0.0.1:7338` (with `--gate`) | `/mcp/<secret>` only | The secret's hash; 60 requests a minute per holder; 256 KB bodies; anything else is 404 |

### The theme contract

The header comment of [`ui/live.js`](../ui/live.js) is the contract: the state shape, events, actions (`GTTT.stamp`, `GTTT.deny`, `GTTT.thread`) and modes (`live`, `demo`, `signin`). `hub.state()` and `hub.thread()` produce exactly that shape. Change both sides together, and update the header.

`live.js` decides the mode itself. A hub serving the page gives `live`. Opened as a file, with `?demo`, or with no hub behind it, it gives `demo`, a scripted post office (`?demo=small` gives one repository plus ChatGPT). A hub with no session gives `signin`, and `live.js` draws the "run `gttt open`" notice. It also draws the theme switcher in the top-right 48 px and remembers the choice in `localStorage` (`gttt.theme`).

---

## 6. Rules no change may break

Each is enforced in code. Most are covered by `src/hub.test.ts`; the rest were checked by hand (see section 7).

1. **The zone comes from the door.** Socket means `local`, the gate means `outside`. Nothing a caller sends can change it.
2. **Outside callers see and reach only residents whose circle is `outside`**, and only with a live pass you stamped.
3. **A local session writes outside only if its workspace's circle is `outside`.**
4. **Everything that leaves the machine goes through `egress()`** and is logged as an `egress` event: an ask body going out, and a worker's answer to an outside asker.
5. **Workers are read-only and see only tracked files at HEAD.** That means `--restricted`, `Read,Grep,Glob`, no MCP servers, `dontAsk`, and a detached worktree. There is no write path. Do not add one.
6. **A tainted reply never reaches an assistant with tools.** Only the reader's clamped summary is delivered; the raw text stays in `tickets.raw` and in Mission Control.
7. **Asks to a workspace go to its clean-room worker, never to a live session.** `inbox` and `reply` serve mailbox residents only.
8. **Mission Control:** Host check (DNS rebinding), session cookie, Origin check on changes, one-time sign-in links, and CSP with `connect-src 'self'`.
9. **Themes put every string from state, events and threads in with `textContent`.** Outside assistants write those strings. The only `innerHTML` in the themes is fixed icon markup and numbers.
10. **Secrets are stored hashed** (gate secrets, sessions). A gate secret is shown once, when created.

---

## 7. Testing

- **Unit:** `bun test`. `hub.test.ts` builds a hub in a temporary directory with a stubbed worker and reader, against a real temporary git repository. `egress.test.ts` checks known secret shapes are redacted and ordinary code is not.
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

### Add a summonable CLI runtime (Codex, Gemini CLI)

1. In `worker.ts`, add a `summon<Runtime>` like `summonClaude`: worktree, the runtime's read-only headless command, its answer parsed from its output, and the worktree removed in `finally`. First prove, as spike 1 did, that the runtime cannot read outside the checkout or see `.env`.
2. In `hub.ts`, allow the runtime in `addWorkspace` and route it in `work` (today `dispatch` fails anything that is not `claude-code`). `SHORT`, `NAMES` and `ASSISTANT` already know `codex` and `gemini`.
3. Add it to `gttt mcp --as <runtime>` docs. The shim already passes any runtime name.
4. Themes already have characters for `codex` (Marlow) and `gemini` (Juno).

When a second runtime lands, consider moving runtimes to files (`~/.gttt/runtimes/*.yaml`, doc 04 section 3). Not before.

### Add an outside assistant (Claude.ai, Grok)

`gttt gate claude-ai` already works on the hub side. Every outside assistant is a mailbox resident with its own secret. What is left is checking that assistant's connector UI (spike 3). Names exist for `claude-ai` (Bram) and `grok` (Tavi); themes draw unknown runtimes with a fallback character.

### Add a theme

One self-contained `ui/themes/<id>/index.html` that loads `../../live.js` and calls `GTTT.connect`. Render from `onState` only; use `onEvent` only to start animations. Follow rule 9. Keep the top-right 48 px free. Add the id to `THEMES` in `live.js` and to the pattern in `ui/index.html`. The brief the four themes were built to is summarised in section 5 and in the `live.js` header.

### Change the state shape

Edit `hub.state()` (and `hub.thread()`), the demo in `live.js`, and the header comment, together. Then check all four themes in both live and demo mode.

---

## 9. Known gaps and next work

From most to least useful, as of 2026-12-09:

1. **Codex and Gemini CLI as summonable runtimes** (section 8). Spike 1 for each.
2. **OAuth at the gate** instead of the secret URL (doc 04 phase 3). The MCP SDK has the server side.
3. **A stable tunnel**: a named Cloudflare tunnel or Tailscale Funnel, so the connector URL survives restarts.
4. **An OS sandbox around workers** (Seatbelt or bubblewrap, through an existing wrapper). Today `--restricted` is the only confinement, so secrets committed to git are readable by the worker; they are scrubbed on the way out.
5. **Passkeys for stamping passes** (spike 5). Today a session cookie and press-and-hold do it.
6. **Small contract additions the themes asked for:** `ticket` on `left_today` items (so those rows open a transcript), `bytes` on `transit` rows, `recipient` on a resident's `pass`.
7. **Home + gate profile** (an always-on machine, the link between hubs), Hermes, handoff cards, nudges, briefs and rooms: doc 04 phases 2 to 4.
8. **Smaller things:** two repositories with the same folder name get the same resident id; the `you` resident and the `linked` circle are not built; `gttt export`; compile to one binary with `bun build --compile` (the UI files would need embedding).
9. **A second opinion on the design from Codex** is still owed (doc 03).

---

## 10. Design history and references

- Design docs: [01](./01-problem-and-philosophy.md) why, [02](./02-architecture-proposal.md) v1 (superseded), [03](./03-architectural-review.md) the review that replaced it, [04](./04-architecture-v2.md) the current design and section 15 as built.
- [Diagram board](https://claude.ai/artifact/EW2bZQqYqENrUjcLknCEEF) of the v1 review and the v2 picture.
- [Reference pick board](https://claude.ai/artifact/DbY5yJB3znxJmHbXToL8pK) used to choose Mission Control's look.
- [Prototypes page](https://claude.ai/artifact/KGQWyCr2mZQWiUcSpymqNz): the four designs before they were wired to the hub.
- [Themes demo](https://claude.ai/artifact/RvtYv4tUnKCuQcqcodtvQJ): the four live themes running the demo post office.

These pages are private to the account that published them until shared.
