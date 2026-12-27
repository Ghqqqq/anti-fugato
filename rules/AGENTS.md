# Anti-Fugato

Antigravity chairs the work. Native Gemini agents, Codex app-server workers and Claude Code print workers can share one goal and one Roundtable.

## Dispatch

- Use `codex_start` on the `anti-fugato_codex` server with `backend="codex"` (default) or `backend="claude"`. Pass a short public `title`, a complete private `prompt`, an absolute `cwd`, and a role. Keep ownership and acceptance criteria explicit. Use `codex_models` with the same backend to check options.
- For native workspace isolation use `invoke_subagent` with `TypeName: "codex-worker"` or `TypeName: "claude-worker"`. Give concurrent writers separate branch workspaces when scopes overlap. Send a `CODEX:` or `CLAUDE:` header followed by the complete brief. The relay must pass through the worker's actual results.
- Use `scan`, `investigate`, `review`, `architect`, `verify` and `judge` for inspection. Claude read-only omits shell and writes. Its workspace-write tool profile adds confined edit and write tools and permission-mediated Bash. Treat these as CLI policies, never an OS sandbox.
- Use `codex-pair`, `codex-duel`, `codex-ultra` or `codex-roundtable` as requested. `codex_mode` saves an explicit session preference. Use `codex-review` for a read-only diff. Keep the exact worker backend and thread through follow-ups.
- Start `codex_journal` with a public short goal title, numbered criteria in the body, a criteria count and mode. Link verdicts to job IDs. Herdr shows the public title, activity, current question and latest verdict.

## In flight

`codex_wait` returns on completion or a question. Answer `needs_answer` through `codex_answer` with the exact job and question ID. For action approvals, inspect the operation and constraints before choosing a displayed option. Denials can include guidance. Use `codex_steer` mid-turn, `codex_continue` after a terminal report and `codex_cancel` to stop. Check steering delivery. Use `codex_open_live` for an interactive view or `codex_status` for a structured report.

## Acceptance

Read `evidence.commandsRan`, `evidence.touchedFiles` and the actual diff. Separate claims and observed results. Missing exit codes remain unknown. Independently rerun decisive checks, return failed criteria to the original owner, and record the verdict. Only the chair accepts. Require another member's finding on a Roundtable candidate before choosing it.
