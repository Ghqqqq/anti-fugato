---
name: codex-pair
description: Pair on one bounded task with a persistent external worker, verify the diff and request at most two rework rounds.
---

## Pair

1. Inspect enough of the workspace to name the deliverable, interfaces, exclusions and checks. State which files may change. If the request only needs investigation, use a read-only role.
2. Give one executor the full assignment on a fresh thread. Include the reproducer, relevant paths, current dirty state, expected result and an explicit stop condition. Keep one writer through integration. A requested independent verifier gets a separate read-only brief with the criteria and the actual result, without the author's conclusions.
3. Review the complete diff, run the decisive check and compare each criterion to observed facts. Return any failure with reproduction steps and a stable finding ID to this executor via `codex_continue`. Keep the original job ID and allow up to two rework rounds after the initial delivery.
4. If the scope expands to independent deliverables, explain the remaining gaps and suggest Ultra. If the disputed point needs contrasting hypotheses, suggest Duel. Leave mode changes to the user. Finish with the accepted evidence or explicitly blocked criteria.

## Host and dispatch

Antigravity chairs. The default external backend is `codex` via app-server. Use `backend="claude"` for Claude Code print mode. Gemini is native to Antigravity. Prefer `codex-worker` or `claude-worker` for native isolation and relay, or use `codex_start` directly for a bound seat or a single job. A separate branch workspace protects overlapping writers. Native Codex review is also available with `mode="native"` and no focus. Example seat map: `{"conjecturer":"antigravity","critic":"claude","improver":"codex"}`.

- Use `codex_mode(action="status")` for a saved preference. Apply `on` or `off` only when requested. Keep one-shot choices local to the task. Persist `mode` and any requested Ultra depth and worker limit or Duel rounds with `action="on"`. Control-only requests start no work.
- Record `codex_journal(action="add", type="goal", mode="pair", title=shortGoal, criteria=count, body=numberedChecks)`. Use short non-sensitive labels for the journal and every job's `title`. Herdr and the phone display these labels.
- Call `codex_start` with `backend`, absolute `cwd`, `title`, `role` and a self-contained `prompt`. Workers receive their own brief, not the chair's chat. Include context, ownership, exclusions and verifiable checks. Use `scan`, `investigate`, `review` or `verify` for inspection. Claude's read-only profile excludes shell and write tools. Claude's workspace-write profile offers confined workspace tools and CLI-managed Bash permissions. Neither profile creates an OS sandbox.
- Save the returned job ID. Wait with `codex_wait` in bounded intervals. For `needs_answer` inspect the exact question and send `codex_answer` with its job ID and current question ID. For action approvals review the complete operation, scope and user authorization. Use an offered answer or `Deny: <reason>`. Never broaden permissions to get past a denial.
- Use `codex_steer` only on running jobs, then check receipt and delivery. Claude reads queued stream messages. Gemini picks up notes at its next bridge response or eligible denial recovery. Inspect unconfirmed steering before resending. Use `codex_continue` for a completed thread and `codex_cancel` to stop it. Keep provider and tool profile fixed.
- Read `codex_status(jobId=..., includeDetails=true)`. Compare observed commands, actual files and independent checks with the criteria. An omitted exit code remains unknown. Record `type="verdict"` with `jobIds` and `verdict="accepted"`, `"rework"` or `"reassigned"`. Mark the final journal entry `closed="passed"`, `"blocked"` or `"abandoned"` only after the entire run ends.
