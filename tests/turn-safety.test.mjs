import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runPreInvocationHook } from "../hooks/pre-invocation.mjs";
import { CodexRuntime } from "../server/lib/codex-runtime.mjs";
import { StateStore, atomicWriteJson } from "../server/lib/state-store.mjs";

const FAKE_SERVER = fileURLToPath(new URL("./fake-codex-app-server.mjs", import.meta.url));
const REPO = fileURLToPath(new URL("../", import.meta.url));

function fixture(context) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-turn-"));
  const store = new StateStore(dataDir);
  const runtimes = [];
  context.after(async () => {
    for (const runtime of runtimes) await runtime.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  function create() {
    const runtime = new CodexRuntime({
      dataDir,
      codexBin: process.execPath,
      codexArgs: [FAKE_SERVER, "--history-dir", path.join(dataDir, "rollouts")]
    });
    runtimes.push(runtime);
    return runtime;
  }
  return { store, dataDir, create };
}

function job(id, fields = {}) {
  const updatedAt = new Date(Date.now() - 20_000).toISOString();
  return { id, workerName: id, turnCount: 1, status: "running", activity: [], updatedAt, ...fields };
}

function hold(client, method, phase = "request") {
  return {
    entered: client.request("fake/hold", { method, phase }, { timeoutMs: 3000 }),
    release: () => client.request("fake/release", { method })
  };
}

function recordCalls(client) {
  const calls = [];
  const request = client.request.bind(client);
  client.request = (method, params, options) => {
    if (!method.startsWith("fake/")) calls.push({ method, params });
    return request(method, params, options);
  };
  return calls;
}

function start(runtime, prompt = "SLOW_CANCEL") {
  return runtime.startTask({ cwd: runtime.dataDir, enableAskParent: false, prompt });
}

function flushEvents(runtime) {
  return runtime.client.request("fake/notify", { events: [] });
}

async function finished(runtime, jobId) {
  const report = await runtime.waitJob({ jobId, timeoutSec: 2 });
  assert.equal(report.status, "completed");
  return report;
}

test("cancelling queued tasks and native reviews prevents dispatch; an in-flight start is interrupted once", async context => {
  const { create, store } = fixture(context);
  const runtime = create();
  const client = await runtime.ensureClient();
  const calls = recordCalls(client);
  for (const method of ["turn/start", "review/start"]) {
    for (const queued of [true, false]) {
      calls.length = 0;
      const gate = hold(client, queued ? "thread/start" : method);
      const pending = method === "turn/start"
        ? start(runtime)
        : runtime.startReview({ cwd: REPO, mode: "native", scope: "working-tree" });
      await gate.entered;
      const active = store.listIndex().find(entry => entry.status === (queued ? "queued" : "running"));
      assert.equal(active.turnId, null);
      const cancel = await runtime.cancelJob({ jobId: active.id });
      assert.equal(cancel.status, "cancelled");
      const cancelled = store.loadJob(active.id);
      assert.equal(cancelled._cancelRequested, true);
      await gate.release();
      assert.equal((await pending).status, "cancelled");
      assert.deepEqual(store.loadJob(active.id), cancelled);
      assert.deepEqual(calls.map(call => call.method), queued ? ["thread/start"] : ["thread/start", method, "turn/interrupt"]);
      if (!queued) {
        assert.equal(calls.at(-1).params.threadId, active.threadId);
        assert.match(calls.at(-1).params.turnId, /^turn_/);
      }
    }
  }
});

test("cancelling during resume stops that generation even after another owner claims the next one", async context => {
  const { create, store } = fixture(context);
  const original = create();
  const resumer = create();
  const { jobId } = await start(original, "first");
  await finished(original, jobId);
  const client = await resumer.ensureClient();
  const calls = recordCalls(client);
  const gate = hold(client, "thread/resume", "reply");
  const pending = resumer.continueTask({ jobId, prompt: "must not run" });
  await gate.entered;
  assert.equal((await resumer.cancelJob({ jobId })).status, "cancelled");
  const third = await original.continueTask({ jobId, prompt: "SLOW_CANCEL" });
  assert.equal(third.turnCount, 3);
  await flushEvents(original);
  const current = store.loadJob(jobId);
  await gate.release();
  assert.equal((await pending).status, "cancelled");
  assert.deepEqual(calls.map(call => call.method), ["thread/resume"]);
  assert.deepEqual(store.loadJob(jobId), current);
});

test("late interrupt, steer and start acknowledgements never republish a finished turn", async context => {
  const { create, store } = fixture(context);
  const original = create();
  const other = create();
  const client = await original.ensureClient();
  const changes = [];
  original.on("change", event => changes.push(event));
  for (const method of ["turn/interrupt", "turn/steer", "turn/start"]) {
    const gate = hold(client, method, "reply");
    let pending;
    let jobId;
    if (method === "turn/start") {
      pending = start(original, "finish before the start ack");
      await gate.entered;
      jobId = [...original.jobs.values()].find(entry => entry.prompt.startsWith("finish before")).id;
    } else {
      ({ jobId } = await start(original, method === "turn/steer" ? "SLOW_STEER" : "SLOW_CANCEL"));
      pending = method === "turn/steer" ? original.steerJob({ jobId, message: "finish" }) : original.cancelJob({ jobId });
      await gate.entered;
    }
    const report = await original.waitJob({ jobId, timeoutSec: 2 });
    assert.equal(report.status, method === "turn/interrupt" ? "cancelled" : "completed");
    assert.equal(changes.filter(event => event.jobId === jobId && event.type === "done").length, 1);
    await other.continueTask({ jobId, prompt: "SLOW_CANCEL" });
    await flushEvents(other);
    const current = store.loadJob(jobId);
    const before = changes.length;
    await gate.release();
    await pending;
    assert.equal(changes.length, before);
    assert.equal(current.turnCount, 2);
    assert.equal(current.status, "running");
    assert.deepEqual(store.loadJob(jobId), current);
  }
});

test("notification saves refuse a different owner or generation and discard the stale local copy silently", async context => {
  const { create, store } = fixture(context);
  const runtime = create();
  const other = create();
  for (const replacement of [{ owner: other.owner }, { turnCount: 2 }]) {
    const { jobId, threadId, turnId } = await start(runtime);
    store.updateJob(jobId, fresh => Object.assign(fresh, replacement));
    const current = store.loadJob(jobId);
    const changes = [];
    runtime.on("change", event => changes.push(event));
    runtime._handleCodexNotification({ method: "turn/completed", params: { threadId, turn: { id: turnId } } });
    assert.deepEqual(store.loadJob(jobId), current);
    assert.equal(runtime.jobs.has(jobId), false);
    assert.deepEqual(changes, []);
  }
});

test("retired local turn IDs cannot supply items, usage, starts or completions before or after the next ID arrives", async context => {
  const { create, store } = fixture(context);
  const runtime = create();
  const { jobId, threadId, turnId } = await start(runtime);
  await runtime.cancelJob({ jobId });
  const second = await runtime.continueTask({ jobId, prompt: "SLOW_CANCEL" });
  await runtime.cancelJob({ jobId });
  const events = [
    { method: "turn/started", params: { threadId, turn: { id: turnId } } },
    { method: "item/started", params: { threadId, turnId: second.turnId, item: { type: "commandExecution", command: "late" } } },
    { method: "item/completed", params: { threadId, item: { turnId, type: "agentMessage", text: "stale" } } },
    { method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { total: { totalTokens: 999 } } } },
    { method: "turn/completed", params: { threadId, turn: { id: second.turnId, status: "interrupted" } } }
  ];
  const gate = hold(runtime.client, "turn/start");
  const pending = runtime.continueTask({ jobId, prompt: "SLOW_CANCEL" });
  await gate.entered;
  const starting = store.loadJob(jobId);
  assert.equal(starting.turnId, null);
  await runtime.client.request("fake/notify", { events });
  assert.deepEqual(store.loadJob(jobId), starting);
  await gate.release();
  const third = await pending;
  assert.ok(third.turnId);
  await flushEvents(runtime);
  const current = store.loadJob(jobId);
  assert.equal(current.status, "running");
  await runtime.client.request("fake/notify", { events });
  assert.deepEqual(store.loadJob(jobId), current);
});

test("startup and periodic sweeps reconcile the index, and orphan checks repair already-terminal files", context => {
  const { store, create } = fixture(context);
  const terminal = job("finished", { status: "completed" });
  store.saveJob(job(terminal.id));
  store.saveJob(job("ghost"));
  fs.rmSync(store.jobPath("ghost"));
  atomicWriteJson(store.jobPath(terminal.id), terminal);
  atomicWriteJson(store.jobPath("missing"), job("missing"));
  const runtime = create();
  const statuses = () => Object.fromEntries(store.listIndex().map(entry => [entry.id, entry.status]));
  assert.deepEqual(statuses(), { finished: "completed", missing: "cancelled" });
  store.saveJob(job("stale"));
  atomicWriteJson(store.jobPath("stale"), job("stale", { status: "failed" }));
  runtime._interruptOrphan("stale");
  assert.equal(statuses().stale, "failed");
  atomicWriteJson(store.jobPath("hidden"), job("hidden"));
  runtime._sweepOrphans(true);
  assert.equal(statuses().hidden, undefined);
  runtime._lastReconcileAt -= 60_001;
  runtime._lastSweepAt -= 10_001;
  runtime._sweepOrphans();
  assert.equal(statuses().hidden, "cancelled");
});

test("index errors during creation, claim or started publication fail the claimed generation; stranded local jobs settle", async context => {
  const { create, store } = fixture(context);
  const runtime = create();
  function failOnce(predicate) {
    const write = runtime.store._updateIndexWith.bind(runtime.store);
    runtime.store._updateIndexWith = entry => {
      if (!predicate(entry)) return write(entry);
      runtime.store._updateIndexWith = write;
      throw new Error("simulated index error");
    };
  }
  failOnce(entry => entry.status === "queued");
  await assert.rejects(start(runtime), /simulated index error/);
  assert.equal(store.listIndex()[0].status, "failed");
  failOnce(entry => entry.status === "running");
  await assert.rejects(start(runtime), /simulated index error/);
  assert.equal(store.listIndex().length, 2);
  assert.ok(store.listIndex().every(entry => entry.status === "failed"));
  const { jobId } = await start(runtime, "initial");
  await finished(runtime, jobId);
  for (const generation of [2, 3]) {
    failOnce(entry => entry.status === "running" && (generation === 2 || entry.activity.at(-1)?.turnNumber === generation));
    await assert.rejects(runtime.continueTask({ jobId, prompt: "follow-up" }), /simulated index error/);
    const failed = store.loadJob(jobId);
    assert.equal(failed.turnCount, generation);
    assert.equal(failed.status, "failed");
    assert.match(failed.error, /simulated index error/);
  }
  for (const id of ["cancel", "sweep"]) store.saveJob(job(id, { owner: runtime.owner }));
  assert.equal((await runtime.cancelJob({ jobId: "cancel" })).status, "cancelled");
  runtime._sweepOrphans(true);
  assert.equal(store.loadJob("sweep").status, "cancelled");
});

test("a follow-up cannot claim a newer completed generation while its client was starting", async context => {
  const { create, store } = fixture(context);
  const first = create();
  const slow = create();
  const { jobId } = await start(first, "initial");
  await finished(first, jobId);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const connect = slow.ensureClient.bind(slow);
  slow.ensureClient = async () => {
    entered();
    await gate;
    return connect();
  };
  const delayed = slow.continueTask({ jobId, prompt: "stale" });
  await waiting;
  await first.continueTask({ jobId, prompt: "winner" });
  await finished(first, jobId);
  const current = store.loadJob(jobId);
  release();
  await assert.rejects(delayed, /ran another turn meanwhile.*resend/);
  assert.deepEqual(store.loadJob(jobId), current);
});

test("wait settles a dead foreign question before testing readiness", async context => {
  const { create, store } = fixture(context);
  const runtime = create();
  store.saveJob(job("question", { status: "needs_answer", owner: { instanceId: "deadbeef" }, pendingQuestion: { id: "old" } }));
  const report = await runtime.waitJob({ jobId: "question" });
  assert.equal(report.status, "cancelled");
  assert.equal(report.pendingQuestion, null);
  assert.ok(store.loadJob("question").reportDeliveredAt);
});

test("delivery and hook notices use the observed generation and only announce freshly marked reports", async context => {
  const { create, store, dataDir } = fixture(context);
  const runtime = create();
  const old = job("old", { status: "completed" });
  const duplicate = job("duplicate", { status: "completed" });
  const eligible = job("eligible", { status: "completed" });
  for (const entry of [old, duplicate, eligible]) store.saveJob(entry);
  const staleIndex = store.listIndex();
  store.saveJob({ ...old, turnCount: 2 });
  runtime._markDelivered(old);
  assert.equal(store.loadJob(old.id).reportDeliveredAt, undefined);
  store.markEndingNoticed(duplicate.id, { turnCount: 1 });
  const run = () => {
    atomicWriteJson(store.indexPath, { version: 1, jobs: staleIndex });
    return runPreInvocationHook("{}", { PLUGIN_DATA: dataDir });
  };
  const message = (await run()).injectSteps[0].systemMessage.systemMessage;
  assert.match(message, /1 background .*eligible/);
  assert.doesNotMatch(message, /old|duplicate/);
  assert.equal(store.loadJob(old.id).endingNoticedAt, undefined);
  assert.ok(store.loadJob(eligible.id).endingNoticedAt);
  assert.deepEqual(await run(), {});
});

test("a foreign cancel refuses a live replacement that wins the orphan check", async context => {
  const { create, store } = fixture(context);
  const runtime = create();
  const other = create();
  store.saveJob(job("replacement", { owner: { instanceId: "deadbeef" } }));
  const interrupt = runtime._interruptOrphan.bind(runtime);
  runtime._interruptOrphan = id => {
    store.saveJob(job(id, { owner: other.owner, turnCount: 2 }));
    return interrupt(id);
  };
  await assert.rejects(runtime.cancelJob({ jobId: "replacement" }), /running in another Anti-Fugato server process/);
  assert.equal(store.loadJob("replacement").status, "running");
});

test("a foreign turn updates persisted history, not the first app-server's in-memory cache", async context => {
  const { create } = fixture(context);
  const original = create();
  const other = create();
  const { jobId, threadId } = await start(original, "first");
  const first = await finished(original, jobId);
  const second = await other.continueTask({ jobId, prompt: "PRODUCE_SENTINEL" });
  const sentinel = (await finished(other, jobId)).summary;
  assert.equal(sentinel, `sentinel:${second.turnId}`);
  assert.deepEqual(await original.client.request("fake/history", { threadId }), [first.summary]);
  assert.deepEqual(await other.client.request("fake/history", { threadId }), [first.summary, sentinel]);
  const gate = hold(original.client, "turn/start");
  const pending = original.continueTask({ jobId, prompt: "READ_HISTORY" });
  await gate.entered;
  await original.client.request("fake/notify", {
    events: [{ method: "turn/completed", params: { threadId, turn: { id: first.turnId, status: "interrupted" } } }]
  });
  assert.equal(original.store.loadJob(jobId).status, "running");
  await gate.release();
  await pending;
  assert.equal((await finished(original, jobId)).summary, `${first.summary}\n${sentinel}`);
});

test("a busy state lock defers the write instead of giving up a running turn", async context => {
  const { create, store } = fixture(context);
  const runtime = create();
  const report = await start(runtime);
  const live = runtime.jobs.get(report.jobId);
  assert.ok(live, "the job is driven here");

  // Another live process (this one, from outside the in-process lock set) holds the job lock.
  const lockPath = store.jobLockPath(live.id);
  fs.writeFileSync(lockPath, `${process.pid}\n`);
  live.summary = "progress while the lock is busy";
  assert.equal(runtime._persistAndNotify(live, "activity", live.turnCount), true);
  assert.equal(runtime.jobs.get(live.id), live, "still driven locally");
  assert.equal(live._unsaved, true);
  assert.equal(runtime._hasDriver(store.loadJob(live.id)), true, "the sweep must not treat it as orphaned");
  assert.notEqual(store.loadJob(live.id).summary, live.summary);

  fs.rmSync(lockPath, { force: true });
  runtime._flushUnsaved();
  assert.equal(live._unsaved, undefined);
  assert.equal(store.loadJob(live.id).summary, "progress while the lock is busy");
  await runtime.cancelJob({ jobId: live.id });
});
