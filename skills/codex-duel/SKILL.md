---
name: codex-duel
description: Run a two-party builder and breaker exchange or a blind design comparison. The host arbitrates on evidence.
---

## Duel

Use two independent parties. Only the chair relays messages, selects a winner and records verdicts. Prefer different model families. If a requested party is unavailable, report that gap. Do not silently replace it. Keep both handles and a maximum of three rounds including the initial exchange.

- For implementation, put one builder in charge of the changed paths. Give the breaker read-only access to the exact diff or independently pinned artifact, environment and numbered criteria. Withhold the builder's opinion. Request concrete failures, file locations and discriminating checks.
- For designs, collect two independent drafts before revealing either one. Use identical evidence requirements. Exchange anonymized drafts, ask each side for a falsifiable objection and its strongest concession, then compare the results on the original criteria.
- Track each finding by ID with reproduction, response, disposition and the revision reviewed. Resolve disagreement by reproducing it. A changed candidate needs another inspection. A participant cannot certify its own result.
- Close when decisive criteria pass or the round budget is exhausted. Record remaining disagreement and test gaps. A failed live fix calls for independent diagnosis before another change. Recommend Ultra if that work would exceed the two participants.

## Host and dispatch

Antigravity chairs. The default external backend is `codex` via app-server. Use `backend="claude"` for Claude Code print mode. Gemini is native to Antigravity. Prefer `codex-worker` or `claude-worker` for native isolation and relay, or use `codex_start` directly for a bound seat or a single job. A separate branch workspace protects overlapping writers. Native Codex review is also available with `mode="native"` and no focus. Example seat map: `{"conjecturer":"antigravity","critic":"claude","improver":"codex"}`.

- Use `codex_mode(action="status")` for a saved preference. Apply `on` or `off` only when requested. Keep one-shot choices local to the task. Persist `mode` and any requested Ultra depth and worker limit or Duel rounds with `action="on"`. Control-only requests start no work.
- Record `codex_journal(action="add", type="goal", mode="duel", title=shortGoal, criteria=count, body=numberedChecks)`. Use short non-sensitive labels for the journal and every job's `title`. Herdr and the phone display these labels.
- Call `codex_start` with `backend`, absolute `cwd`, `title`, `role` and a self-contained `prompt`. Workers receive their own brief, not the chair's chat. Include context, ownership, exclusions and verifiable checks. Use `scan`, `investigate`, `review` or `verify` for inspection. Claude's read-only profile excludes shell and write tools. Claude's workspace-write profile offers confined workspace tools and CLI-managed Bash permissions. Neither profile creates an OS sandbox.
- Save the returned job ID. Wait with `codex_wait` in bounded intervals. For `needs_answer` inspect the exact question and send `codex_answer` with its job ID and current question ID. For action approvals review the complete operation, scope and user authorization. Use an offered answer or `Deny: <reason>`. Never broaden permissions to get past a denial.
- Use `codex_steer` only on running jobs, then check receipt and delivery. Claude reads queued stream messages. Gemini picks up notes at its next bridge response or eligible denial recovery. Inspect unconfirmed steering before resending. Use `codex_continue` for a completed thread and `codex_cancel` to stop it. Keep provider and tool profile fixed.
- Read `codex_status(jobId=..., includeDetails=true)`. Compare observed commands, actual files and independent checks with the criteria. An omitted exit code remains unknown. Record `type="verdict"` with `jobIds` and `verdict="accepted"`, `"rework"` or `"reassigned"`. Mark the final journal entry `closed="passed"`, `"blocked"` or `"abandoned"` only after the entire run ends.
