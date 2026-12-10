---
name: codex-orchestrate
description: Orchestrate broad or open-ended engineering tasks by combining parallel Antigravity native subagents and OpenAI Codex workers with isolated workspaces, role routing, sealed-first-round exploration, and live monitoring.
---

# Codex + Antigravity Multi-Worker Orchestration

Combine **Antigravity native subagents** (`invoke_subagent` / `run_workflow`) with **OpenAI Codex workers** (`codex-worker` subagent / `anti-fugato` MCP tools) as one unified polyphonic team.

## Role Routing Guide

| Need | Recommended Worker | Isolation |
| --- | --- | --- |
| Fast repo exploration / research / broad reading | Antigravity `research` subagent or `codex-worker` (`--role scan` / `investigate`) | `inherit` (read-only) |
| Routine feature implementation & tests | `codex-worker` (`--role implement`) or Antigravity `self` subagent | `share` / `branch` (or disjoint paths) |
| Hard bugs / concurrency / subtle state machines | `codex-worker` (`--role debug`, `gpt-6.2-astra` / `xhigh`) | `share` / `branch` |
| Independent architecture / alternative design | Parallel Antigravity subagent + `codex-worker` (`--role architect`) | `inherit` (read-only) |
| Adversarial code review / verification | `codex_review(mode="adversarial")` or `codex-worker` (`--role verify`) | `inherit` (read-only) |

## Workflow

1. **Anchor the Run**:
   - Record the top-level goal and acceptance criteria via `codex_journal(action="add", type="goal", ...)`.
   - Call `codex_open_live()` if the user wants the live side pane open while parallel workers run.

2. **Fan Out Cleanly**:
   - For parallel read-only scouting or sealed first-round design/roundtable exploration: dispatch multiple workers in parallel (mixing Antigravity native subagents + `codex-worker`s with `Model: "flash_lite"`). Keep first-round perspectives independent before sharing findings.
   - For parallel code implementation: give each writer either an isolated Antigravity workspace (`Workspace: "share"` or `"branch"`) OR strictly disjoint file paths. Never let two writers edit the same file concurrently.

3. **Coordinate & Verify**:
   - Respond promptly to any `needs_answer` questions (`send_message` / `codex_answer`) and use `codex_steer` when requirements evolve mid-flight.
   - Integrate accepted changes, verify every worker's `evidence.commandsRan` + actual diffs, run final integration tests yourself, and record verdicts in `codex_journal`.
