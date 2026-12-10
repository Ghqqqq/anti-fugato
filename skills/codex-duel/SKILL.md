---
name: codex-duel
description: Run a structured cross-model Duel between OpenAI Codex and an Antigravity (Gemini) native subagent, with Antigravity main agent acting as neutral relay and evidence-based judge (up to 3 rounds).
---

# Codex vs Antigravity Duel

Use **Codex Duel** for high-stakes changes, tricky bug fixes, or contested architecture decisions where a single model's blind spots could be costly.

## Core Principles

- **No self-acceptance**: Neither side approves its own code or proposal.
- **Mediated relay**: The Builder and Breaker never talk directly — you (the main Antigravity agent) relay specific evidence and findings between them.
- **Bounded to 3 rounds**: Converge on evidence, not endless debate.

## Variant A: Code / Bug-Fix Duel (Builder vs Breaker)

1. **Round 1 — Build**:
   - Dispatch `codex-worker` (`CODEX: --role debug --sandbox workspace-write` or `--role implement`) with clear acceptance criteria to implement and test the change.
   - Verify `evidence.commandsRan` and inspect the diff.
2. **Round 1 — Break**:
   - Dispatch an Antigravity native subagent (`invoke_subagent(TypeName: "research", Role: "Adversarial Breaker", ...)`) — or flip roles so Antigravity builds and Codex (`--role verify --sandbox read-only`) breaks — giving it the diff, acceptance criteria, and explicit instructions to hunt for edge cases, regressions, race conditions, and missing tests.
3. **Rounds 2–3 — Rebuttal / Rework**:
   - Filter out false positives yourself, then relay every confirmed finding to the Builder on its existing thread (`send_message`).
   - Have the Builder fix or refute with concrete test evidence, then have the Breaker verify the updated diff.
4. **Judge & Record**:
   - Run the final test suite yourself, record the verdict in `codex_journal`, and report the converged result plus any unresolved tradeoffs.

## Variant B: Contested Design Duel (Blind Draft + Cross-Review)

1. **Blind Draft (Parallel)**:
   - Launch in parallel:
     - `codex-worker` (`CODEX: --role architect --sandbox read-only`) drafting Proposal A;
     - Antigravity native `research` subagent drafting Proposal B.
   - Neither sees the other's draft during Round 1 (prevents anchoring / sycophancy).
2. **Cross-Review**:
   - Swap anonymized proposals (Proposal A ↔ Proposal B) and ask each side to identify the strongest failure modes, hidden costs, and strengths of the rival design.
3. **Decide on Evidence**:
   - Synthesize the strongest design (or present the key tradeoff clearly to the user) and log the decision in `codex_journal`.
