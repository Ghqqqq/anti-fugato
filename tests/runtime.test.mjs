import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CodexRuntime } from "../server/lib/codex-runtime.mjs";

const FAKE_SERVER = fileURLToPath(new URL("./fake-codex-app-server.mjs", import.meta.url));

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createRuntime(dataDir) {
  return new CodexRuntime({
    dataDir,
    codexBin: process.execPath,
    codexArgs: [FAKE_SERVER],
    questionTimeoutMs: 15_000
  });
}

test("start, wait, evidence capture (Report v2), and multi-turn continue", async t => {
  const dataDir = makeTempDir("af-data-");
  const workDir = makeTempDir("af-work-");
  const runtime = createRuntime(dataDir);
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const started = await runtime.startTask({
    prompt: "Fix parser edge case",
    cwd: workDir,
    role: "implement",
    name: "Noether"
  });
  assert.equal(started.worker, "Noether");
  assert.equal(started.model, "gpt-6.2-sol");
  assert.equal(started.effort, "high");
  assert.equal(started.sandbox, "workspace-write");
  assert.ok(started.threadId);

  const done = await runtime.waitJob({ jobId: started.jobId, timeoutSec: 10, includeDetails: true });
  assert.equal(done.status, "completed");
  assert.match(done.summary, /Fix parser edge case/);
  assert.equal(done.evidence.commandsRan.length, 1);
  assert.equal(done.evidence.commandsRan[0].command, "npm test");
  assert.equal(done.evidence.commandsRan[0].exitCode, 0);
  assert.equal(done.evidence.touchedFiles.length, 1);
  assert.equal(done.evidence.touchedFiles[0].path, "src/parser.js");
  assert.equal(done.evidence.touchedFiles[0].added, 2);
  assert.equal(done.evidence.touchedFiles[0].removed, 1);
  assert.equal(done.usage.totalTokens, 1500);

  // Follow-up on the exact same thread
  const cont = await runtime.continueTask({ jobId: "Noether", prompt: "Add regression test" });
  assert.equal(cont.threadId, started.threadId);
  assert.equal(cont.turnCount, 2);

  const done2 = await runtime.waitJob({ jobId: cont.jobId, timeoutSec: 10 });
  assert.equal(done2.status, "completed");
  assert.match(done2.summary, /Add regression test/);
  // Per-turn delta usage (3000 total - 1500 baseline = 1500)
  assert.equal(done2.usage.totalTokens, 1500);
});

test("mid-turn ask_parent over real parent-bridge-mcp IPC + questionId pinning", async t => {
  const dataDir = makeTempDir("af-qa-data-");
  const workDir = makeTempDir("af-qa-work-");
  const runtime = createRuntime(dataDir);
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const started = await runtime.startTask({
    prompt: "ASK_PARENT test task",
    cwd: workDir,
    role: "investigate"
  });

  const waiting = await runtime.waitJob({ jobId: started.jobId, timeoutSec: 10 });
  assert.equal(waiting.status, "needs_answer");
  assert.ok(waiting.pendingQuestion?.id);
  assert.match(waiting.pendingQuestion.question, /backward compatibility/);

  // Stale/mismatched questionId must be rejected
  await assert.rejects(
    () => runtime.answerQuestion({ jobId: started.jobId, questionId: "q_wrong", answer: "Yes" }),
    /Question ID mismatch/
  );

  // Valid answer unblocks Codex in the exact same turn
  const ans = await runtime.answerQuestion({
    jobId: started.jobId,
    questionId: waiting.pendingQuestion.id,
    answer: "Yes, keep v1 API intact"
  });
  assert.equal(ans.ok, true);
  assert.equal(ans.status, "running");

  const finished = await runtime.waitJob({ jobId: started.jobId, timeoutSec: 10, includeDetails: true });
  assert.equal(finished.status, "completed");
  assert.match(finished.summary, /Yes, keep v1 API intact/);
  assert.equal(finished.answeredQuestions.length, 1);
});

test("mid-turn steering (turn/steer) and cancellation (turn/interrupt)", async t => {
  const dataDir = makeTempDir("af-sc-data-");
  const workDir = makeTempDir("af-sc-work-");
  const runtime = createRuntime(dataDir);
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  // Steer
  const s1 = await runtime.startTask({ prompt: "SLOW_STEER job", cwd: workDir });
  const steerRes = await runtime.steerJob({ jobId: s1.jobId, message: "Focus on retry logic" });
  assert.equal(steerRes.ok, true);
  const done1 = await runtime.waitJob({ jobId: s1.jobId, timeoutSec: 10 });
  assert.equal(done1.status, "completed");
  assert.match(done1.summary, /Focus on retry logic/);

  // Cancel
  const s2 = await runtime.startTask({ prompt: "SLOW_CANCEL job", cwd: workDir });
  const cancelRes = await runtime.cancelJob({ jobId: s2.jobId });
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.status, "cancelled");
  assert.equal(cancelRes.interruptSent, true);
});

test("read-only native and adversarial git review", async t => {
  const dataDir = makeTempDir("af-rev-data-");
  const repoDir = makeTempDir("af-rev-repo-");
  const runtime = createRuntime(dataDir);
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  execFileSync("git", ["init", "-q"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "app.js"), "export const x = 1;\n");
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "app.js"), "export const x = 2;\n");

  const nativeRev = await runtime.startReview({ cwd: repoDir, mode: "native" });
  assert.equal(nativeRev.sandbox, "read-only");
  const nativeDone = await runtime.waitJob({ jobId: nativeRev.jobId, timeoutSec: 10 });
  assert.equal(nativeDone.status, "completed");
  assert.match(nativeDone.summary, /Native review/);

  const advRev = await runtime.startReview({ cwd: repoDir, mode: "adversarial", focus: "check mutation" });
  assert.equal(advRev.sandbox, "read-only");
  const advDone = await runtime.waitJob({ jobId: advRev.jobId, timeoutSec: 10 });
  assert.equal(advDone.status, "completed");
});
