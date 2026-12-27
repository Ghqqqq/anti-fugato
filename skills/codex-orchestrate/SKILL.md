---
name: codex-orchestrate
description: Choose a Fugato workflow, inspect model routing and manage live external workers, steering, cancellation and handoff.
---

## Routing and recovery

For a question about availability call `codex_models` for the requested backend. CLI aliases do not establish account access. Test a small read-only assignment only when execution is wanted. Report missing executables, login failures and unsupported settings separately.

Use Pair for one owned change, Duel for a contested claim, Ultra for parallel areas and Roundtable for open exploration. Use Review for a read-only diff. Read the matching sibling skill before dispatch. Preserve an explicitly requested workflow.

Use `codex_status` to discover current jobs, then inspect by exact job ID. In an MCP Apps host open `codex_open_live` with a focused job or room. A terminal can use the same structured status and wait tools. A worker owned by another live client must be steered or cancelled from that client. If an owner died, inspect partial edits and recorded evidence before resuming. Finish or explicitly hand off each outstanding worker.

## Host and dispatch

Antigravity chairs. The default external backend is `codex` via app-server. Use `backend="claude"` for Claude Code print mode. Gemini is native to Antigravity. Prefer `codex-worker` or `claude-worker` for native isolation and relay, or use `codex_start` directly for a bound seat or a single job. A separate branch workspace protects overlapping writers. Native Codex review is also available with `mode="native"` and no focus. Example seat map: `{"conjecturer":"antigravity","critic":"claude","improver":"codex"}`.

- Use `codex_mode(action="status")` for a saved preference. Apply `on` or `off` only when requested. Keep one-shot choices local to the task. Persist `mode` and any requested Ultra depth and worker limit or Duel rounds with `action="on"`. Control-only requests start no work.
- Record `codex_journal(action="add", type="goal", mode=selectedWorkflow, title=shortGoal, criteria=count, body=numberedChecks)`. Use short non-sensitive labels for the journal and every job's `title`. Herdr and the phone display these labels.
- Call `codex_start` with `backend`, absolute `cwd`, `title`, `role` and a self-contained `prompt`. Workers receive their own brief, not the chair's chat. Include context, ownership, exclusions and verifiable checks. Use `scan`, `investigate`, `review` or `verify` for inspection. Claude's read-only profile excludes shell and write tools. Claude's workspace-write profile offers confined workspace tools and CLI-managed Bash permissions. Neither profile creates an OS sandbox.
- Save the returned job ID. Wait with `codex_wait` in bounded intervals. For `needs_answer` inspect the exact question and send `codex_answer` with its job ID and current question ID. For action approvals review the complete operation, scope and user authorization. Use an offered answer or `Deny: <reason>`. Never broaden permissions to get past a denial.
- Use `codex_steer` only on running jobs, then check receipt and delivery. Claude reads queued stream messages. Gemini picks up notes at its next bridge response or eligible denial recovery. Inspect unconfirmed steering before resending. Use `codex_continue` for a completed thread and `codex_cancel` to stop it. Keep provider and tool profile fixed.
- Read `codex_status(jobId=..., includeDetails=true)`. Compare observed commands, actual files and independent checks with the criteria. An omitted exit code remains unknown. Record `type="verdict"` with `jobIds` and `verdict="accepted"`, `"rework"` or `"reassigned"`. Mark the final journal entry `closed="passed"`, `"blocked"` or `"abandoned"` only after the entire run ends.
