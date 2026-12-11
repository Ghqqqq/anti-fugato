import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { runPreInvocationHook } from "../hooks/pre-invocation.mjs";
import { StateStore } from "../server/lib/state-store.mjs";

test("PreInvocation hook alerts on pending question and unreported finished worker once", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-hook-data-"));
  const wsA = fs.mkdtempSync(path.join(os.tmpdir(), "af-hook-wsA-"));
  const wsB = fs.mkdtempSync(path.join(os.tmpdir(), "af-hook-wsB-"));
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsA, { recursive: true, force: true });
    fs.rmSync(wsB, { recursive: true, force: true });
  });

  const store = new StateStore(dataDir);
  // The worker's server process is alive (this test process stands in for it).
  const liveOwner = { instanceId: "abcdef012345", pid: process.pid };
  fs.mkdirSync(path.join(dataDir, "instances"), { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, "instances", `${liveOwner.instanceId}.json`),
    JSON.stringify({ ...liveOwner, heartbeatAt: new Date().toISOString() })
  );

  // Empty state -> {}
  const emptyOut = await runPreInvocationHook(JSON.stringify({ cwd: wsA, workspacePaths: [wsA] }), {
    PLUGIN_DATA: dataDir
  });
  assert.deepEqual(emptyOut, {});

  // Add a job asking a question in wsA
  store.saveJob({
    id: "job_ask",
    workerName: "Curie",
    owner: liveOwner,
    status: "needs_answer",
    cwd: wsA,
    pendingQuestion: {
      id: "q_1234",
      kind: "question",
      question: "Use strict JSON mode?",
      createdAt: new Date().toISOString()
    },
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  // Add an unreported completed job (> 10s ago) in wsA
  const past = new Date(Date.now() - 12_000).toISOString();
  store.saveJob({
    id: "job_done",
    workerName: "Turing",
    status: "completed",
    cwd: wsA,
    startedAt: past,
    updatedAt: past,
    completedAt: past,
    reportDeliveredAt: null,
    endingNoticedAt: null
  });

  // Unrelated workspace wsB should see nothing
  const outB = await runPreInvocationHook(JSON.stringify({ cwd: wsB, workspacePaths: [wsB] }), {
    PLUGIN_DATA: dataDir
  });
  assert.deepEqual(outB, {});

  // wsA gets both notices
  const outA1 = await runPreInvocationHook(JSON.stringify({ cwd: wsA, workspacePaths: [wsA] }), {
    PLUGIN_DATA: dataDir
  });
  assert.equal(outA1.injectSteps?.length, 1);
  const msg1 = outA1.injectSteps[0].systemMessage.systemMessage;
  assert.match(msg1, /Curie/);
  assert.match(msg1, /q_1234/);
  assert.match(msg1, /Turing/);

  // Second call: Turing was marked endingNoticedAt so only Curie (still needs_answer) remains
  const outA2 = await runPreInvocationHook(JSON.stringify({ cwd: wsA, workspacePaths: [wsA] }), {
    PLUGIN_DATA: dataDir
  });
  const msg2 = outA2.injectSteps[0].systemMessage.systemMessage;
  assert.match(msg2, /Curie/);
  assert.doesNotMatch(msg2, /Turing/);
});
