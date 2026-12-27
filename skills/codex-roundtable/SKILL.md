---
name: codex-roundtable
description: Chair a sealed cross-model roundtable with up to six personas, threaded challenges and a reviewed final candidate.
---

## Roundtable

Use `forum_start` with a goal, constraints, numbered criteria, cwd and explicit seat map. Choose `light` (improver, critic), `standard` (conjecturer, critic, improver), `deep` (adds integrator and steward), `full` (adds calibrator), or a unique subset in `roles`. Keep at least two seats for a reviewed selection. Use `codex_open_live(focusRoomId=roomId)` in an MCP Apps host.

- The conjecturer proposes testable explanations, the critic attacks assumptions, the steward reproduces evidence, the improver builds a bounded candidate, the integrator reconciles the best findings, and the calibrator states uncertainty and reopening conditions.
- Send every external seat the goal, ownership and criteria through `codex_start` with `roundtableRoomId` and `roundtableMember`. The stored seat selects the provider. Override its model and effort explicitly when needed. For a native seat, the host delegates with instructions to call `forum_read` and `forum_post` using that exact `asMember`. Never post a member's opinion as chair.
- Keep openings independent. Each member posts a first record before reading peers. The chair reads without `asMember`. Use `after` for incremental reads, `replyTo` for direct replies, and `thread` for a topic. External workers use the bound bridge with `reply_to`. Distinguish hypotheses, drafts and observed results in `label`.
- Send targeted follow-ups to the same workers. Require a member's `candidate` and another member's subsequent `finding` replying directly to that post. Independently verify the references. Call `forum_close` with `candidate` set to that sequence number and a `decisionBody` explaining evidence, tradeoffs and remaining dissent. If there is no reviewed winner, close without selecting one and record a blocked outcome.

## Host and dispatch

Antigravity chairs. The default external backend is `codex` via app-server. Use `backend="claude"` for Claude Code print mode. Gemini is native to Antigravity. Prefer `codex-worker` or `claude-worker` for native isolation and relay, or use `codex_start` directly for a bound seat or a single job. A separate branch workspace protects overlapping writers. Native Codex review is also available with `mode="native"` and no focus. Example seat map: `{"conjecturer":"antigravity","critic":"claude","improver":"codex"}`.

- Use `codex_mode(action="status")` for a saved preference. Apply `on` or `off` only when requested. Keep one-shot choices local to the task. Persist `mode` and any requested Ultra depth and worker limit or Duel rounds with `action="on"`. Control-only requests start no work.
- Record `codex_journal(action="add", type="goal", mode="roundtable", title=shortGoal, criteria=count, body=numberedChecks)`. Use short non-sensitive labels for the journal and every job's `title`. Herdr and the phone display these labels.
- Call `codex_start` with `backend`, absolute `cwd`, `title`, `role` and a self-contained `prompt`. Workers receive their own brief, not the chair's chat. Include context, ownership, exclusions and verifiable checks. Use `scan`, `investigate`, `review` or `verify` for inspection. Claude's read-only profile excludes shell and write tools. Claude's workspace-write profile offers confined workspace tools and CLI-managed Bash permissions. Neither profile creates an OS sandbox.
- Save the returned job ID. Wait with `codex_wait` in bounded intervals. For `needs_answer` inspect the exact question and send `codex_answer` with its job ID and current question ID. For action approvals review the complete operation, scope and user authorization. Use an offered answer or `Deny: <reason>`. Never broaden permissions to get past a denial.
- Use `codex_steer` only on running jobs, then check receipt and delivery. Claude reads queued stream messages. Gemini picks up notes at its next bridge response or eligible denial recovery. Inspect unconfirmed steering before resending. Use `codex_continue` for a completed thread and `codex_cancel` to stop it. Keep provider and tool profile fixed.
- Read `codex_status(jobId=..., includeDetails=true)`. Compare observed commands, actual files and independent checks with the criteria. An omitted exit code remains unknown. Record `type="verdict"` with `jobIds` and `verdict="accepted"`, `"rework"` or `"reassigned"`. Mark the final journal entry `closed="passed"`, `"blocked"` or `"abandoned"` only after the entire run ends.
