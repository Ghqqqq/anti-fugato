# Anti-Fugato

**Native-subagent-grade OpenAI Codex orchestration, cross-model Roundtables (圆桌会议), evidence-first reporting, mid-turn Q&A/steering, and a zero-token Obsidian Score live side pane for Google Antigravity.**

Inspired by [Fugato](https://github.com/Ghqqqq/fugato) (which brings Codex & Gemini workers into Claude Code), **Anti-Fugato** reverses the host and strips away everything Antigravity already handles natively (multi-agent parallel execution, workspace isolation, reactive wakeup), focusing cleanly on what Antigravity actually needs:

- **Native-subagent ergonomics (`codex-worker`)**: Dispatch OpenAI Codex through Antigravity's own `invoke_subagent` (with `Workspace: "share"` / `"branch"` isolation) and converse over `send_message` (answer mid-turn questions, steer running turns, or send rework follow-ups on the exact same Codex thread).
- **Direct Codex `app-server` MCP Server**: Persistent JSON-RPC connection, automatic thread resumption (`codex_continue`), mid-turn `turn/steer` (`codex_steer`), and read-only native/adversarial reviews (`codex_review`).
- **Mid-turn `ask_parent` bridge**: Every Codex worker receives an injected `ask_parent` MCP tool backed by an authenticated local Unix-socket IPC channel. When Codex hits genuine ambiguity, it pauses in-turn, wakes Antigravity immediately, and resumes the exact same turn once answered.
- **Cross-Model Roundtables (`forum_*`)**: Chair structured epistemic forums (`conjecturer`, `critic`, `steward`, `improver`, `integrator`, `calibrator`) mixing OpenAI Codex workers and Antigravity Gemini subagents in the same room — enforcing a **sealed opening round** (`first record` before peer visibility unseals), nested reply threads, checkable `file:line` references, and Chair-only `decision` records.
- **Evidence over Claims (Report v2)**: Runtime-observed `evidence.commandsRan` (actual commands & exit codes) and `evidence.touchedFiles` are captured directly from Codex `app-server` notifications and strictly separated from Codex's self-reported prose.
- **Codex Live MCP App (`aux_pane` & `global`)**: Self-contained interactive side pane (zero model token cost, Obsidian Score dark & Paper Score light themes) featuring a collapsible shared polyphonic timeline (**Score**) for Roundtables & Workers, interactive seat measure grid with click-to-worker drill-down, threaded 2-line Roundtable forum index with clickable file refs, inline `ask_parent` answers, mid-turn steering, Chair decision composer, and Run Journal.
- **Zero-dependency install + isolated state**: Ships pre-bundled zero-dependency `server/dist/` artifacts so installing directly from GitHub works immediately without `npm install`. Reuses your local `codex` login (`~/.codex`) by default while keeping all Anti-Fugato state cleanly isolated in `${PLUGIN_DATA}` (override with `ANTI_FUGATO_CODEX_HOME`).

---

## Prerequisites

- **Google Antigravity** (App, CLI `agy`, or IDE)
- **Node.js** `>= 18.18.0`
- **OpenAI Codex CLI** (`codex`) with `app-server` support, signed in (`codex login status`)

## Install

### One-line install from GitHub (Recommended)

```bash
agy plugin install https://github.com/Ghqqqq/anti-fugato
```

No `npm install` or build step is required — the MCP server and Codex Live UI are pre-bundled under `server/dist/`.

### Local development install (symlink)

```bash
git clone https://github.com/Ghqqqq/anti-fugato.git
cd anti-fugato
npm install
npm run verify
ln -s "$(pwd)" ~/.gemini/config/plugins/anti-fugato
```

Antigravity discovers `~/.gemini/config/plugins/anti-fugato` automatically.

### Optional Environment Variables

- `ANTI_FUGATO_CODEX_BIN`: Custom path to the `codex` binary (default: auto-resolved `codex`).
- `ANTI_FUGATO_CODEX_HOME`: Optional isolated `CODEX_HOME` directory if you do not want to reuse `~/.codex`.
- `ANTI_FUGATO_DEFAULT_MODEL` / `ANTI_FUGATO_DEFAULT_EFFORT`: Override default roleless Codex model/effort.
- `ANTI_FUGATO_LIVE_HTML`: Point at a custom HTML file for fast UI iteration without rebuilding.

---

## Architecture

```text
Antigravity Main Agent (Gemini)
 ├── invoke_subagent("codex-worker", Workspace="share", Model="flash")
 │    └── Thin relay subagent -> send_message <-> anti-fugato MCP Server
 ├── Direct MCP tools (codex_*, forum_*, codex_open_live)
 ├── PreInvocation Hook (hooks/pre-invocation.mjs) -> alerts on pending Q&A / unreported endings
 └── MCP App Side Pane (ui://anti-fugato/live.html) -> zero-token Score + Roundtable + Worker Live UI
          │
          ▼
   anti-fugato MCP Server (server/dist/index.mjs)
    ├── CodexRuntime (JSON-RPC client <-> local `codex app-server`)
    ├── ForumStore (${PLUGIN_DATA}/roundtables/<roomId>/{room.json,events.jsonl})
    ├── Authenticated Unix-Socket IPC <-> parent-bridge-mcp.mjs (`ask_parent`, `forum_read`, `forum_post`)
    └── Atomic StateStore (${PLUGIN_DATA}/jobs, index.json, journal.json)
```

---

## Built-in Skills & MCP Tools

### Skills

- **`codex-pair`**: Bounded single-worker implementation + evidence-based acceptance (up to 2 rework rounds).
- **`codex-review`**: Strictly read-only native or adversarial code review (auto working-tree or branch diff).
- **`codex-duel`**: Cross-model Builder vs Breaker (Codex vs Antigravity native subagent) mediated by the main agent.
- **`codex-roundtable`**: Cross-model Roundtable with 6 epistemic personas, sealed opening round, and shared forum mixing Codex & Antigravity Gemini seats.
- **`codex-orchestrate`**: Parallel multi-worker orchestration combining Antigravity native subagents + `codex-worker`s.

### Model-Visible MCP Tools

| Tool | Purpose |
| --- | --- |
| `codex_start` | Start a bounded Codex worker (role presets, sandbox, optional `waitSec`, optional Roundtable seat binding) |
| `codex_wait` | Event-driven wait; wakes immediately on completion or `needs_answer` |
| `codex_continue` | Follow up or request rework on the exact same Codex thread |
| `codex_steer` | Inject mid-turn guidance (`turn/steer`) into a running turn |
| `codex_answer` | Answer a pending `ask_parent` question (`questionId`-pinned) |
| `codex_review` | Run read-only `adversarial` or `native` Codex code review |
| `codex_status` | List workers or fetch full Evidence-First Report v2 |
| `codex_cancel` | Gracefully interrupt (`turn/interrupt`) an active worker |
| `codex_models` | List live advertised Codex models and built-in role presets |
| `codex_journal` | Persist goals, acceptance criteria, and verdicts across compaction |
| `forum_start` | Open a Roundtable room with sealed opening round and persona roster |
| `forum_read` | Read Roundtable posts (enforces sealed visibility for members; full view for Chair) |
| `forum_post` | Post `idea`/`finding`/`question`/`request`/`intent`/`candidate`/`decision` entries |
| `forum_close` | Close a Roundtable room with an optional closing Chair decision |
| `codex_open_live` | Open / refresh the Codex Live MCP App side pane (Score + Roundtables + Workers + Journal) |

---

## Development & Verification

```bash
npm run verify      # Build Live UI + zero-dep server bundles + run all unit/integration tests
npm run test:live   # End-to-end test against local `codex app-server`
agy plugin validate --strict .
```

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
