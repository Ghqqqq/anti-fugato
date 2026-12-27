import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { recordConversationLink } from "../server/lib/conversation.mjs";
import { ForumStore } from "../server/lib/forum.mjs";
import { atomicWriteJson, safeReadJson, StateStore } from "../server/lib/state-store.mjs";

const SERVER_SCRIPT = fileURLToPath(new URL("../server/index.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fake-codex-app-server.mjs", import.meta.url));
const alpha = { id: "alpha", rootId: "alpha" };
const beta = { id: "beta", rootId: "beta" };

function meta(id, rootId) {
  return {
    "antigravity.google/conversation_id": id,
    ...(rootId ? { "antigravity.google/root_conversation_id": rootId } : {})
  };
}

async function openServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-scope-"));
  const store = new StateStore(dataDir);
  const client = new Client({ name: "anti-fugato-scope-test", version: "0.1.0" }, {});
  t.after(async () => {
    await client.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_SCRIPT, `--data-dir=${dataDir}`, `--codex-bin=${FAKE_CODEX}`]
  }));

  async function call(name, args = {}, metadata) {
    const result = await client.callTool({ name, arguments: args, _meta: metadata });
    assert.ok(!result.isError, `${name}: ${result.content[0].text}`);
    return { data: result.structuredContent, text: result.content[0].text };
  }

  async function start(metadata, options = {}) {
    const { data } = await call("codex_start", { cwd: dataDir, prompt: "First turn", waitSec: 10, ...options }, metadata);
    return data.jobId;
  }

  return { call, start, store, dataDir };
}

function assertOwnership(store, jobId, conversation, roots) {
  const summary = safeReadJson(store.indexPath).jobs.find(job => job.id === jobId);
  for (const job of [store.loadJob(jobId), summary]) {
    assert.deepEqual(job.conversation, conversation);
    assert.deepEqual(job.conversationRoots, roots);
  }
}

test("stdio request metadata records the caller, hook-linked root and explicit root override", async t => {
  const { start, store, dataDir } = await openServer(t);
  assertOwnership(store, await start(meta("alpha")), alpha, ["alpha"]);

  recordConversationLink(dataDir, { id: "child", rootId: "alpha" });
  assertOwnership(store, await start(meta("child")), { id: "child", rootId: "alpha" }, ["alpha"]);
  const explicit = { ...meta("child", "beta"), "antigravity.google/agent_name": "codex-worker" };
  assertOwnership(store, await start(explicit), { id: "child", rootId: "beta" }, ["beta"]);
});

test("model and pane follow-ups update the driver only on a turn with metadata", async t => {
  const { call, start, store } = await openServer(t);
  const jobId = await start(meta("alpha"));
  await call("codex_continue", { jobId, prompt: "Second turn", waitSec: 10 }, meta("beta"));
  assertOwnership(store, jobId, beta, ["beta", "alpha"]);
  await call("codex_continue", { jobId, prompt: "Third turn", waitSec: 10 });
  assertOwnership(store, jobId, beta, ["beta", "alpha"]);
  assert.equal((await call("codex_status", {}, meta("alpha"))).data.jobs[0].id, jobId);

  await call("app_continue_worker", { jobId, prompt: "SLOW_STEER fourth turn" }, meta("child", "alpha"));
  await call("app_steer_worker", { jobId, message: "Finish" }, meta("beta"));
  const { data } = await call("codex_wait", { jobId, timeoutSec: 10 }, meta("beta"));
  assert.equal(data.status, "completed");
  assert.equal(data.turnCount, 4);
  assertOwnership(store, jobId, { id: "child", rootId: "alpha" }, ["alpha", "beta"]);
});

test("status scopes after cwd filtering; ambiguous names and thread IDs prefer the caller's newest match", async t => {
  const { call, store, dataDir } = await openServer(t);
  for (const [index, conversation] of [alpha, alpha, beta, null, beta].entries()) {
    const updatedAt = new Date(1000 * index).toISOString();
    store.saveJob({
      id: `job_${index}`, workerName: "Curie", threadId: "shared_thread", status: "completed",
      startedAt: updatedAt, updatedAt, cwd: index === 4 ? path.join(dataDir, "elsewhere") : dataDir,
      conversation, conversationRoots: conversation ? [conversation.rootId] : []
    });
  }
  const viewer = meta("child", "alpha");
  const scoped = await call("codex_status", { cwd: dataDir }, viewer);
  assert.equal(scoped.data.scope, "conversation");
  assert.equal(scoped.data.otherConversations, 2);
  assert.equal(scoped.data.counts.completed, 2);
  assert.deepEqual(scoped.data.jobs.map(job => job.id), ["job_1", "job_0"]);
  assert.match(scoped.text, /Scope: conversation.*2 workers excluded.*scope: "all"/);

  for (const result of [await call("codex_status", { scope: "all" }, viewer), await call("codex_status")]) {
    assert.equal(result.data.scope, "all");
    assert.equal(result.data.otherConversations, 0);
    assert.equal(result.data.jobs.length, 5);
  }
  assert.equal((await call("codex_status", { jobId: "curie" }, viewer)).data.jobId, "job_1");
  assert.equal((await call("codex_wait", { jobId: "shared_thread" }, viewer)).data.jobId, "job_1");
  assert.equal((await call("codex_status", { jobId: "Curie" })).data.jobId, "job_4");
  assert.equal((await call("codex_status", { jobId: "job_2", scope: "conversation" }, viewer)).data.jobId, "job_2");
  assert.equal((await call("codex_open_live", { focusJobId: "Curie" }, viewer)).data.focusJobId, "job_1");
});

test("Live merges recent and viewer workers in timestamp order without changing global counts", async t => {
  const { call, start, store } = await openServer(t);
  const jobId = await start(meta("alpha"), { prompt: "SLOW_CANCEL", waitSec: 0 });
  const started = Date.parse(store.loadJob(jobId).updatedAt);
  for (let index = 1; index <= 42; index++) {
    const updatedAt = new Date(started + index * 1000).toISOString();
    const conversation = index === 42 ? alpha : beta;
    store.saveJob({
      id: `job_${index}`, workerName: `Worker ${index}`, status: "completed", startedAt: updatedAt, updatedAt,
      conversation, conversationRoots: [conversation.rootId]
    });
  }
  const viewer = meta("child", "alpha");
  const { data } = await call("app_poll_state", {}, viewer);
  assert.deepEqual(data.viewer, { conversationId: "child", rootConversationId: "alpha" });
  assert.deepEqual(data.scopedCounts, { running: 1, needsAnswer: 0, openRooms: 0, total: 2 });
  assert.deepEqual(data.counts, { running: 1, needsAnswer: 0, openRooms: 0, total: 43 });
  const newest = Array.from({ length: 40 }, (_, index) => `job_${42 - index}`);
  assert.deepEqual(data.jobs.map(job => job.id), [...newest, jobId]);
  assert.deepEqual(data.jobs.at(-1).conversation, alpha);
  assert.deepEqual(data.jobs.at(-1).conversationRoots, ["alpha"]);

  const open = await call("codex_open_live", { focusJobId: jobId }, viewer);
  assert.equal(open.data.focusJobId, jobId);
  assert.deepEqual(open.data.viewer, data.viewer);
  assert.match(open.text, /this conversation has 1 running.*2 workers.*41 more workers in other conversations/);
  const global = await call("app_poll_state");
  assert.equal(global.data.viewer, null);
  assert.equal(global.data.scopedCounts, null);
  assert.deepEqual(global.data.counts, data.counts);
  assert.deepEqual(global.data.jobs.map(job => job.id), newest);
  await call("app_cancel_worker", { jobId }, viewer);
});

test("Live retains older rooms and journal entries by creator or linked seat across a busy conversation", async t => {
  const { call, start, store, dataDir } = await openServer(t);
  const forum = new ForumStore(dataDir);
  const viewer = meta("alpha");
  const { data: room } = await call("forum_start", { goal: "Check invariants", intensity: "light" }, viewer);
  assert.deepEqual(forum.loadRoom(room.roomId).conversation, alpha);
  const jobId = await start(meta("child", "alpha"), { roundtableRoomId: room.roomId, roundtableMember: "critic" });
  assertOwnership(store, jobId, { id: "child", rootId: "alpha" }, ["alpha"]);
  const own = await call("codex_journal", { action: "add", title: "Criteria" }, viewer);
  assert.deepEqual(own.data.conversation, alpha);
  const linked = await call("codex_journal", { action: "add", title: "Linked verdict", jobIds: [jobId] }, meta("beta"));

  const updatedAt = Date.parse(forum.loadRoom(room.roomId).updatedAt);
  for (let index = 1; index <= 13; index++) {
    const other = forum.createRoom({ goal: `Other ${index}`, conversation: beta });
    other.updatedAt = new Date(updatedAt + index * 1000).toISOString();
    atomicWriteJson(forum.roomMetaPath(other.roomId), other);
  }
  for (let index = 0; index < 26; index++) store.appendJournalEntry({ title: `Other ${index}`, conversation: beta });
  const latest = store.appendJournalEntry({ title: "Latest", conversation: alpha });
  const { data } = await call("codex_open_live", { focusRoomId: room.roomId }, viewer);
  assert.equal(data.focusRoomId, room.roomId);
  assert.equal(data.scopedCounts.openRooms, 1);
  assert.equal(data.counts.openRooms, 14);
  assert.equal(data.rooms.length, 13);
  const liveRoom = data.rooms.find(item => item.roomId === room.roomId);
  assert.deepEqual(liveRoom.conversation, alpha);
  assert.equal(liveRoom.members.find(member => member.name === "critic").latestJobId, jobId);
  assert.equal(data.journal.length, 27);
  assert.equal(data.journal[0].id, latest.id);
  assert.deepEqual(data.journal.slice(-2).map(entry => entry.id), [linked.data.id, own.data.id]);
  assert.deepEqual(data.journal.at(-1).conversation, alpha);

  for (let index = 0; index < 12; index++) forum.createRoom({ goal: `Mine ${index}`, conversation: alpha });
  const poll = await call("app_poll_state", {}, viewer);
  const mine = poll.data.rooms.filter(item => item.conversation?.rootId === "alpha");
  assert.equal(mine.length, 13);
  assert.ok(mine.some(item => item.roomId === room.roomId));
});

test("legacy job files and summaries remain available globally and can be continued", async t => {
  const { call, start, store } = await openServer(t);
  const jobId = await start();
  assertOwnership(store, jobId, null, []);
  const job = store.loadJob(jobId);
  const index = safeReadJson(store.indexPath);
  for (const record of [job, index.jobs[0]]) {
    delete record.conversation;
    delete record.conversationRoots;
  }
  atomicWriteJson(store.jobPath(jobId), job);
  atomicWriteJson(store.indexPath, index);
  const viewer = meta("alpha");
  const scoped = await call("codex_status", {}, viewer);
  assert.equal(scoped.data.otherConversations, 1);
  assert.deepEqual(scoped.data.jobs, []);
  const listed = await call("codex_status");
  const live = await call("app_poll_state", {}, viewer);
  for (const result of [listed, live]) {
    assert.equal(result.data.jobs[0].id, jobId);
    assert.equal(result.data.jobs[0].conversation, null);
    assert.deepEqual(result.data.jobs[0].conversationRoots, []);
  }
  const continued = await call("codex_continue", { jobId, prompt: "Adopt this thread", waitSec: 10 }, viewer);
  assert.equal(continued.data.status, "completed");
  assertOwnership(store, jobId, alpha, ["alpha"]);
});

test("native and adversarial reviews both record the review caller", async t => {
  const { call, store, dataDir } = await openServer(t);
  const repo = path.join(dataDir,"review-fixture");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", args, {cwd:repo});
  git("init","-q");
  git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false",
    "-c","core.hooksPath=/dev/null","commit","--allow-empty","-qm","baseline");
  for (const mode of ["native", "adversarial"]) {
    const { data } = await call("codex_review", { cwd: repo, mode, scope: "commit", commit: "HEAD", waitSec: 10 }, meta("alpha"));
    assert.equal(data.status, "completed");
    assertOwnership(store, data.jobId, alpha, ["alpha"]);
  }
});
