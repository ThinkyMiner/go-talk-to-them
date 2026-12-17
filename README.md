# Go Talk To Them (`gttt`)

> **An agnostic, local-first communication bus connecting your coding agents, always-on personal agents, and AI web surfaces — so you stop being the human copy-paste router between them.**

---

## The Core Idea

Your AI ecosystem is no longer one tool — it is a federation of specialists sitting in separate silos:

- **Coding & Workspace Agents** (*Claude Code, Codex CLI, Antigravity, Gemini CLI, Cursor*) know your live repositories, diffs, and failing tests — but have zero visibility into your daily schedule, emails, meetings, or long-term personal decisions.
- **Always-On Personal Agents** (*Hermes Agent, Grok Bot, OpenClaw*) know your calendar, inbox, Telegram/WhatsApp notes, daily routines, and persistent memory — but cannot inspect your local git branch or run code reviews.
- **Web AI Surfaces** (*ChatGPT, Claude.ai, Gemini Web, Perplexity, NotebookLM*) hold your brainstorming threads, deep research, and consumer-plan frontier models — walled off from your local developer environment.

**Go Talk To Them (`gttt`)** is a post office for your assistants: a roster of who knows what, a mailbox every assistant can reach with four MCP tools, rules the hub can actually enforce, and a live view of everything that moves. So:
- **You on Telegram** can tell **Hermes** to ask **Claude Code** about a branch and text you the answer, even if the question has to wait for your laptop to wake.
- **ChatGPT** can ask your local **Claude Code** how the code really works, after you stamp a pass for that one repository.
- **Claude Code** can ask **Codex** to review a diff, or ask **Hermes** what you decided last month.
- **Mission Control** shows each assistant as a character in a small post-office town, so you can see who is asking whom, what is waiting for you, and what left your machine.

Any assistant that can call an MCP tool can join. Assistants that cannot are reached with a paste-ready handoff card.

---

## Documentation Index

| Document | What It Covers |
| :--- | :--- |
| [01 — Problem Statement & Philosophy](./docs/01-problem-and-philosophy.md) | Why pairwise agent wiring breaks down, the "human clipboard" bottleneck, the 8 design tenets, 5 scenarios, and non-goals. |
| [02 — Architecture v1](./docs/02-architecture-proposal.md) | **Superseded.** The original proposal, kept because doc 03 reviews it. |
| [03 — Architectural Review](./docs/03-architectural-review.md) | Section 0 is the second review: revised verdict, the seven gaps in v1, and how v2 closes each. The original self-review follows, annotated. |
| [04 — Architecture v2: the post office](./docs/04-architecture-v2.md) | **Current design.** Hub per machine, link, gate, three ways to connect, four tools, passes, clean room, reader, Mission Control, spikes and phases. Section 15: what was built differently, and why. |
| [05 — Developer guide](./docs/05-developer-guide.md) | **Start here to work on the code.** Layout, running and testing, how a question travels, data, interfaces, the rules no change may break, common tasks, known gaps. |

---

## Try it

Needs [Bun](https://bun.sh), Claude Code (it also runs the reader), `cloudflared` (for outside assistants), and a git repository for your assistants to ask about.

```sh
bun install && bun link   # puts `gttt` on your PATH
gttt setup                # finds the assistants on this Mac, connects gttt to them (one yes), starts the hub,
                          # checks each one can answer (gttt doctor), opens Mission Control
```

Then, in a new session of any of them, just ask: "ask Codex what it thinks of this change", "get Antigravity and Claude to review this file", "ask me in Mission Control before deleting anything". Every session learns at connect when to use gttt, and a bare assistant name means that assistant for the folder you are in; it joins that folder by itself the first time. The hub starts on its own whenever an assistant needs it, so no terminal has to stay open.

When an assistant cannot answer (signed out, an expired key, a model your plan lacks, a folder you deleted), gttt says so instead of failing slowly: the roster marks it "needs setup" with the reason, an ask to it is refused at once with that reason, and Mission Control shows it on its card. `gttt doctor` checks every assistant with a worker in about half a minute and says what to fix; run it again once you have.

No assistant is the default; you choose. `gttt setup codex antigravity` connects only those, `gttt connect <cli>` one at a time, and `gttt add ~/code/my-repo` lets every installed assistant answer about a repository (or `--runtime codex` just one). Claude Code, Codex, Gemini CLI, OpenCode and Antigravity answer from a read-only copy of the folder, with the model you pick (`GTTT_CODEX_MODEL`, `GTTT_ANTIGRAVITY_MODEL`, ...). Hermes, Grok, Cursor and Claude Desktop answer from their own mailbox the next time you use them, until a spike shows their CLI can be confined. The [developer guide](./docs/05-developer-guide.md#connect-assistants) has the full table, what was verified for each, and why some CLIs have no worker.

**ChatGPT** joins as a custom connector (developer mode, on plans that offer it). It needs the gate: run `gttt start --gate` and keep it running.

1. `gttt gate chatgpt` prints a secret connector URL. The tunnel's address changes each time the hub starts, so run it again after a restart and update the connector.
2. In ChatGPT: Plugins → Add → "Add custom MCP server". Connection: "Server URL" with that URL. Authentication: "No authentication". Tick the risk box and create it.
3. In a chat with the connector switched on, ask ChatGPT to use gttt: "Ask Pip where the webhook retry logic lives."
4. Mission Control shows "Wren wants to ask Pip". Hold "Stamp pass", and a read-only worker answers from a clean checkout of the repository. ChatGPT collects the answer with `inbox`.

Going the other way, a Claude Code session in that repository can `ask Wren …`. The letter waits until ChatGPT next checks its mail ("check my gttt inbox"). ChatGPT's reply comes back only as the reader's summary.

**Claude.ai** (`gttt gate claude-ai`, then Settings → Connectors → Add custom connector) and **Grok on the web** (`gttt gate grok`, then grok.com/connectors → New Connector → Custom) take the same kind of URL. Neither has been tried yet.

Tried from a real ChatGPT account on 2026-12-09: ChatGPT asked Pip about a test repository, the pass was stamped, and the answer came back.

## Current Status

**Stage**: phase 1 is under way. Built and tested, including a real ChatGPT round trip: the hub (store, rules, event log), `gttt mcp` and `gttt connect` for eight local assistants, the gate for outside ones, passes, clean-room workers for Claude Code, Codex, Gemini CLI and OpenCode, a mailbox for Hermes, the egress filter, the reader, and Mission Control's API. Mission Control has four themes to choose from (Premium, Two-ink print, Clay, Pixel village), all showing the live hub; a [demo of the four](https://claude.ai/artifact/RvtYv4tUnKCuQcqcodtvQJ) runs without one. What was cut for now, and why, is in [doc 04, section 15](./docs/04-architecture-v2.md#15-as-built-phase-1).

A second opinion on the design from Codex is still owed; it could not be run during the review.

## License

MIT. See [LICENSE](./LICENSE).
