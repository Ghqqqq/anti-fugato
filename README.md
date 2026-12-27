# Anti-Fugato

**Run Codex and Claude Code workers from Antigravity alongside native Gemini agents.**

Use `backend="claude"` on `codex_start`, `codex_review` or `codex_models`. Omitting the backend keeps the Codex route. Claude sessions run through `claude -p` with explicit session IDs and a private parent bridge. The new `claude-worker` relay supports the same native workspace workflow as `codex-worker`. Both use Fugato Live, the run journal and [Herdr Link's read-only crew view](docs/herdr.md).

![Three model families in the Fugato Live preview](docs/assets/triad.png)

<a href="#install">Install</a> · <a href="#quick-start">Quick start</a> · <a href="#fugato-live">Fugato Live</a> · <a href="#workflows">Workflows</a> · <a href="#tools">Tools</a> · <a href="#development">Development</a> · <a href="CHANGELOG.md">Changelog</a>

> Anti-Fugato is the Antigravity counterpart of [Fugato](https://github.com/Ghqqqq/fugato),
> which brings Codex and Gemini workers into Claude Code. It is early (0.x): the tool
> surface is stable enough to use daily, but expect changes between minor versions.

## Why

- **Evidence over claims.** Every report separates what the runtime *observed*
  (commands with exit codes, files with line counts, captured from
  execution events) from what the worker reports. Zero commands means nothing
  was verified, and the report says so.
- **Native ergonomics.** Dispatch a worker with Antigravity's own
  `invoke_subagent` and talk to it with `send_message`: answer its questions,
  steer it mid-turn, or send rework on the same worker session.
- **Questions instead of guesses.** Each worker gets an `ask_parent` tool. When it
  hits real ambiguity it pauses the turn, Antigravity (or you, from the pane)
  answers, and the same turn resumes.
- **Cross-model roundtables.** Codex, Claude and native Gemini workers share one forum
  with a sealed opening round, so each seat commits to a view before reading the
  others. Only the Chair records decisions.
- **Nothing to install beyond the plugin.** The MCP server and the pane ship
  pre-bundled in `server/dist/`, so a GitHub install works without `npm install`.

## Install

Requirements:

- Google Antigravity (app, IDE or the `agy` CLI)
- Node.js 18.18 or newer
- For Codex, the authenticated Codex CLI with `app-server` support
- For Claude, a signed-in Claude Code CLI supporting `--restricted` and stream JSON (tested on 2.1.354). Check `claude auth status`. Either external backend can run independently.

```bash
agy plugin install https://github.com/Ghqqqq/anti-fugato
```

Workers consume the selected provider’s usage. By default Anti-Fugato reuses your
existing Codex sign-in (`~/.codex`) and keeps its own jobs, roundtables and
journal in the plugin's data directory. Set `ANTI_FUGATO_CODEX_HOME` to give
workers a separate Codex home.

<details>
<summary>Install from a local checkout instead</summary>

```bash
git clone https://github.com/Ghqqqq/anti-fugato.git
cd anti-fugato
npm install
npm run verify
ln -s "$(pwd)" ~/.gemini/config/plugins/anti-fugato
```

Antigravity picks up `~/.gemini/config/plugins/anti-fugato` on the next start.
</details>

## Quick start

- “Ask Claude to review the parser changes. Keep it read-only.”
- “Have Claude and Codex compare implementations, with Gemini as chair.”
- “Use Ultra to split the change by independent area and verify the integrated result.”

Claude’s read-only profile omits shell and write tools. Its workspace-write profile adds Fugato's confined file operations and CLI-managed Bash permissions. These profiles do not provide OS-level isolation. A command result can omit the exit code. Review the recorded status, inspect the actual diff and rerun the important checks. A permission request must be answered by ID. When steering a Claude job, inspect delivery in the detailed status before resending.

Ask Antigravity in plain language. The bundled rules and skills tell it when to
reach for Codex.

- “Have Codex do an adversarial review of my uncommitted changes.”
- “Pair with Codex to fix the failing tests, and show me the command evidence.”
- “Start a roundtable with Codex and Gemini seats on whether we should move the cache to SQLite.”
- “Open Fugato Live.”

## Fugato Live

Fugato Live is an MCP App that opens in Antigravity's side pane (or as a full
tab). It polls the local server through app-only tools, so watching costs no
model tokens. It opens on the current conversation's workers and roundtables;
the switch at the top shows every conversation.

<table>
  <tr>
    <td width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/codex-live-overview-dark.png">
        <img src="docs/assets/codex-live-overview-light.png" alt="Overview list: a worker waiting for an answer at the top, two running workers with their current commands, an open roundtable with its latest decision, and a finished review">
      </picture>
    </td>
    <td width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/codex-live-question-dark.png">
        <img src="docs/assets/codex-live-question-light.png" alt="A worker paused on a question with three suggested answers as buttons and an answer box below">
      </picture>
    </td>
    <td width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/codex-live-roundtable-dark.png">
        <img src="docs/assets/codex-live-roundtable-light.png" alt="A roundtable with its latest decision pinned on top, filter chips by post kind, and threaded posts from Codex and Gemini seats">
      </picture>
    </td>
  </tr>
  <tr>
    <td><b>Overview.</b> Workers that need you come first, then running work, roundtables and recent results.</td>
    <td><b>Questions.</b> Answer with one click (or keys <kbd>1</kbd>–<kbd>9</kbd>); The worker resumes the same turn.</td>
    <td><b>Roundtables.</b> Latest decision on top, threads below, and a Chair composer for decisions.</td>
  </tr>
</table>

What you can do from the pane:

| Where | What |
| --- | --- |
| Worker · Activity | Follow messages, commands (expand for output), file edits (expand for the diff, or open the file) |
| Worker · Evidence | Every command with its exit code, every touched file with `+/-` counts, token usage, and the final report with Copy |
| Worker · Brief | The original assignment, model, sandbox, thread and working directory |
| Worker composer | Answer a pending question, steer a running turn, stop it, or follow up on a finished thread |
| Roundtable | Filter posts by kind, reply to a post, post as Chair (the first line becomes the headline), close the room |
| Journal | Goals, acceptance criteria and verdicts that survive context compaction |

Each worker appears as a seal with its initial. The ring shows its state: a
moving arc while it works, an amber ring when it waits for you, and a small badge
(done, failed or stopped) once it finishes. Roundtables use a square tile.

The pane takes its background, text colours and font from Antigravity's theme
(the MCP Apps design tokens), and mixes every hover, selection and border shade
from those, so it matches light, dark and custom themes. Narrow panes use a
list → detail flow (<kbd>Esc</kbd> goes back); from 720 px wide it switches to a
split view.

## Workflows

The bundled skills cover the common shapes of work:

| Skill | Use it for |
| --- | --- |
| `codex-pair` | One bounded Codex or Claude thread with up to two rework rounds |
| `codex-review` | Read-only native or adversarial review of the working tree or a branch diff |
| `codex-duel` | Builder vs breaker: a Codex worker and an Antigravity subagent, refereed by the main agent |
| `codex-roundtable` | A forum of up to six personas (`conjecturer`, `critic`, `improver`, `integrator`, `steward`, `calibrator`) mixing Claude, Codex and Gemini seats; intensities `light`, `standard`, `deep`, `full` |
| `codex-ultra` | Parallel investigation, independent design, disjoint edits and adversarial verification |
| `codex-orchestrate` | Route work, inspect the live state and recover interrupted tasks |

To dispatch via a relay use `codex-worker` or `claude-worker`. Use the corresponding `CODEX:` or `CLAUDE:` header.

```text
invoke_subagent(TypeName: "codex-worker", Workspace: "branch", Model: "flash",
  Prompt: "CODEX: --role implement --effort high\nFix the rounding bug in src/money/round.ts ...")
```

The first-line `CODEX:` header accepts `--role`, `--sandbox`, `--model`,
`--effort`, `--name` and `--cwd`. Roles map to model and effort presets
(`scan`, `implement`, `investigate`, `review`, `debug`, `architect`, `verify`,
`judge`, `visual`, `high-stakes`); see `codex_models` for the live list.

## Tools

The MCP server exposes these tools to the agent:

| Tool | Purpose |
| --- | --- |
| `codex_start` | Start a worker on a fresh thread (role preset, sandbox, optional `waitSec`, optional roundtable seat) |
| `codex_wait` | Wait for progress; returns at once on completion or a pending question |
| `codex_continue` | Follow up or request rework on the same thread |
| `codex_steer` | Add guidance to a running turn |
| `codex_answer` | Answer a pending `ask_parent` question |
| `codex_review` | Read-only `native` or `adversarial` review |
| `codex_status` | List this conversation's workers (`scope: "all"` for every conversation) or fetch one full evidence report |
| `codex_cancel` | Interrupt an active worker |
| `codex_models` | List Codex models or Claude aliases and role presets |
| `codex_mode` | Save, inspect or clear the chair’s workflow preference for this session |
| `codex_journal` | Record goals, criteria and verdicts that survive compaction |
| `forum_start` / `forum_read` / `forum_post` / `forum_close` | Run a roundtable |
| `codex_open_live` | Open or refresh Fugato Live |

A `PreInvocation` hook reminds the agent when a worker is waiting for an answer
or finished without its report being picked up.

## How it works

```text
Antigravity agent (Gemini)
 ├─ invoke_subagent("codex-worker") ── thin relay ──┐
 ├─ MCP tools: codex_*, forum_*, codex_open_live ───┤
 ├─ PreInvocation hook (pending questions, unread reports)
 └─ Fugato Live MCP App (ui://anti-fugato/live.html, app-only tools)
                                                    │
                                anti-fugato MCP server (server/dist/index.mjs)
                                 ├─ CodexRuntime ── JSON-RPC ── codex app-server
                                 ├─ Claude ── stream JSON ── claude -p
                                 ├─ ask_parent / forum bridge (authenticated local socket)
                                 ├─ ForumStore  ${PLUGIN_DATA}/roundtables/<room>/
                                 └─ StateStore  ${PLUGIN_DATA}/jobs, index.json, journal.json
```

Each Antigravity client (the app, an IDE window, the `agy` CLI) runs its own
server against the same data directory. Every job records the process that
drives it: other clients see its progress but leave answering, steering and
cancelling to its owner, and a job is only marked interrupted once its owning
process has exited.

Antigravity sends the calling conversation with every tool call, and the hook
receives it too. Jobs, roundtables and journal entries record the root
conversation, so Fugato Live, the hook's reminders and `codex_status` default to
the conversation you are in.

## Configuration

| Variable | Effect |
| --- | --- |
| `FUGATO_CLAUDE_BIN` | Absolute path to Claude Code |
| `FUGATO_CLAUDE_MODEL` / `FUGATO_CLAUDE_EFFORT` | Override the Claude role defaults |
| `ANTI_FUGATO_CODEX_BIN` | Path to the `codex` binary (default: resolved from `PATH`) |
| `ANTI_FUGATO_CODEX_HOME` | Separate `CODEX_HOME` for workers instead of `~/.codex` |
| `ANTI_FUGATO_DEFAULT_MODEL` / `ANTI_FUGATO_DEFAULT_EFFORT` | Model and effort for dispatches without a role |
| `ANTI_FUGATO_LIVE_HTML` | Serve a different Fugato Live HTML file (for UI work without rebuilding the server) |

## Development

```bash
npm install
npm run verify      # type-check the UI, build server/dist, run the tests
npm run preview     # build Fugato Live and a standalone preview page
npm run test:live   # end-to-end against your local codex app-server
agy plugin validate --strict .
```

`npm run preview` writes `server/ui/preview/dist/preview.html`, which hosts the
pane in a mock MCP Apps host with fixture data. Open it with
`?state=overview|workers|elsewhere|unscoped|ask|approval|running|done|failed|roundtable|journal|empty` and
`&theme=dark|light` to check every view without Antigravity or Codex.

`${PLUGIN_DATA}/diagnostics/host-metadata.json` records what the host sends
(MCP client info, tool-call metadata, hook payload fields and the pane's host
context). It keeps values only for known metadata fields (conversation ids,
event names, model, paths, locale, and the theme's design-token values); other
text is reduced to its length, prompt
and argument fields are omitted, and credential-like fields are redacted. Check
it when a feature depends on host behaviour.

Fugato Live lives in `server/ui/` (Preact, bundled with esbuild into one HTML
file). `server/dist/` is committed so GitHub installs work; rebuild it with
`npm run build` before committing.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
