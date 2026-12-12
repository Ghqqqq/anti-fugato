import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { runPreInvocationHook } from "../hooks/pre-invocation.mjs";
import { StateStore } from "../server/lib/state-store.mjs";

function registerLiveOwner(dataDir) {
  const owner = { instanceId: "abcdef012345", pid: process.pid };
  fs.mkdirSync(path.join(dataDir, "instances"), { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, "instances", `${owner.instanceId}.json`),
    JSON.stringify({ ...owner, heartbeatAt: new Date().toISOString() })
  );
  return owner;
}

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
  const liveOwner = registerLiveOwner(dataDir);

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

function hookFixture(context) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-hook-data-"));
  context.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new StateStore(dataDir);

  function writeJob(job) {
    const entry = { cwd: dataDir, ...job };
    fs.writeFileSync(store.jobPath(entry.id), JSON.stringify(entry));
    fs.writeFileSync(store.indexPath, JSON.stringify({ version: 1, jobs: [entry] }));
  }

  function run(conversationId, rootConversationId = conversationId) {
    return runPreInvocationHook(JSON.stringify({ cwd: dataDir, conversationId, rootConversationId }), {
      PLUGIN_DATA: dataDir
    });
  }

  return { dataDir, store, writeJob, run };
}

const finished = {
  id: "job_done",
  workerName: "Turing",
  status: "completed",
  completedAt: new Date(Date.now() - 12_000).toISOString(),
  endingNoticedAt: null
};

test("a different root cannot consume a finished worker's one-shot notice", async context => {
  const { store, writeJob, run } = hookFixture(context);
  writeJob({ ...finished, conversation: { id: "root-A", rootId: "root-A" }, conversationRoots: ["root-A", "root-B"] });

  assert.deepEqual(await run("root-B"), {});
  assert.equal(store.loadJob(finished.id).endingNoticedAt, null);
  assert.match((await run("root-A")).injectSteps[0].systemMessage.systemMessage, /Turing/);
  assert.ok(store.loadJob(finished.id).endingNoticedAt);
  assert.deepEqual(await run("root-A"), {});
});

test("a subagent's finished worker is visible to itself and its root, not a sibling", async context => {
  const { store, writeJob, run } = hookFixture(context);
  for (const recipient of ["S1", "root-A"]) {
    writeJob({ ...finished, conversation: { id: "S1", rootId: "root-A" } });
    assert.deepEqual(await run("S2", "root-A"), {});
    assert.equal(store.loadJob(finished.id).endingNoticedAt, null);
    assert.match((await run(recipient, "root-A")).injectSteps[0].systemMessage.systemMessage, /Turing/);
  }
});

test("legacy jobs without a conversation still trigger reminders in any conversation", async context => {
  const { writeJob, run } = hookFixture(context);
  for (const recipient of ["root-A", "root-B"]) {
    writeJob(finished);
    assert.match((await run(recipient)).injectSteps[0].systemMessage.systemMessage, /Turing/);
  }
});

test("a hook payload without conversationId still receives workspace reminders", async context => {
  const { writeJob, run } = hookFixture(context);
  writeJob({ ...finished, conversation: { id: "root-A", rootId: "root-A" } });
  assert.match((await run()).injectSteps[0].systemMessage.systemMessage, /Turing/);
});

test("the hook records only subagent links even before the first job exists", async context => {
  const { dataDir, store, run } = hookFixture(context);
  const linksPath = path.join(dataDir, "conversations.json");
  assert.deepEqual(await run("root-A"), {});
  assert.equal(fs.existsSync(linksPath), false);
  assert.deepEqual(await run("S1", "root-A"), {});
  assert.equal(JSON.parse(fs.readFileSync(linksPath, "utf8")).links.S1.rootId, "root-A");

  fs.writeFileSync(store.indexPath, JSON.stringify({ version: 1, jobs: [] }));
  assert.deepEqual(await run("S2", "root-A"), {});
  assert.equal(JSON.parse(fs.readFileSync(linksPath, "utf8")).links.S2.rootId, "root-A");
});

test("link recording skips a missing data directory and does not block reminders on write failure", async context => {
  const { dataDir, writeJob, run } = hookFixture(context);
  const missingDir = path.join(dataDir, "missing");
  const payload = JSON.stringify({ conversationId: "S1", rootConversationId: "root-A" });
  assert.deepEqual(await runPreInvocationHook(payload, { PLUGIN_DATA: missingDir }), {});
  assert.equal(fs.existsSync(missingDir), false);

  fs.mkdirSync(path.join(dataDir, "conversations.json"));
  writeJob({ ...finished, conversation: { id: "S1", rootId: "root-A" } });
  assert.match((await run("S1", "root-A")).injectSteps[0].systemMessage.systemMessage, /Turing/);
});

test("a live worker's pending question is scoped to its driver and root", async context => {
  const { dataDir, writeJob, run } = hookFixture(context);
  writeJob({
    id: "job_ask",
    workerName: "Curie",
    owner: registerLiveOwner(dataDir),
    status: "needs_answer",
    pendingQuestion: { id: "q_1234", question: "Use strict JSON mode?" },
    conversation: { id: "S1", rootId: "root-A" }
  });

  assert.deepEqual(await run("root-B"), {});
  assert.deepEqual(await run("S2", "root-A"), {});
  assert.match((await run("S1", "root-A")).injectSteps[0].systemMessage.systemMessage, /q_1234/);
  assert.match((await run("root-A")).injectSteps[0].systemMessage.systemMessage, /q_1234/);
});
