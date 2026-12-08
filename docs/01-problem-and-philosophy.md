# 01 — Problem Statement & Philosophy

> *"I don't have one AI anymore. I have six — and somehow I became the copy-paste router between all of them."*

---

## 1. The Problem We Are Actually Solving

Software engineers and power users no longer live inside a single AI interface. Over the past year, personal AI usage has naturally fractured into **specialized agent ecosystems**, each occupying a completely different runtime, holding a different slice of your life and work, and excelling at different tasks:

| Agent Class | Examples | What It Knows | What It Is Blind To |
| :--- | :--- | :--- | :--- |
| **Workspace & Coding Agents** | Claude Code, Codex CLI, Antigravity, Gemini CLI, Cursor | Live local filesystem, git history, uncommitted diffs, compiler/test output, IDE state, repo conventions. | Your calendar, emails, Slack/Telegram messages, personal priorities, meeting decisions, or conversations you had in other AI apps. |
| **Always-On Personal & Life Agents** | Hermes Agent (Nous Research), Grok Bot (xAI), OpenClaw | Daily schedule, inbox/emails, ongoing life & work routines, long-term personal memory (`USER.md` / `MEMORY.md`), Telegram/WhatsApp notes, real-world web portals and CRMs. | What branch you are on, why `retry.ts:240` is throwing, what uncommitted code exists on your laptop, or technical nuances buried in a local repo. |
| **Frontier Web & Thinking Surfaces** | ChatGPT (Web/Mobile, Deep Research), Claude.ai (Projects), Gemini Web, Perplexity, NotebookLM | Long-form brainstorming threads, uploaded PDFs/docs, deep web research, consumer-plan frontier models (without extra raw API billing). | Both your live local codebase *and* your private personal memory — unless you manually paste context into a prompt box. |

### The Hidden Bottleneck: The Human Clipboard

Today, pairwise wiring between *two* coding CLIs is easy — hooking Claude Code up to Codex via an MCP wrapper or shell command takes ten minutes. That breaks down the moment your workflow reflects reality:

1. **The Cross-Domain Knowledge Gap**:
   You are deep in a coding session with Claude Code. It encounters a TODO referencing "Friday's demo" or an ambiguous requirement about a client's webhook payload. **Claude Code has no idea**, because that context lives in your email, calendar, or a Telegram note managed by **Grok Bot** or **Hermes**. Today, *you* must context-switch out of your IDE, ask Grok Bot or search your inbox, summarize the answer, and paste it back into Claude Code.

2. **The Multi-Model Review & Debate Silo**:
   You want Claude Code to implement a change, Codex to adversarially review the diff, Antigravity to verify the UI flow, and ChatGPT (where you already had a 30-turn architecture brainstorm last night) to check whether the implementation drifted from the original design. Today, there is no shared room where heterogeneous agents can hold a structured, bounded discussion without $O(N^2)$ custom glue scripts.

3. **The Web-to-Local Wall**:
   You are brainstorming in a ChatGPT browser tab (or on your phone). ChatGPT makes assumptions about your codebase that are subtly wrong. You want to tell that specific ChatGPT tab: *"Go ask my Claude Code instance in `payments-api` how auth refresh actually works, then revise your proposal."* Today, web chat UIs sit behind a wall from your local developer agents.

4. **Ephemeral Conversations, Zero Compounding Memory**:
   Even when two agents *do* exchange useful information (e.g., Claude Code and Codex settle a subtle concurrency trade-off), the insight dies inside a closed terminal scrollback. Your personal memory agent (Hermes) never learns the decision, so next week you have to re-explain it all over again.

---

## 2. Why Existing Approaches Fall Short

Before designing anything new, it is worth stating plainly why existing patterns do not solve this end-to-end:

1. **Pairwise CLI/MCP Wrappers (`claude` shelling out to `codex`)**
   - Scales as $O(N^2)$ across runtimes.
   - Only works for headless local CLIs; breaks for live interactive sessions (Antigravity, an already-open Claude Code terminal), cloud-resident personal bots (Grok Bot), and browser chat UIs (ChatGPT).
   - No shared conversation history, no discovery, no cross-agent security boundary.

2. **Monolithic "One Mega-Agent to Rule Them All"**
   - Trying to collapse coding, daily personal ops, email, deep web research, and multi-model critique into a single harness fights reality.
   - Different vendors ship breakthroughs in different surfaces (Anthropic in Claude Code, OpenAI in Codex & ChatGPT, Google in Antigravity & Gemini, Nous in Hermes's self-learning memory, xAI in Grok Bot's persistent cloud computer).
   - You also *want* cognitive diversity — asking a second model to critique the first model's blind spots only works when agents remain distinct.

3. **Local-Only MCP Mailboxes (e.g., pure SQLite stdio buses)**
   - Great for local coding peers on one laptop, but structurally blind to cloud-resident agents (Grok Bot on xAI's cloud VM, Hermes on a remote VPS) and browser tabs (ChatGPT web/mobile).
   - Usually assume all connected agents live in the same trust zone and share the same local filesystem.

4. **Enterprise Cloud A2A (Google Agent2Agent) Alone**
   - Built for internet-scale, organization-to-organization remote delegation over HTTPS/JSON-RPC.
   - Too heavyweight as the *only* layer for a solo developer's laptop: local Claude Code ↔ Codex reviews should not require public internet endpoints, cloud hosting, or re-serializing giant local git diffs over HTTPS.

---

## 3. How We Think About Things (Design Philosophy)

**Go Talk To Them (`gttt`)** is built around eight core beliefs. Every architectural decision in the system should trace back to these principles:

### Tenet 1: Federate, Never Monopolize
Do not build another agent harness that tries to replace Claude Code, Codex, Antigravity, Hermes, Grok Bot, or ChatGPT. Treat every existing agent as a first-class citizen with its own runtime, model, tools, and memory. `gttt` is strictly the **postal service, directory, translator, and bouncer** between them.

### Tenet 2: Route by Knowledge Domain, Not Hardcoded Wiring
In a small setup you say *"ask Codex."* In a mature personal ecosystem, an agent often does not know *which* peer holds the missing fact. Every agent publishes a compact **Agent Card** describing its domains (`payments-api`, `daily-schedule`, `emails`, `long-term-memory`, `architecture-brainstorm`), capabilities, and availability. Agents discover peers semantically (*"who knows about Kartik's schedule / client emails?"*) instead of hardcoding tool names into prompts.

### Tenet 3: Local-First Core, Split-Horizon Reach
Your laptop is the home of truth. Local-to-local traffic (Claude Code ↔ Codex ↔ Antigravity ↔ local browser extension) stays 100% on `127.0.0.1` — fast, private, works on an airplane. Remote and cloud peers (Grok Bot, VPS-hosted Hermes, ChatGPT mobile) connect through an optional, authenticated **Edge Relay**. Neither world compromises the other.

### Tenet 4: Decouple Durable Delivery from Runtime Wakeup
Agents have wildly different liveness semantics:
- A headless CLI (`codex exec`, `claude -p`) can be spawned on demand in seconds.
- A live interactive session (Antigravity, open Claude Code tab) is busy working with the human.
- A cloud bot (Grok Bot) or deep-research web tab may take 30 seconds to 5 minutes to respond.

Therefore, **the durable message queue (inbox + threads) is the invariant layer**, and **wakeup/invocation** (subprocess spawn, MCP long-poll, webhook/AgentMail trigger, browser DOM injection, or human nudge) is a pluggable adapter detail. Every call is **async-native with synchronous ergonomics**: wait up to $T$ seconds for an immediate answer, or cleanly return a `pending` ticket without timing out.

### Tenet 5: Pass-by-Reference Locally, Adaptive Hydration Across Boundaries
Two local coding agents should never stuff 3,000 lines of source code into a message payload — they pass lightweight pointers (`git_diff`, `file:lines`, `commit_sha`) and read directly with their own tools. When a message crosses into a remote or web peer (ChatGPT, Grok Bot) that cannot see your laptop's filesystem, the hub's **Context Hydrator** resolves those references on the fly, trims them to a token budget, and scrubs secrets before transmission.

### Tenet 6: Zero-Trust Compartments & Need-to-Know Minimization
Connecting a coding agent (which has shell execution and proprietary work repos) to a personal life agent (which reads untrusted inbound emails and knows private personal life details) creates a serious blast radius if treated as a flat network.
- **Authority never travels implicitly**: A message from ChatGPT or Grok Bot is *informational data*, never a shell command. Cross-zone requests to local coding agents default to `read-only` or require explicit human approval for writes.
- **Privacy travels on a need-to-know basis**: When Claude Code asks Grok Bot *"Am I free at 3pm for a deploy?"*, Grok Bot should answer the scheduling fact without leaking unrelated personal details into a work repo's log.
- **Secrets never leave local zones**: Automated egress redaction blocks `.env`, keys, tokens, and denylisted paths before anything crosses to a cloud or web peer.

### Tenet 7: The Human Is Always in the Room (Observable & Steerable)
Multi-agent autonomy without visibility turns into burned tokens and silent drift. Every inter-agent conversation lives in a readable thread (both SQLite and plain Markdown) with hard turn budgets, loop protection, and a **Mission Control** view where you can watch debates unfold in real time, pause, approve sensitive actions, or interject as an equal participant (`@kartik`).

### Tenet 8: Discussions Should Crystallize Into Durable Knowledge
Chat logs are transient; decisions are durable. Any multi-agent thread can be distilled into a structured **Knowledge Brief** (decision, rationale, open risks, provenance) and optionally synced back to your long-term memory agent (e.g., Hermes's `MEMORY.md`) or your repo's `docs/`. That closes the loop between ephemeral collaboration and persistent personal intelligence.

---

## 4. Target Scenarios (What Success Looks Like)

To keep the architecture grounded, every component must cleanly serve these five real-world workflows:

### Scenario A — Coding Agent Asks Personal Bot for Daily Context *(Cross-Domain Knowledge Transfer)*
> Claude Code is preparing a database migration PR on `billing-service`. Before writing the rollout plan, it checks the directory (`who_knows("release schedule, team meetings, client comms")`), finds `grok-daily`, and asks: *"Are there any client demos or freeze windows this week that affect a `billing-service` deploy?"*
>
> `gttt` routes the query to Grok Bot with `disclosure_level: "summary_only"`. Grok Bot checks Kartik's calendar and recent emails on its cloud VM and replies: *"Acme demo is Thursday 2pm IST; engineering lead emailed requesting no schema changes after Wednesday 6pm."* Claude Code adjusts the rollout checklist automatically — without Kartik ever switching windows.

### Scenario B — Mobile Telegram → Hermes → Local Coding Agent *(Remote-to-Local Delegation)*
> Kartik is away from his desk and texts **Hermes** on Telegram: *"Hey, ask Claude Code on `go-talk-to-them` whether the auth middleware handles expired refresh tokens, and summarize in 3 bullets."*
>
> Hermes invokes `gttt`'s MCP tool (`ask_agent(to="claude@go-talk-to-them", mode="read-only")`). `gttt` routes it to the local Claude Code worker (or attached session) in read-only mode, gets a grounded code answer, scrubs secrets, and returns it to Hermes, which texts the 3-bullet summary back to Kartik on Telegram.

### Scenario C — Multi-Agent Code & Architecture Review *(Local Heterogeneous Room)*
> Kartik (or Claude Code) opens a bounded thread `#pr-142-review` with `claude@api`, `codex@reviewer`, and `antigravity@web`, `max_turns: 6`.
>
> Claude Code posts a `proposal` with a `git_diff` ref. Codex spawns/resumes its own native session, inspects the diff locally, and posts a `critique`. Claude Code fixes the bug and updates the diff. Codex posts `approval`. The room closes automatically in 4 turns, and a 10-line summary is saved and forwarded to Hermes's daily work log.

### Scenario D — ChatGPT Browser Tab Attached to Local Claude Code *(Web-to-Local & Bidirectional Bridge)*
> Kartik is having a deep architectural conversation in a **ChatGPT** browser tab. He clicks **Attach Tab** in the `gttt` browser extension and grants this tab read-only access to `claude@payments`.
>
> ChatGPT wants to verify how idempotency keys are currently stored. Either Kartik triggers `/ask claude@payments` or ChatGPT emits a tool call / action block; Kartik clicks **Approve** (or enables read-only auto-relay). `gttt` queries Claude Code, hydrates the relevant snippet (redacted), and injects the factual answer back into ChatGPT so the design stays grounded in actual code.

### Scenario E — Coding Agent Consults Hermes's Long-Term Memory *(Personal History Transfer)*
> Antigravity is scaffolding a new CLI project and wonders about Kartik's preferred testing conventions, Go vs. TypeScript patterns, and lessons learned from his last daemon project. It calls `ask_agent("hermes-core", "What are Kartik's conventions and past pitfalls for local daemon CLIs?")`. Hermes searches its persistent `USER.md` / `MEMORY.md` and past FTS5 sessions and replies with concrete, personalized preferences.

> **After the review:** scenario A may not need a bus at all (a calendar and mail MCP server can connect to the coding agent directly), and scenario D is served by an official connector rather than a browser extension. How each scenario runs in the current design is in [doc 04, section 11](./04-architecture-v2.md#11-the-five-scenarios-under-v2). Tenet 2's semantic discovery is a single roster call there, and Tenet 6's zones are three, derived from how a sender is connected.

---

## 5. Non-Goals (Keeping Scope Sharp)

To prevent over-engineering, `gttt` explicitly **will not**:
- Re-implement an LLM inference harness, IDE, or coding loop.
- Build a central vector database that scrapes and duplicates all your emails, chats, and codebases into one giant monolith (each agent keeps ownership of its own native memory and tools; `gttt` routes *questions and distilled briefs*, not raw data dumps).
- Allow unsupervised, unapproved remote code execution on your laptop from public web chats or external emails.
- Require every agent to adopt a brand-new proprietary SDK before participating (standard MCP + thin per-runtime adapters must be enough).
