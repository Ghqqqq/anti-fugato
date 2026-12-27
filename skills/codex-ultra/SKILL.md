---
name: codex-ultra
description: Coordinate parallel reading, competing designs, disjoint implementation, cross-review and adversarial verification using Fugato Ultra.
---

## Ultra

1. List areas, dependencies, owners and acceptance checks. Choose `quick` for a small blast radius or `thorough` for shared interfaces and high-risk work. Treat `maxWorkers` as a cap across all families, including native agents and waiting jobs. Queue work when the cap is reached. Every area still gets coverage.
2. Send independent readers distinct questions about interfaces, behavior and tests. Reconcile contradictions. Where design matters, collect independent proposals and have judges apply the same criteria. Freeze the shared contract before dependent edits.
3. Assign one writer per disjoint area. Use explicitly prepared separate worktrees when changes overlap. Never commit, reset, delete or overwrite the user's uncommitted changes as part of isolation. As results return, accept each dependency before starting downstream work. Keep unrelated work moving.
4. Build an area by review-lens matrix covering correctness, boundaries, cost and regressions. Supply reviewers the exact change and evidence requirements without the author's summary. Keep a ledger of addressed, refuted and unresolved findings. Return confirmed defects to their owner on the same thread, then rerun the affected reviews.
5. After one failed live fix or unexplained behavior, pause sequential guesses. Commission at least two independent hypotheses and a separate live diagnostic when allowed. Use discriminating observations to select the next change. Document access gaps. Keep the two-rework limit per deliverable.
6. Read the integrated diff and run integration checks after the last change. Identify backend, decisive evidence, uncovered cells and residual risks. Stop redundant workers through `codex_cancel`.

## Host and dispatch

Antigravity chairs. The default external backend is `codex` via app-server. Use `backend="claude"` for Claude Code print mode. Gemini is native to Antigravity. Prefer `codex-worker` or `claude-worker` for native isolation and relay, or use `codex_start` directly for a bound seat or a single job. A separate branch workspace protects overlapping writers. Native Codex review is also available with `mode="native"` and no focus. Example seat map: `{"conjecturer":"antigravity","critic":"claude","improver":"codex"}`.

- Use `codex_mode(action="status")` for a saved preference. Apply `on` or `off` only when requested. Keep one-shot choices local to the task. Persist `mode` and any requested Ultra depth and worker limit or Duel rounds with `action="on"`. Control-only requests start no work.
- Record `codex_journal(action="add", type="goal", mode="ultra", title=shortGoal, criteria=count, body=numberedChecks)`. Use short non-sensitive labels for the journal and every job's `title`. Herdr and the phone display these labels.
- Call `codex_start` with `backend`, absolute `cwd`, `title`, `role` and a self-contained `prompt`. Workers receive their own brief, not the chair's chat. Include context, ownership, exclusions and verifiable checks. Use `scan`, `investigate`, `review` or `verify` for inspection. Claude's read-only profile excludes shell and write tools. Claude's workspace-write profile offers confined workspace tools and CLI-managed Bash permissions. Neither profile creates an OS sandbox.
- Save the returned job ID. Wait with `codex_wait` in bounded intervals. For `needs_answer` inspect the exact question and send `codex_answer` with its job ID and current question ID. For action approvals review the complete operation, scope and user authorization. Use an offered answer or `Deny: <reason>`. Never broaden permissions to get past a denial.
- Use `codex_steer` only on running jobs, then check receipt and delivery. Claude reads queued stream messages. Gemini picks up notes at its next bridge response or eligible denial recovery. Inspect unconfirmed steering before resending. Use `codex_continue` for a completed thread and `codex_cancel` to stop it. Keep provider and tool profile fixed.
- Read `codex_status(jobId=..., includeDetails=true)`. Compare observed commands, actual files and independent checks with the criteria. An omitted exit code remains unknown. Record `type="verdict"` with `jobIds` and `verdict="accepted"`, `"rework"` or `"reassigned"`. Mark the final journal entry `closed="passed"`, `"blocked"` or `"abandoned"` only after the entire run ends.
