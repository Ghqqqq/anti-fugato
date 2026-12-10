---
name: codex-review
description: Run a strictly read-only OpenAI Codex code review or adversarial design/risk review on uncommitted changes, a branch diff against main/base, or a specific commit.
---

# Codex Read-Only & Adversarial Review

Use **Codex Review** to get an independent, cross-model second opinion from OpenAI Codex without allowing any file edits.

## Modes

- **Adversarial Review (default & recommended for risky changes)**:
  Actively challenges hidden assumptions, race conditions, security/boundary flaws, error-path bugs, missing tests, and architectural tradeoffs.
- **Native Review (`mode: "native"`)**:
  Runs Codex CLI's built-in `review/start` reviewer over uncommitted changes, base branch diff, or commit.

## Procedure

1. **Dispatch Read-Only Review**
   - Call `codex_review` on the `anti-fugato` MCP server:
     - `cwd`: target Git repository path
     - `mode`: `"adversarial"` (default) or `"native"`
     - `scope`: `"auto"` (dirty tree if uncommitted edits exist, else branch vs base), `"working-tree"`, `"branch"`, or `"commit"`
     - `base`: optional base ref (e.g. `"main"`)
     - `focus`: optional specific concerns (e.g. `"check concurrency, auth checks, and rollback safety"`)
     - `waitSec`: `60`
   - If `status === "running"`, follow up with `codex_wait(jobId, timeoutSec=60)`.
   - Optionally call `codex_open_live` so the user can watch the review live in the side pane.

2. **Verify Findings Before Reporting**
   - Never blindly parrot reviewer claims. Open the cited `file:line` locations yourself to confirm each finding is real and not a false positive.
   - Group confirmed findings by severity (`High` / `Medium` / `Low`) with concrete reproduction paths and fixes, and separate confirmed bugs from optional design tradeoffs.
   - If the user wants follow-up interrogation of a finding, use `codex_continue(jobId, prompt="...")` on the same read-only thread.
