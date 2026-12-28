// Codex Live view logic: timeline projection, formatting and markdown safety.
// The UI sources are TypeScript, so bundle them once with esbuild.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const uiSrc = fileURLToPath(new URL("../server/ui/src/", import.meta.url));
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-ui-"));
const outFile = path.join(outDir, "ui-logic.mjs");
await build({
  stdin: {
    contents: 'export * from "./timeline"; export * from "./format"; export * from "./markdown"; export * from "./scope";',
    resolveDir: uiSrc,
    loader: "ts"
  },
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: outFile,
  logLevel: "silent"
});
const ui = await import(pathToFileURL(outFile).href);
test.after(() => fs.rmSync(outDir, { recursive: true, force: true }));

const job = (over = {}) => ({ id: "j1", workerName: "Noether", status: "completed", activity: [], ...over });

const viewer = { conversationId: "child", rootConversationId: "here" };
const here = { id: "sibling", rootId: "here" };
const elsewhere = { id: "other", rootId: "other" };

test("conversation scope matches current and previous roots, and counts jobs plus rooms", () => {
  const jobs = [
    job({ id: "shared", conversation: elsewhere, conversationRoots: ["other", "here"], status: "needs_answer" }),
    job({ id: "local", conversation: here, conversationRoots: null }),
    job({ id: "away", conversation: elsewhere, status: "needs_answer" }),
    job({ id: "legacy" })
  ];
  const rooms = [
    { roomId: "direct", conversation: here, members: [] },
    { roomId: "history", conversation: elsewhere, members: [{ jobIds: ["away", "shared"] }] },
    { roomId: "latest", members: [{ latestJobId: "local" }] },
    { roomId: "other", members: [{ jobIds: ["away", "missing"] }] },
    { roomId: "legacy", members: [] }
  ];
  const live = { viewer, jobs, rooms, journal: [] };
  const scope = ui.scopeLive(live, "conversation");
  assert.equal(scope.mode, "conversation");
  assert.equal(scope.available, true);
  assert.deepEqual(scope.view.jobs.map(item => item.id), ["shared", "local"]);
  assert.deepEqual(scope.view.rooms.map(item => item.roomId), ["direct", "history", "latest"]);
  assert.deepEqual(scope.counts, { here: 5, all: 9 });
  assert.equal(scope.elsewhereWaiting, 1);

  const all = ui.scopeLive(live, "all");
  assert.equal(all.mode, "all");
  assert.deepEqual(all.view, live);
  assert.deepEqual(all.counts, scope.counts);
  assert.equal(all.elsewhereWaiting, 1);
  assert.deepEqual(jobs.map(all.isHere), [true, true, false, false]);
  assert.deepEqual(rooms.map(all.isHere), [true, true, true, false, false]);
});

test("unattributed items stay outside the conversation and unanswered questions still count", () => {
  const jobs = [job({ status: "needs_answer" }), job({ id: "j2", conversation: null, status: "needs_answer" })];
  const scope = ui.scopeLive({ viewer, jobs, journal: [] }, "conversation");
  assert.deepEqual(scope.view.jobs, []);
  assert.deepEqual(scope.counts, { here: 0, all: 2 });
  assert.equal(scope.available, true);
  assert.equal(scope.elsewhereWaiting, 2);
});

test("a room alone can make the switch available even with no workers", () => {
  const rooms = [{ roomId: "other", conversation: elsewhere, members: [] }];
  const counts = { running: 0, needsAnswer: 0, openRooms: 1, total: 0 };
  const scopedCounts = { ...counts, openRooms: 0 };
  const live = { viewer, jobs: [], rooms, journal: [], counts, scopedCounts };
  const scope = ui.scopeLive(live, "conversation");
  assert.equal(scope.available, true);
  assert.deepEqual(scope.counts, { here: 0, all: 1 });
  assert.deepEqual(scope.view.rooms, []);
  assert.deepEqual(scope.view.counts, scopedCounts);
  assert.deepEqual(ui.scopeLive(live, "all").view.counts, counts);
});

test("without a viewer the pane shows everything without a switch or other-chat markers", () => {
  for (const missingViewer of [undefined, null]) {
    const live = { viewer: missingViewer, jobs: [job({ status: "needs_answer" })], rooms: [{ roomId: "legacy" }], journal: [{ id: "note" }] };
    const scope = ui.scopeLive(live, "conversation");
    assert.equal(scope.mode, "all");
    assert.equal(scope.available, false);
    assert.deepEqual(scope.view, live);
    assert.equal(scope.elsewhereWaiting, 0);
    assert.equal(scope.isHere(live.jobs[0]), true);
    assert.equal(scope.isHere(live.rooms[0]), true);
  }
});

test("journal scope follows the entry root or any local job, without affecting switch availability", () => {
  const jobs = [job({ conversationRoots: ["here"] })];
  const journal = [
    { id: "direct", conversation: here },
    { id: "linked", jobIds: ["missing", "j1"] },
    { id: "shared", conversation: elsewhere, jobIds: ["j1"] },
    { id: "away", conversation: elsewhere },
    { id: "legacy", jobIds: ["missing"] }
  ];
  const live = { viewer, jobs, journal };
  const scope = ui.scopeLive(live, "conversation");
  assert.deepEqual(scope.view.journal.map(entry => entry.id), ["direct", "linked", "shared"]);
  assert.equal(scope.available, false);
  assert.deepEqual(scope.counts, { here: 1, all: 1 });
  assert.deepEqual(ui.scopeLive(live, "all").view.journal, journal);
});

test("a finished job shows its summary once, as the report", () => {
  const nodes = ui.projectTimeline(
    job({
      summary: "Two findings.\n\n1. first\n2. second",
      activity: [{ seq: 1, type: "review", text: "Two findings.", summary: "Two findings." }]
    })
  );
  const prose = nodes.filter(n => n.kind === "prose");
  assert.equal(prose.length, 1);
  assert.equal(prose[0].final, true);
  assert.match(prose[0].text, /1\. first/);
});

test("a failed job shows its full error once", () => {
  const long = `Codex reported: ${"x".repeat(200)}`;
  const nodes = ui.projectTimeline(
    job({ status: "failed", error: long, activity: [{ seq: 1, type: "error", summary: `${long.slice(0, 159)}…` }] })
  );
  const errors = nodes.filter(n => n.kind === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].text, long);
});

test("a later, different failure is still shown after an earlier error", () => {
  const nodes = ui.projectTimeline(
    job({
      status: "failed",
      error: "Codex app-server disconnected unexpectedly.",
      activity: [
        { seq: 1, type: "error", summary: "rate limited" },
        { seq: 2, type: "continued", turnNumber: 2, prompt: "try again", summary: "Turn 2" }
      ]
    })
  );
  assert.deepEqual(nodes.filter(n => n.kind === "error").map(n => n.text), ["rate limited", "Codex app-server disconnected unexpectedly."]);
});

test("timeline keys stay unique after the runtime trims its log", () => {
  const activity = Array.from({ length: 3 }, () => ({ seq: 501, type: "message", text: "hi", summary: "hi" }));
  const keys = ui.projectTimeline(job({ status: "running", activity })).map(n => n.key);
  assert.equal(new Set(keys).size, keys.length);
});

test("seat names come from the runtime's memberName", () => {
  assert.equal(ui.seatName(job({ roundtable: { roomId: "r", memberName: "critic" } })), "critic");
  assert.equal(ui.seatName(job({ roundtable: { roomId: "r", member: "steward" } })), "steward");
  assert.equal(ui.seatName(job()), "");
});

test("a multi-line Chair post sends its first line as the title", () => {
  assert.deepEqual(ui.splitChairPost("Not for 2.0\nDefer SQLite."), { title: "Not for 2.0", body: "Defer SQLite." });
  assert.deepEqual(ui.splitChairPost("## Ship it\n\nDetails"), { title: "Ship it", body: "Details" });
  assert.deepEqual(ui.splitChairPost("One line only"), { body: "One line only" });
  assert.deepEqual(ui.splitChairPost(`${"a".repeat(200)}\nrest`), { body: `${"a".repeat(200)}\nrest` });
});

test("runs of successful read-only commands fold into one row; failures stay visible", () => {
  const cmd = (seq, command, exitCode = 0) => ({ seq, type: "command", itemId: `c${seq}`, command, exitCode, durationMs: 10, summary: command });
  const nodes = ui.projectTimeline(
    job({ activity: [cmd(1, "rg -n foo src"), cmd(2, "sed -n 1,20p src/a.ts"), cmd(3, "npm test", 1), cmd(4, "cat package.json")] })
  );
  assert.deepEqual(nodes.map(n => n.kind), ["explore", "command", "command"]);
  assert.equal(nodes[0].items.length, 2);
  assert.equal(nodes[1].entry.exitCode, 1);
});

test("a command still in flight shows as running only while the job is active", () => {
  const activity = [{ seq: 1, type: "command_start", itemId: "c1", command: "npm test", summary: "npm test" }];
  assert.equal(ui.projectTimeline(job({ status: "running", activity }))[0].running, true);
  assert.equal(ui.projectTimeline(job({ status: "completed", activity })).length, 0);
});

test("the pending question is not duplicated into the timeline", () => {
  const nodes = ui.projectTimeline(
    job({
      status: "needs_answer",
      pendingQuestion: { id: "q1", kind: "choice", question: "Stream or not?" },
      activity: [{ seq: 1, type: "question", questionId: "q1", question: "Stream or not?", summary: "Asked" }]
    })
  );
  assert.equal(nodes.some(n => n.kind === "qa"), false);
});

test("test-command detection looks at the program, not at path words", () => {
  assert.equal(ui.isTestCommand("npm test -- tests/money.test.ts"), true);
  assert.equal(ui.isTestCommand("CI=1 pnpm run test:unit"), true);
  assert.equal(ui.isTestCommand("node --test tests/a.test.mjs"), true);
  assert.equal(ui.isTestCommand("/bin/zsh -lc 'cargo test -p core'"), true);
  assert.equal(ui.isTestCommand('rg -n "roundHalf" src tests'), false);
  assert.equal(ui.isTestCommand("cat tests/money.test.ts"), false);
});

test("list rows describe what a running worker is doing right now", () => {
  const running = job({
    status: "running",
    cwd: "/repo",
    activity: [
      { seq: 1, type: "command", itemId: "c1", command: "rg foo", exitCode: 0, summary: "rg" },
      { seq: 2, type: "command_start", itemId: "c2", command: "/bin/zsh -lc 'npm test -- /repo/tests/a.test.ts'", summary: "npm test" }
    ]
  });
  assert.deepEqual(ui.jobHeadline(running), { text: "npm test -- tests/a.test.ts", mono: true });
  const waiting = job({ status: "needs_answer", pendingQuestion: { id: "q", kind: "q", question: "Which API?" } });
  assert.deepEqual(ui.jobHeadline(waiting), { text: "Which API?", mono: false });
});

test("durations and counts read naturally", () => {
  assert.equal(ui.formatDuration(140), "140ms");
  assert.equal(ui.formatDuration(4120), "4.1s");
  assert.equal(ui.formatDuration(215_000), "3m 35s");
  assert.equal(ui.formatDuration(3_900_000), "1h 5m");
  assert.equal(ui.compactNumber(42_330), "42k");
  assert.equal(ui.compactNumber(4_120), "4.1k");
  assert.equal(ui.compactNumber(0), "");
});

test("markdown escapes HTML and only links http(s) URLs", () => {
  const html = ui.renderMarkdown('<img src=x onerror=alert(1)> **bold** [x](javascript:alert(1)) [ok](https://example.com) `a<b`');
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.match(html, /<a href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer">ok<\/a>/);
  assert.match(html, /<code>a&lt;b<\/code>/);
});

test("file references resolve against the worker's directory", () => {
  assert.equal(ui.toFileUri("/repo", "src/a.ts:12"), "file:///repo/src/a.ts");
  assert.equal(ui.toFileUri(null, "/abs/b.ts"), "file:///abs/b.ts");
  assert.equal(ui.toFileUri(null, "relative.ts"), null);
  assert.deepEqual(ui.splitPath("/repo/src/money/round.ts", "/repo"), { dir: "src/money/", name: "round.ts" });
});

test("each provider has its own animal, drawn on the same grid in inks for both themes", async () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "anti-fugato-animals-")), "animals.mjs");
  await build({
    stdin: { contents: 'export { animalOf } from "./animal"; export { ANIMALS, INKS } from "./sprites";', resolveDir: uiSrc, loader: "ts" },
    bundle: true, format: "esm", platform: "node", jsx: "automatic", jsxImportSource: "preact", outfile: out
  });
  const { animalOf, ANIMALS, INKS } = await import(pathToFileURL(out).href);
  assert.deepEqual(["claude", "antigravity", "gemini", "codex", undefined].map(animalOf), ["claude", "agy", "agy", "codex", "codex"]);
  for (const poses of Object.values(ANIMALS)) {
    assert.deepEqual(Object.keys(poses), ["look", "a", "b", "rest"]);
    for (const rows of Object.values(poses)) {
      assert.equal(rows.length, 10);
      for (const row of rows) {
        assert.equal(row.length, 12);
        for (const ink of row.replaceAll(".", "")) assert.equal(INKS[ink]?.length, 2, ink);
      }
    }
  }
});
