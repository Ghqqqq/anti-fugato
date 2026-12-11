// Several server processes (one per Antigravity client) and the hook share one data
// directory. These tests pin down what each process may and may not do to the others.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runPreInvocationHook } from "../hooks/pre-invocation.mjs";
import { CodexRuntime } from "../server/lib/codex-runtime.mjs";
import { StateStore, atomicWriteJson, withFileLock } from "../server/lib/state-store.mjs";

const FAKE_SERVER = fileURLToPath(new URL("./fake-codex-app-server.mjs", import.meta.url));
const STATE_STORE = fileURLToPath(new URL("../server/lib/state-store.mjs", import.meta.url));

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createRuntime(t, dataDir) {
  const runtime = new CodexRuntime({ dataDir, codexBin: process.execPath, codexArgs: [FAKE_SERVER] });
  t.after(() => runtime.shutdown());
  return runtime;
}

/** Pretend another server process is alive (or was, `ageMs` ago). */
function registerInstance(dataDir, instanceId, { pid = process.pid, ageMs = 0 } = {}) {
  atomicWriteJson(path.join(dataDir, "instances", `${instanceId}.json`), {
    instanceId,
    pid,
    startedAt: new Date(Date.now() - ageMs - 1000).toISOString(),
    heartbeatAt: new Date(Date.now() - ageMs).toISOString()
  });
  return { instanceId, pid };
}

function job(id, over = {}) {
  const now = new Date().toISOString();
  return { id, workerName: id.replace(/^job_/, ""), status: "running", cwd: "/repo", activity: [], startedAt: now, updatedAt: now, ...over };
}

test("a starting server interrupts only jobs whose owning process is gone", t => {
  const dataDir = tempDir(t, "af-mp-data-");
  const store = new StateStore(dataDir);
  const live = registerInstance(dataDir, "aaaaaaaa");
  const deadPid = registerInstance(dataDir, "bbbbbbbb", { pid: 2 ** 22 + 7 });
  const stale = registerInstance(dataDir, "cccccccc", { ageMs: 10 * 60_000 });
  store.saveJob(job("job_live", { owner: live }));
  store.saveJob(job("job_deadpid", { owner: deadPid }));
  store.saveJob(job("job_stale", { owner: stale, status: "needs_answer", pendingQuestion: { id: "q1", question: "?" } }));
  store.saveJob(job("job_legacy"));

  createRuntime(t, dataDir);

  assert.equal(store.loadJob("job_live").status, "running");
  for (const id of ["job_deadpid", "job_stale", "job_legacy"]) {
    const j = store.loadJob(id);
    assert.equal(j.status, "cancelled", id);
    assert.match(j.error, /server process running this worker exited/);
    assert.equal(j.pendingQuestion, null);
  }
});

test("live actions on another process's worker are refused with a clear reason", async t => {
  const dataDir = tempDir(t, "af-mp-data-");
  const store = new StateStore(dataDir);
  const live = registerInstance(dataDir, "aaaaaaaa");
  store.saveJob(job("job_ask", { owner: live, status: "needs_answer", threadId: "t1", turnId: "u1", pendingQuestion: { id: "q1", question: "Which API?" } }));
  store.saveJob(job("job_run", { owner: live, threadId: "t2", turnId: "u2" }));
  const runtime = createRuntime(t, dataDir);

  const elsewhere = /running in another Anti-Fugato server process/;
  await assert.rejects(runtime.answerQuestion({ jobId: "job_ask", questionId: "q1", answer: "v2" }), elsewhere);
  await assert.rejects(runtime.steerJob({ jobId: "job_run", message: "faster" }), elsewhere);
  await assert.rejects(runtime.cancelJob({ jobId: "run" }), elsewhere); // by worker name
  assert.equal(store.loadJob("job_run").status, "running");
});

test("cancelling a worker whose process is gone records it as interrupted", async t => {
  const dataDir = tempDir(t, "af-mp-data-");
  const store = new StateStore(dataDir);
  const runtime = createRuntime(t, dataDir);
  const gone = registerInstance(dataDir, "dddddddd", { ageMs: 10 * 60_000 });
  store.saveJob(job("job_orphan", { owner: gone }));

  const res = await runtime.cancelJob({ jobId: "job_orphan" });
  assert.equal(res.alreadyTerminal, true);
  assert.equal(res.status, "cancelled");
  assert.equal(store.loadJob("job_orphan").status, "cancelled");
});

test("the pane and codex_wait follow another process's worker from disk", async t => {
  const dataDir = tempDir(t, "af-mp-data-");
  const store = new StateStore(dataDir);
  const live = registerInstance(dataDir, "aaaaaaaa");
  const runtime = createRuntime(t, dataDir);
  store.saveJob(job("job_far", { owner: live }));

  assert.equal(runtime.getLiveState().jobs.find(j => j.id === "job_far").status, "running");

  const waiting = runtime.waitJob({ jobId: "far", timeoutSec: 10 });
  setTimeout(() => store.saveJob(job("job_far", { owner: live, status: "completed", summary: "done elsewhere" })), 300);
  const report = await waiting;
  assert.equal(report.status, "completed");

  const state = runtime.getLiveState();
  assert.equal(state.jobs.find(j => j.id === "job_far").status, "completed");
  assert.equal(state.instance.instanceId, runtime.instanceId);
});

test("worker names stay unique when another process names workers after we start", t => {
  const dataDir = tempDir(t, "af-mp-data-");
  const runtime = createRuntime(t, dataDir);
  new StateStore(dataDir).saveJob(job("job_x", { workerName: "Curie", status: "completed" }));
  assert.equal(runtime._allocateName("Curie"), "Curie-2");
});

test("concurrent index updates from separate processes are not lost", async t => {
  const dataDir = tempDir(t, "af-mp-data-");
  const writer = tag =>
    new Promise((resolve, reject) => {
      const code = `
        const { StateStore } = await import(${JSON.stringify(STATE_STORE)});
        const store = new StateStore(${JSON.stringify(dataDir)});
        for (let i = 0; i < 40; i++) {
          const now = new Date().toISOString();
          store.saveJob({ id: "job_${tag}_" + i, workerName: "${tag}" + i, status: "completed", startedAt: now, updatedAt: now });
        }`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "inherit" });
      child.on("exit", c => (c === 0 ? resolve() : reject(new Error(`writer ${tag} exited ${c}`))));
    });
  await Promise.all([writer("a"), writer("b"), writer("c")]);
  const ids = new Set(new StateStore(dataDir).listIndex().map(j => j.id));
  assert.equal(ids.size, 120);
});

test("a stale lock left by a crashed process is taken over", t => {
  const dataDir = tempDir(t, "af-mp-data-");
  const lock = path.join(dataDir, "x.lock");
  fs.writeFileSync(lock, "");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  assert.equal(withFileLock(lock, () => "ran"), "ran");
  assert.equal(fs.existsSync(lock), false);
});

test("the hook records which fields Antigravity sends, without the user's text", async t => {
  const dataDir = tempDir(t, "af-mp-data-");
  const payload = {
    conversationId: "ec33ebf9-0cba-4100-8142-c61503f6c587",
    hookEventName: "PreInvocation",
    workspacePaths: ["/repo"],
    cwd: "/repo",
    modelName: "auto",
    lastUserInput: "please refactor the secret billing module"
  };
  await runPreInvocationHook(JSON.stringify(payload), { PLUGIN_DATA: dataDir });
  await runPreInvocationHook(JSON.stringify(payload), { PLUGIN_DATA: dataDir });

  const raw = fs.readFileSync(path.join(dataDir, "diagnostics", "host-metadata.json"), "utf8");
  const diag = JSON.parse(raw);
  assert.equal(diag.hooks.length, 1, "same conversation and shape is recorded once");
  assert.equal(diag.hooks[0].fields.conversationId, payload.conversationId);
  assert.equal(diag.hooks[0].lastUserInputLength, payload.lastUserInput.length);
  assert.ok(diag.hooks[0].keys.includes("lastUserInput"));
  assert.doesNotMatch(raw, /billing/);
});
