import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CodexRuntime } from "../server/lib/codex-runtime.mjs";
import { ForumStore } from "../server/lib/forum.mjs";

const FAKE_SERVER = fileURLToPath(new URL("./fake-codex-app-server.mjs", import.meta.url));

test("ForumStore enforces sealed opening round, chair-only decisions, and reply nesting", t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-forum-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const forum = new ForumStore(dataDir);
  const room = forum.createRoom({
    goal: "Compare retry strategies for webhook delivery",
    intensity: "standard",
    seats: { conjecturer: "antigravity", critic: "codex", improver: "codex" }
  });

  assert.equal(room.members.length, 3);
  assert.equal(room.status, "open");

  // Conjecturer posts first record (unseals conjecturer only)
  const p1 = forum.post({
    roomId: room.roomId,
    authorKind: "member",
    authorName: "conjecturer",
    kind: "idea",
    title: "Token-bucket + DLQ",
    body: "Use exponential backoff with dead-letter queue.",
    label: "hypothesis",
    refs: ["src/webhook.ts:42"]
  });
  assert.equal(p1.post.seq, 1);
  assert.equal(p1.post.initial, true);

  // Critic has NOT posted yet -> sealed! Peer post #1 must be hidden.
  const criticSealed = forum.read({ roomId: room.roomId, viewerKind: "member", viewerName: "critic" });
  assert.equal(criticSealed.sealed, true);
  assert.equal(criticSealed.hiddenPeerCount, 1);
  assert.equal(criticSealed.posts.length, 0);

  // Sealed member cannot reply to hidden peer post
  assert.throws(
    () =>
      forum.post({
        roomId: room.roomId,
        authorKind: "member",
        authorName: "critic",
        kind: "finding",
        body: "Attempting premature reply",
        replyTo: 1
      }),
    /must post their independent initial record/
  );

  // Member cannot post `decision`
  assert.throws(
    () =>
      forum.post({
        roomId: room.roomId,
        authorKind: "member",
        authorName: "critic",
        kind: "decision",
        body: "I decide!"
      }),
    /Only the chair may post `decision`/
  );

  // Chair sees everything immediately
  const chairView = forum.read({ roomId: room.roomId, viewerKind: "chair" });
  assert.equal(chairView.sealed, false);
  assert.equal(chairView.posts.length, 1);

  // Critic posts independent first record -> unseals peer visibility
  const p2 = forum.post({
    roomId: room.roomId,
    authorKind: "member",
    authorName: "critic",
    kind: "finding",
    title: "DLQ replay ordering risk",
    body: "Out-of-order replays break idempotency without sequence numbers.",
    label: "observed"
  });
  assert.equal(p2.post.initial, true);

  const criticOpen = forum.read({ roomId: room.roomId, viewerKind: "member", viewerName: "critic" });
  assert.equal(criticOpen.sealed, false);
  assert.equal(criticOpen.posts.length, 2);

  // Now critic can reply to #1
  const p3 = forum.post({
    roomId: room.roomId,
    authorKind: "member",
    authorName: "critic",
    kind: "question",
    body: "How should sequence monotonicity be preserved?",
    replyTo: 1,
    mentions: ["conjecturer", "chair"]
  });
  assert.equal(p3.post.initial, false);
  assert.equal(p3.post.replyTo, 1);
  assert.equal(p3.post.thread, 1);

  // Chair closes room with final decision
  const closed = forum.closeRoom({
    roomId: room.roomId,
    decisionTitle: "Adopt DLQ with monotonic sequence guard",
    decisionBody: "Combine conjecturer's DLQ design with critic's sequence guard."
  });
  assert.equal(closed.room.status, "closed");
  assert.equal(closed.decisionPost.kind, "decision");
  assert.equal(closed.decisionPost.seq, 4);
});

test("Codex worker participates in Roundtable via parent-bridge-mcp forum_read & forum_post", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-rt-data-"));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-rt-work-"));
  const runtime = new CodexRuntime({
    dataDir,
    codexBin: process.execPath,
    codexArgs: [FAKE_SERVER]
  });
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const room = runtime.forum.createRoom({
    goal: "Audit atomic state persistence",
    cwd: workDir,
    intensity: "light"
  });

  // Improver posts first record from outside (e.g. Antigravity seat)
  runtime.forum.post({
    roomId: room.roomId,
    authorKind: "member",
    authorName: "improver",
    kind: "candidate",
    title: "Temp-file rename patch",
    body: "Atomic write via renameSync.",
    label: "draft"
  });

  // Dispatch Codex seat as `critic`
  const started = await runtime.startTask({
    prompt: "ROUNDTABLE_POST inspect and post finding",
    cwd: workDir,
    roundtableRoomId: room.roomId,
    roundtableMember: "critic",
    sandbox: "read-only"
  });
  assert.equal(started.kind, "roundtable");
  assert.equal(started.worker, "critic");

  const done = await runtime.waitJob({ jobId: started.jobId, timeoutSec: 10 });
  assert.equal(done.status, "completed");
  // Before posting, critic was sealed (1 peer post hidden); after posting, both posts visible!
  assert.match(done.summary, /Sealed opening round.*1 peer post/i);
  assert.match(done.summary, /first record — peer posts are now unsealed/);
  assert.match(done.summary, /Temp-file rename patch/);

  // Live state exposes room with both posts and linked job
  const live = runtime.getLiveState();
  assert.equal(live.rooms.length, 1);
  assert.equal(live.rooms[0].postCount, 2);
  const criticSeat = live.rooms[0].members.find(m => m.name === "critic");
  assert.equal(criticSeat.latestJobId, started.jobId);
});
