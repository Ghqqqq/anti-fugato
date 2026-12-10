---
name: codex-pair
description: Pair with a single bounded OpenAI Codex worker on one persistent thread. Antigravity scopes the task and acceptance criteria, Codex implements and tests, and Antigravity verifies the actual diff and command evidence before accepting (up to 2 rework rounds).
---

# Codex Pair Workflow

Use **Codex Pair** when a task is well-bounded and best handled end-to-end by one dedicated Codex worker on a single persistent thread, with Antigravity acting as architect and evidence-based reviewer.

## Procedure

1. **Scope & Set Criteria First**
   - Inspect only the minimal files needed to define exact scope, owned paths, non-goals, and concrete acceptance criteria (which tests/builds must pass).
   - Optionally record the goal and criteria in `codex_journal(action="add", type="goal", ...)` if the task spans multiple turns.

2. **Dispatch One Codex Worker**
   - Preferred (native-subagent feel):
     `invoke_subagent(TypeName: "codex-worker", Role: "Codex Pair Executor", Model: "flash_lite", Workspace: "inherit", Prompt: "CODEX: --role implement --sandbox workspace-write\n<bounded brief with context, owned files, acceptance criteria, and checks to run>")`
   - Or direct MCP: `codex_start(role="implement", sandbox="workspace-write", prompt="...", waitSec=45)` followed by `codex_wait`.
   - For tough bugs or high-stakes changes, use `--role debug` or `--role high-stakes` (`gpt-6.2-astra` / `xhigh`).

3. **Collaborate Mid-Turn**
   - If Codex pauses with `needs_answer`, answer decisively via `send_message` (or `codex_answer` with the exact `questionId`) — Codex resumes the exact same turn.
   - If you spot a requirement nuance while Codex is still running, steer it via `send_message` or `codex_steer` without killing the thread.

4. **Evidence-Based Acceptance (Up to 2 Rework Rounds)**
   - Inspect `evidence.touchedFiles` and `evidence.commandsRan` (verify actual exit codes, not just Codex's prose).
   - Read the actual changed lines (`git diff` or `read_file`) and rerun critical tests yourself.
   - If criteria are not met, send concise, specific rework feedback on the **same thread** (`send_message` to the same `codex-worker` or `codex_continue`).
   - Record final verdict (`accepted` / `reworked` / `rejected`) in `codex_journal` if tracked, then summarize verified outcomes to the user.
