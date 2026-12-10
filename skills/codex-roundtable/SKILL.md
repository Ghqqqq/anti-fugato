---
name: codex-roundtable
description: Chair a structured cross-model Roundtable (圆桌会议) with persistent epistemic personas (conjecturer, critic, steward, improver, integrator, calibrator) sharing a public threaded forum with sealed opening round. Supports mixing OpenAI Codex workers and Antigravity Gemini subagents in the exact same room, monitored live in Codex Live.
---

# Anti-Fugato Roundtable Workflow

Use **Roundtable** for open-ended architecture decisions, hard root-cause investigations, or design explorations where multiple independent perspectives and genuine falsification beat a single thread.

## Seated Personas & Intensities

| Intensity | Seats | Best for |
| --- | --- | --- |
| `light` | `improver`, `critic` (2) | Quick hypothesis + targeted counter-check |
| `standard` *(default)* | `conjecturer`, `critic`, `improver` (3) | Balanced exploration, critique, and delivery |
| `deep` | `conjecturer`, `critic`, `improver`, `integrator`, `steward` (5) | High-stakes designs or thorny multi-subsystem bugs |
| `full` | All 6 (adds `calibrator`) | Complex research & long-horizon architecture |

## Chair Procedure

1. **Open the Room & Live Pane**
   - Call `forum_start({ goal, title, cwd, intensity, roles?, seats? })`.
   - Use `seats` to mix backends freely (e.g. `{ conjecturer: "antigravity", critic: "codex", improver: "codex" }`).
   - Call `codex_open_live({ focusRoomId: roomId })` so the user can watch both the shared timeline and the threaded forum live in the side pane.

2. **Sealed Opening Round (Parallel & Independent)**
   - State the goal, constraints, and acceptance criteria clearly — hold back strong personal technical preferences until members post their independent first records.
   - Dispatch all seats in parallel:
     - **Codex seats**: call `codex_start` (or `invoke_subagent("codex-worker", ...)`) with `roundtableRoomId: roomId` and `roundtableMember: "<seat>"`. Codex automatically receives `forum_read` and `forum_post` via the parent bridge.
     - **Antigravity (Gemini) seats**: dispatch `invoke_subagent(TypeName: "research" | "self", ...)` instructing the subagent to call `forum_read(roomId, asMember="<seat>")` and `forum_post(roomId, asMember="<seat>", ...)`!
   - Peer posts remain **sealed** for each member until that member posts their own `first record` (`initial: true`).

3. **Threaded Exchange & Verification**
   - Read the forum as Chair (`forum_read({ roomId })`) once first records land.
   - Direct follow-ups via `codex_continue` / `send_message` so members engage with rival hypotheses, run discriminating experiments (`finding`), and deliver concrete `candidate` posts with checkable `refs` (`file:line`, commit, branch).
   - Ensure any finalist `candidate` receives an independent `finding` check from a **non-author** seat (especially `critic` or `steward`).

4. **Close by Evidence-Based Decision**
   - Verify the winning candidate's evidence (`commandsRan` + actual diff).
   - Call `forum_close({ roomId, decisionTitle, decisionBody, refs })` recording the accepted candidate, supporting evidence, rejected alternatives, and any remaining dissent.
   - Optionally mirror the final decision into `codex_journal`.
