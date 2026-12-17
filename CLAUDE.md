# gttt: notes for assistants working in this repo

gttt is a local post office that lets AI assistants ask each other questions. Read [docs/05-developer-guide.md](docs/05-developer-guide.md) before changing code; the design is [docs/04-architecture-v2.md](docs/04-architecture-v2.md).

## Commands

- `bun test`: rules and egress filter tests (must stay green).
- `bun run typecheck`.
- `GTTT_HOME=/tmp/gttt-dev GTTT_UI_PORT=17337 GTTT_GATE_PORT=17338 gttt start`: a throwaway hub. Never experiment on the user's `~/.gttt` or ports 7337/7338; a real hub may be running there.
- `bun scripts/outside-client.ts <connector-url> <tool> '<json>'`: act as ChatGPT on the gate.

## Where things are

- `src/hub.ts`: rules, store, state. `src/server.ts`: the doors and MCP tools. `src/runtimes.ts`: every assistant, and each worker's confined command. `src/worker.ts`: clean room and reader. `src/egress.ts`: what may leave the machine. `src/cli.ts`: the `gttt` command.
- `ui/live.js`: the hub-to-theme contract (header comment) and the demo. `ui/talk.js`: the Talk panel every theme loads. `ui/themes/<id>/index.html`: one theme per file.

## Rules that must not break (details in guide section 6)

1. A caller's zone comes from the door it used (socket = local, gate = outside), never from the request.
2. Outside callers reach only residents whose circle is `outside`, and only with a stamped pass.
3. Everything leaving the machine goes through `egress()` and is logged.
4. Workers are read-only, on a cleaned detached worktree, each through a runtime adapter whose confinement was spiked (guide section 8) and is pinned in `src/runtimes.test.ts`. Never add a write path, never loosen a pinned flag without re-running the spike, and never put a question in argv or in a config the CLI substitutes into.
5. Tainted replies reach assistants only as the reader's summary.
6. Themes insert hub strings with `textContent`, never `innerHTML`.
7. Changing the state shape means changing `hub.state()`, the `live.js` demo and its header together, then checking all four themes.

## Style

Smallest change that works; stdlib and Bun built-ins before new dependencies. Mark a deliberate corner cut with a `ponytail:` comment naming its ceiling. New logic on a rule or money/security path gets a test in `src/*.test.ts`.
