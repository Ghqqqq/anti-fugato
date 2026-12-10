# Anti-Fugato · Codex Orchestration Rules

You have access to **OpenAI Codex** workers through the `anti-fugato` plugin (MCP server tools + `codex-worker` subagent + Codex Live side pane).

## How to Dispatch Codex Naturally (Native-Subagent Ergonomics)

- **Parallel work, isolated workspaces, or multi-turn collaboration**:
  Dispatch `invoke_subagent(TypeName: "codex-worker", Role: "<short role>", Prompt: "CODEX: ...\n<CODEX_BRIEF>\n...\n</CODEX_BRIEF>", Model: "flash", Workspace: "share" | "branch" | "inherit")`.
  - Pass an optional first line `CODEX: --role <role> --sandbox <mode> --model <id> --effort <level>` to steer Codex dispatch settings.
  - Communicate with a running or idle `codex-worker` via `send_message` (answer `ask_parent` questions, steer mid-turn, or send rework follow-ups on the exact same Codex thread).
  - Use `Workspace: "share"` or `"branch"` whenever multiple Codex workers edit code concurrently so they never overwrite each other's changes.
- **Quick single-shot calls, live steering, reviews, roundtable forums, or opening the live monitor**:
  Call the `anti-fugato` MCP tools directly (`codex_start`, `codex_wait`, `codex_continue`, `codex_steer`, `codex_answer`, `codex_review`, `codex_status`, `codex_cancel`, `codex_models`, `codex_journal`, `forum_start`, `forum_read`, `forum_post`, `forum_close`, `codex_open_live`).
  - Call `codex_open_live` when starting multi-worker, roundtable, or long-running Codex tasks if the user wants real-time visibility in the side pane.

## Evidence Over Claims (Non-Negotiable Acceptance Rule)

- Codex reports separate **Observed Evidence** (`evidence.commandsRan` and `evidence.touchedFiles`, captured directly from Codex `app-server` events) from **Codex Report** (what the model claims).
- **Never trust a model claim without evidence.** Before accepting any Codex code change:
  1. Check `evidence.commandsRan` (actual commands and exit codes — zero commands means nothing was verified).
  2. Inspect the actual diff / `evidence.touchedFiles` yourself.
  3. Rerun critical tests or checks yourself if high-risk or if evidence is incomplete.
- Use `sandbox: "read-only"` (or roles `scan`, `investigate`, `review`, `verify`, `architect`, `judge`) for all read-only analysis and reviews.
