// Deterministic Codex Live states for the preview harness.
// Times are relative to the moment the preview loads so "elapsed" and "ago"
// labels look the way they would in a real session.

type Json = Record<string, any>;

const now = Date.now();
const ago = (sec: number) => new Date(now - sec * 1000).toISOString();

const CWD = "/Users/dev/projects/ledger";
const here = { id: "ledger", rootId: "ledger" };
const other = { id: "statements", rootId: "statements" };

let seq = 0;
const act = (sec: number, entry: Json) => ({ seq: ++seq, ts: ago(sec), ...entry });

const noether: Json = {
  id: "job-noether",
  conversation: here,
  conversationRoots: [here.rootId],
  workerName: "Noether",
  kind: "task",
  status: "running",
  role: "implement",
  model: "gpt-6.2-sol",
  effort: "high",
  sandbox: "workspace-write",
  cwd: CWD,
  threadId: "thr_01JX9NOETHER",
  turnCount: 1,
  prompt:
    "Fix the rounding bug in `src/money/round.ts` where half-cent values round away from zero for negative amounts.\n\nAcceptance:\n1. `roundHalfEven(-0.125)` returns `-0.12`.\n2. Existing tests in `tests/money.test.ts` still pass.\n3. Add a regression test.",
  startedAt: ago(214),
  updatedAt: ago(3),
  completedAt: null,
  commandsRan: [
    { command: "rg -n \"roundHalf\" src tests", cwd: CWD, exitCode: 0, status: "completed", durationMs: 140 },
    { command: "npm test -- tests/money.test.ts", cwd: CWD, exitCode: 1, status: "failed", durationMs: 4120, outputSnippet: "✖ rounds negative half-cents to even (2.1ms)\n  AssertionError: expected -0.13 to equal -0.12" }
  ],
  touchedFiles: [
    { path: "src/money/round.ts", kind: "update", added: 6, removed: 3, diffSnippet: "@@ -14,9 +14,12 @@ export function roundHalfEven(value: number, places = 2) {\n   const factor = 10 ** places;\n-  const scaled = value * factor;\n-  const floor = Math.floor(scaled);\n-  const diff = scaled - floor;\n+  const sign = Math.sign(value) || 1;\n+  const scaled = Math.abs(value) * factor;\n+  const floor = Math.floor(scaled + 1e-9);\n+  const diff = scaled - floor;\n+  // ties go to the even neighbour, symmetric around zero\n+  const even = floor % 2 === 0 ? floor : floor + 1;\n   if (Math.abs(diff - 0.5) < 1e-9) {\n-    return (floor % 2 === 0 ? floor : floor + 1) / factor;\n+    return (sign * even) / factor;\n   }" },
    { path: "tests/money.test.ts", kind: "update", added: 9, removed: 0 }
  ],
  activity: [
    act(214, { type: "started", summary: "Started on a fresh thread", prompt: "Fix the rounding bug…" }),
    act(206, { type: "message", summary: "I'll locate the rounding helper first and reproduce the failure.", text: "I'll locate the rounding helper first and reproduce the failure." }),
    act(203, { type: "command_start", itemId: "c1", command: "rg -n \"roundHalf\" src tests", cwd: CWD, summary: "rg -n roundHalf" }),
    act(202, { type: "command", itemId: "c1", command: "rg -n \"roundHalf\" src tests", cwd: CWD, exitCode: 0, durationMs: 140, status: "completed", summary: "rg -n roundHalf", outputSnippet: "src/money/round.ts:14:export function roundHalfEven(\ntests/money.test.ts:41:  roundHalfEven(-0.125)" }),
    act(170, { type: "command_start", itemId: "c2", command: "npm test -- tests/money.test.ts", cwd: CWD, summary: "npm test" }),
    act(166, { type: "command", itemId: "c2", command: "npm test -- tests/money.test.ts", cwd: CWD, exitCode: 1, durationMs: 4120, status: "failed", summary: "npm test", outputSnippet: "✖ rounds negative half-cents to even (2.1ms)\n  AssertionError: expected -0.13 to equal -0.12" }),
    act(150, { type: "message", summary: "Reproduced. The helper scales the signed value, so floor() moves negative ties the wrong way.", text: "Reproduced. The helper scales the **signed** value, so `Math.floor()` moves negative ties the wrong way. I'll round the magnitude and reapply the sign." }),
    act(96, { type: "file_change", itemId: "f1", path: "src/money/round.ts", kind: "update", added: 6, removed: 3, summary: "Edited src/money/round.ts" }),
    act(71, { type: "file_change", itemId: "f2", path: "tests/money.test.ts", kind: "update", added: 9, removed: 0, summary: "Edited tests/money.test.ts" }),
    act(9, { type: "command_start", itemId: "c3", command: "npm test -- tests/money.test.ts", cwd: CWD, summary: "npm test" })
  ],
  steers: [],
  answeredQuestions: [],
  usage: { inputTokens: 38210, cachedInputTokens: 22100, outputTokens: 4120, reasoningOutputTokens: 2900, totalTokens: 42330 }
};

const hopper: Json = {
  id: "job-hopper",
  conversation: other,
  conversationRoots: [other.rootId],
  workerName: "Hopper",
  kind: "task",
  status: "needs_answer",
  role: "implement",
  backend: "claude",
  model: "sonnet",
  effort: "high",
  sandbox: "workspace-write",
  cwd: CWD,
  threadId: "thr_01JX9HOPPER",
  turnCount: 1,
  prompt: "Add CSV export to the statements page. Reuse the existing table column definitions.",
  startedAt: ago(402),
  updatedAt: ago(48),
  pendingQuestion: {
    id: "q-7",
    kind: "choice",
    question: "Statements can be 40k+ rows. Should the CSV stream from the server, or is a client-side export acceptable?",
    options: ["Stream from the server", "Client-side is fine", "Client-side, capped at 10k rows"],
    context: "The current table virtualises rows; only 200 are in memory at a time.",
    expiresAt: new Date(now + 852 * 1000).toISOString()
  },
  commandsRan: [
    { command: "rg -n \"columns\" src/statements", cwd: CWD, exitCode: 0, status: "completed", durationMs: 90 }
  ],
  touchedFiles: [],
  activity: [
    act(402, { type: "started", summary: "Started on a fresh thread" }),
    act(380, { type: "command", itemId: "h1", command: "rg -n \"columns\" src/statements", cwd: CWD, exitCode: 0, durationMs: 90, status: "completed", summary: "rg columns" }),
    act(52, { type: "message", summary: "The table virtualises rows, so a client export would need a full fetch first.", text: "The table virtualises rows, so a client-side export would need a full fetch first." }),
    act(48, { type: "question", questionId: "q-7", question: "Statements can be 40k+ rows. Should the CSV stream from the server, or is a client-side export acceptable?", options: ["Stream from the server", "Client-side is fine", "Client-side, capped at 10k rows"], summary: "Asked a question" })
  ],
  usage: { totalTokens: 18800 }
};

const lovelace: Json = {
  id: "job-lovelace",
  conversation: other,
  conversationRoots: [other.rootId],
  workerName: "Lovelace",
  kind: "review",
  status: "completed",
  role: "review",
  model: "gpt-6.2-sol",
  effort: "medium",
  sandbox: "read-only",
  cwd: CWD,
  threadId: "thr_01JX9LOVELACE",
  turnCount: 1,
  prompt: "Adversarial review of the working-tree diff.",
  summary:
    "Two findings.\n\n1. **`src/money/round.ts:21`** — `1e-9` epsilon is applied before `Math.abs`, so values like `-1e-10` round to `-0` and print as `-0.00`.\n2. **`src/statements/export.ts:8`** — the header row ignores the user's locale for the decimal separator.\n\nNo other regressions found. Tests not run (read-only).",
  startedAt: ago(1280),
  completedAt: ago(1105),
  updatedAt: ago(1105),
  commandsRan: [
    { command: "git diff --stat", cwd: CWD, exitCode: 0, status: "completed", durationMs: 40 },
    { command: "git diff -- src/money", cwd: CWD, exitCode: 0, status: "completed", durationMs: 55 }
  ],
  touchedFiles: [],
  activity: [
    act(1280, { type: "started", summary: "Started review" }),
    act(1270, { type: "command", itemId: "l1", command: "git diff --stat", cwd: CWD, exitCode: 0, durationMs: 40, status: "completed", summary: "git diff --stat" }),
    act(1250, { type: "command", itemId: "l2", command: "git diff -- src/money", cwd: CWD, exitCode: 0, durationMs: 55, status: "completed", summary: "git diff src/money" }),
    act(1105, { type: "review", summary: "Two findings.", text: "Two findings." }),
    act(1105, { type: "turn_completed", summary: "Turn completed" })
  ],
  usage: { totalTokens: 61200 }
};

const turing: Json = {
  id: "job-turing",
  workerName: "Turing",
  kind: "task",
  status: "failed",
  role: "investigate",
  model: "gpt-6.2-sol",
  effort: "high",
  sandbox: "read-only",
  cwd: CWD,
  threadId: "thr_01JX9TURING",
  turnCount: 1,
  prompt: "Find why the nightly import job double-counts refunds.",
  error: "Codex app-server exited (code 1): model gpt-6.2-sol is not available on this account.",
  startedAt: ago(3920),
  completedAt: ago(3911),
  updatedAt: ago(3911),
  commandsRan: [],
  touchedFiles: [],
  activity: [
    act(3920, { type: "started", summary: "Started on a fresh thread" }),
    act(3911, { type: "error", summary: "Codex app-server exited (code 1): model gpt-6.2-sol is not available on this account." })
  ],
  usage: null
};

const roomId = "rt-sqlite-cache";
const curie: Json = {
  id: "job-curie",
  conversation: here,
  conversationRoots: [here.rootId],
  workerName: "Curie",
  kind: "task",
  status: "running",
  role: "investigate",
  backend: "antigravity",
  model: "gemini-4-neon",
  effort: "high",
  sandbox: "danger-full-access",
  cwd: CWD,
  threadId: "thr_01JX9CURIE",
  turnCount: 2,
  roundtable: { roomId, memberName: "critic" },
  prompt: "Roundtable seat: critic.",
  startedAt: ago(640),
  updatedAt: ago(12),
  commandsRan: [{ command: "rg -n \"cache\\.\" src --stats", cwd: CWD, exitCode: 0, status: "completed", durationMs: 210 }],
  touchedFiles: [],
  activity: [
    act(640, { type: "started", summary: "Joined the roundtable as critic" }),
    act(600, { type: "command", itemId: "cu1", command: "rg -n \"cache\\.\" src --stats", cwd: CWD, exitCode: 0, durationMs: 210, status: "completed", summary: "rg cache" }),
    act(12, { type: "command_start", itemId: "cu2", command: "node scripts/bench-cache.mjs --rows 50000", cwd: CWD, summary: "bench" })
  ],
  usage: { totalTokens: 27400 }
};

const room: Json = {
  roomId,
  conversation: here,
  title: "Move the statement cache to SQLite?",
  goal: "Decide whether the in-memory statement cache should move to SQLite before the 2.0 release.\nConstraints: no new native deps on Windows; cold start under 400 ms.",
  cwd: CWD,
  status: "open",
  intensity: "standard",
  createdAt: ago(700),
  updatedAt: ago(30),
  closedAt: null,
  postCount: 7,
  activeSeats: 4,
  totalTokens: 98400,
  members: [
    { name: "conjecturer", title: "Conjecturer", backend: "codex", role: "investigate", status: "completed", initialPostedAt: ago(520), tokens: 24100, latestJobId: null },
    { name: "critic", title: "Critic", backend: "antigravity", role: "investigate", status: "running", initialPostedAt: ago(470), tokens: 27400, latestJobId: "job-curie" },
    { name: "steward", title: "Steward", backend: "claude", role: "review", status: "idle", initialPostedAt: ago(430), tokens: 0, latestJobId: null },
    { name: "calibrator", title: "Calibrator", backend: "antigravity", role: "verify", status: "idle", initialPostedAt: null, tokens: 0, latestJobId: null }
  ],
  timeline: [],
  posts: [
    { seq: 1, at: ago(690), author: { kind: "chair", name: "chair" }, kind: "request", thread: 1, title: "Opening question", body: "Is SQLite worth it for a cache that is rebuilt on every launch? Each seat: give your independent first record before reading the others." },
    { seq: 2, at: ago(520), initial: true, author: { kind: "member", name: "conjecturer" }, kind: "idea", thread: 2, title: "Persist only the hot 5%", body: "Persist the 5% of statements opened in the last 7 days. Everything else stays lazy. This keeps the file small and cold start flat.", label: "plausible", refs: ["src/cache/statement-cache.ts:42"] },
    { seq: 3, at: ago(470), initial: true, author: { kind: "member", name: "critic" }, kind: "finding", thread: 3, title: "Invalidation is the real cost", body: "Writes from the import job bypass the cache entirely (`importer.ts:118`). A persistent cache would serve stale balances across restarts unless the importer learns to invalidate.", label: "verified", refs: ["src/import/importer.ts:118", "src/cache/statement-cache.ts:77"] },
    { seq: 4, at: ago(430), initial: true, author: { kind: "member", name: "steward" }, kind: "finding", thread: 4, title: "better-sqlite3 needs a prebuild on Windows ARM", body: "There is no prebuilt binary for win32-arm64 on Node 22; users would compile with MSVC. That breaks the no-native-deps constraint.", label: "verified" },
    { seq: 5, at: ago(300), author: { kind: "member", name: "conjecturer" }, kind: "question", thread: 3, replyTo: 3, title: "Could the importer emit an event instead?", body: "If the importer emits `statements:changed`, the cache can drop keys without knowing about SQLite at all.", mentions: ["critic"] },
    { seq: 6, at: ago(120), author: { kind: "member", name: "critic" }, kind: "candidate", thread: 3, replyTo: 5, title: "Event-driven invalidation, keep memory cache", body: "Keep the in-memory cache, add the event, and measure cold start with a 50k-row fixture before revisiting persistence.", label: "plausible" },
    { seq: 7, at: ago(30), author: { kind: "chair", name: "chair" }, kind: "decision", thread: 3, replyTo: 6, title: "Not for 2.0", body: "Defer SQLite. Ship event-driven invalidation in 2.0; revisit persistence once the bench shows cold start above 400 ms.", label: "decided" }
  ]
};

const journal: Json[] = [
  { id: "j3", createdAt: ago(1100), type: "verdict", title: "Lovelace review accepted with one fix", body: "Finding 1 is real (-0.00). Finding 2 deferred to the export ticket.", verdict: "accepted", jobIds: ["job-lovelace"] },
  { id: "j2", createdAt: ago(1500), type: "criteria", title: "Acceptance for the rounding fix", body: "1. roundHalfEven(-0.125) = -0.12\n2. money tests green\n3. regression test added", conversation: here },
  { id: "j1", createdAt: ago(1600), type: "goal", title: "Ship ledger 2.0 money fixes", body: "Fix rounding, add CSV export, decide on cache persistence.", conversation: here }
];

function counts(jobs: Json[], rooms: Json[]) {
  return {
    running: jobs.filter(j => j.status === "running" || j.status === "queued").length,
    needsAnswer: jobs.filter(j => j.status === "needs_answer").length,
    openRooms: rooms.filter(r => r.status === "open").length,
    total: jobs.length
  };
}

function build(jobs: Json[], rooms: Json[], extra: Json = {}) {
  return { updatedAt: new Date(now).toISOString(), counts: counts(jobs, rooms), jobs, rooms, journal, ...extra };
}

const workers = [noether, curie, hopper, lovelace, turing];

export const FIXTURES: Record<string, Json> = {
  empty: { updatedAt: new Date(now).toISOString(), counts: counts([], []), jobs: [], rooms: [], journal: [] },
  overview: build([curie, noether, hopper, lovelace, turing], [room]),
  running: build([noether, hopper, lovelace], [], { focusJobId: "job-noether" }),
  workers: build(workers, [room], {
    viewer: { conversationId: here.id, rootConversationId: here.rootId },
    scopedCounts: counts([noether, curie], [room])
  }),
  elsewhere: build(workers, [room], {
    viewer: { conversationId: "new", rootConversationId: "new" },
    scopedCounts: counts([], [])
  }),
  unscoped: build([noether, hopper, lovelace, turing], [], { viewer: null, scopedCounts: null }),
  approval: build([{ ...hopper, activity: hopper.activity.slice(0, -1), pendingQuestion: {
    id: "q-approval", kind: "action-approval", question: "Allow Claude to run in the ledger workspace?\nnpm test -- tests/export.test.ts",
    options: ["Allow once", "Deny"], expiresAt: ago(-300)
  } }, noether, curie], [room], { focusJobId: "job-hopper" }),
  ask: build([hopper, noether, lovelace], [], { focusJobId: "job-hopper" }),
  done: build([lovelace, noether, turing], [], { focusJobId: "job-lovelace" }),
  failed: build([turing, lovelace], [], { focusJobId: "job-turing" }),
  roundtable: build([curie, noether, hopper, lovelace], [room], { focusRoomId: roomId }),
  journal: build([noether, lovelace], [], { view: "journal" })
};
