import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { CodexRuntime } from "../server/lib/codex-runtime.mjs";
import { conversationFromMeta } from "../server/lib/conversation.mjs";

const claudeBin = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const conversation = {id:"thread-a",rootId:"thread-a"};
function setup(t, behavior = "fragmented", host = "codex") {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "triad-"));
  const dataDir = path.join(cwd, "state");
  const agyBin = path.join(cwd, "agy.mjs");
  fs.copyFileSync(new URL("./fake-agy.mjs", import.meta.url), agyBin);
  fs.chmodSync(agyBin,0o755);
  const statePath = path.join(cwd,"agy.json");
  fs.writeFileSync(statePath,JSON.stringify({requests:[],serverResponses:[],sessions:[],launches:[],nextSession:1}));
  fs.writeFileSync(path.join(cwd,"antigravity-config.json"), JSON.stringify({
    statePath,behavior, promptGate: behavior === "steer-bridge" ? path.join(cwd,"gate") : null, version:"1.6.4",serverRequests:[],mcpPermissionRequests:[] }));
  const options = { host, dataDir, agyBin, claudeBin, codexBin:"no-codex-required" };
  const r = new CodexRuntime(options);
  t.after(async () => { await r.shutdown(); fs.rmSync(cwd,{recursive:true,force:true}); });
  const start = (prompt, args={}) => r.startTask({ prompt, cwd, conversation, backend:"claude", ...args });
  const wait = job => r.waitJob({ jobId:job.jobId, timeoutSec:6, includeDetails:true });
  const gemini = () => start("gemini",{backend:"antigravity",sandbox:"danger-full-access"});
  return { r, start, gemini, wait, cwd, options, state:()=>JSON.parse(fs.readFileSync(statePath)) };
}

test("Codex turn metadata pins a host thread and ignores the transient window", () => {
  assert.equal(conversationFromMeta({"x-codex-turn-metadata":{ thread_id:"thread-a" },windowId:"other"}).rootId,"thread-a");
  assert.equal(conversationFromMeta({threadId:"thread-a"}).rootId,"thread-a");
});
for (const host of ["codex","antigravity"]) test(host + " → Claude: ask, exact resume after restart, read-only profile", async t => {
  const { r, start, wait, options } = setup(t, undefined, host);
  const waiting = await wait(await start("ask",{role:"scan"}));
  assert.equal(waiting.status,"needs_answer",waiting.error);
  assert.equal(waiting.sandbox,"read-only");
  assert.equal(waiting.backend,"claude");
  const {jobId,threadId} = waiting;
  await assert.rejects(r.answerQuestion({jobId, questionId:"old",answer:"no"}), /mismatch/);
  await r.answerQuestion({jobId, questionId:waiting.pendingQuestion.id,answer:"yes"});
  const done = await wait(waiting);
  assert.equal(done.status,"completed",done.error);
  assert.equal(done.usage.totalTokens,18);
  assert.equal(done.model,"claude-fixture");
  assert.equal(r.getLiveState().jobs[0].backend,"claude");
  const fresh = new CodexRuntime(options);
  try {
    await assert.rejects(fresh.continueTask({jobId,prompt:"wrong",backend:"codex"}),/backend/);
    await assert.rejects(fresh.continueTask({jobId,prompt:"wrong",sandbox:"workspace-write"}),/profile/);
    await fresh.continueTask({jobId,prompt:"read"});
    const resumed = await fresh.waitJob({jobId,timeoutSec:6});
    assert.equal(resumed.summary,"Resumed "+threadId,resumed.error);
    assert.equal(resumed.turnCount,2);
  } finally { await fresh.shutdown(); }
});

test("Claude write bridge, CLI approval and command evidence never invent exit codes", async t => {
  const {r,start,wait,cwd}=setup(t);
  const done=await wait(await start("edit"));
  assert.equal(done.status,"completed",done.error);
  assert.equal(fs.readFileSync(path.join(cwd,"out.txt"),"utf8"),"ok\n");
  assert.equal(done.evidence.touchedFiles[0].path,"out.txt");
  const q=await wait(await start("permission"));
  assert.equal(q.status,"needs_answer",q.error);
  const args={jobId:q.jobId,questionId:q.pendingQuestion.id};
  await assert.rejects(r.answerQuestion({...args,answer:"sure"}),/choice/);
  await r.answerQuestion({...args,answer:"Allow once"});
  const result=await wait(q);
  assert.equal(result.status,"completed",result.error);
  assert.equal(result.evidence.commandsRan[0].exitCode,null);
});
test("Claude steering, provider isolation, cancellations and malformed sessions", async t => {
  const {r,start,wait}=setup(t);
  const {jobId}=await start("steer");
  r._handleClientClose(new Error("unrelated Codex failure"));
  const receipt=await r.steerJob({jobId,message:"追加中文"});
  assert.equal(receipt.delivery,"queued");
  const done=await wait({jobId});
  assert.equal(done.status,"completed",done.error);
  assert.equal(done.steers[0].delivery,"delivered");
  for (const task of ["foreign","exit"]) assert.equal((await wait(await start(task))).status,"failed");
  const held=await start("hold");
  await r.cancelJob(held);
  assert.equal((await wait(held)).status,"cancelled");
  assert.equal(r.external.size,0);
});
test("mixed seats select the bound provider and preserve sealed contributions", async t => {
  const {r,start,wait}=setup(t);
  const room=r.forum.createRoom({goal:"triad",seats:{critic:"claude",improver:"antigravity",conjecturer:"codex"}});
  const seat={backend:undefined,roundtableRoomId:room.roomId,roundtableMember:"critic"};
  await assert.rejects(start("seat",{...seat,backend:"antigravity"}),/conflicts/);
  const done=await wait(await start("seat",seat));
  assert.equal(done.status,"completed",done.error);
  assert.equal(r.forum.read({roomId:room.roomId,viewerKind:"member",viewerName:"improver"}).posts.length,0);
  assert.equal(r.forum.read({roomId:room.roomId,viewerKind:"chair"}).posts[0].author.name,"critic");
});
test("Gemini ACP models, replay filtering, evidence and session/load", async t => {
  const {r,gemini,start,wait,state}=setup(t);
  await assert.rejects(start("bad",{backend:"antigravity",sandbox:"read-only"}),/sandbox/);
  const models=await r.listModels("antigravity");
  assert.ok(models.models.length && models.models.every(m=>m.id.startsWith("gemini-")));
  const done=await wait(await gemini());
  assert.equal(done.status,"completed",done.error);
  assert.equal(done.usage.totalTokens,9652);
  assert.equal(done.evidence.commandsRan.length,1);
  assert.equal(done.evidence.touchedFiles.length,1);
  const next=await wait(await r.continueTask({jobId:done.jobId,prompt:"continue"}));
  assert.equal(next.threadId,done.threadId);
  assert.doesNotMatch(JSON.stringify(next),/OLD REPLAY|Fixture reasoning/);
  assert.equal(next.evidence.commandsRan.length,2,next.error);
  assert.ok(state().requests.some(r=>r.method==="session/load"));
});
test("Gemini permission prompt binds one choice to one question", async t=>{
  const {r,gemini,wait,state}=setup(t,"permission");
  const q=await wait(await gemini());
  assert.equal(q.status,"needs_answer",q.error);
  await r.answerQuestion({jobId:q.jobId,questionId:q.pendingQuestion.id,answer:"Allow once"});
  const done=await wait(q);
  assert.equal(done.status,"completed",done.error);
  assert.equal(state().serverResponses[0].result.outcome.optionId,"allow");
});
test("Gemini cancellation stops an owned process and flags unconsumed steering", async t=>{
  const {r,gemini,wait}=setup(t,"hold");
  const job=await gemini();
  for(let tries=0; tries<100 && !r.resolveJob(job.jobId).turnId; tries++) await delay(20);
  await r.steerJob({jobId:job.jobId,message:"unread"});
  await r.cancelJob(job);
  const done=await wait(job);
  assert.equal(done.status,"cancelled");
  assert.equal(done.unconfirmedSteers.length,1);
});


test("Gemini bridge releases a steering note once, on the next tool reply", async t => {
  const {r,gemini,wait,state,cwd}=setup(t,"steer-bridge");
  const job=await gemini();
  for(let tries=0;tries<150 && !r.resolveJob(job.jobId).turnId;tries++) await delay(20);
  await r.steerJob({jobId:job.jobId,message:"Focus on the parser"});
  fs.writeFileSync(path.join(cwd,"gate"),"ok");
  const result=await wait(job);
  assert.equal(result.status,"completed",result.error || "Unexpected turn status");
  const [first,second]=state().steerBridgeReplies;
  assert.match(JSON.stringify(first),/Focus on the parser/);
  assert.doesNotMatch(JSON.stringify(second),/Focus on the parser/);
  assert.equal(result.steers[0].delivery,"delivered");
});

test("Roundtable candidate needs a different member's finding before acceptance", t => {
  const {r}=setup(t);
  const {roomId}=r.forum.createRoom({goal:"Independent review"});
  const post=(authorName,kind,replyTo=null)=>r.forum.post({roomId,authorName,authorKind:"member",kind,replyTo,body:"Evidence"});
  const candidate=post("improver","candidate").post.seq;
  const close=()=>r.forum.closeRoom({roomId,candidate,decisionBody:"verified"});
  post("improver","finding",candidate);
  assert.throws(close,/another member/);
  post("critic","idea");
  post("critic","finding",candidate);
  assert.equal(close().room.acceptedCandidate,candidate);
});

test("failed Gemini edits, history replay and approvals do not become evidence",async t=>{
  const {gemini,wait}=setup(t,"failed-edit");
  const job=await wait(await gemini());
  assert.equal(job.evidence.touchedFiles.length,0);
  assert.equal(job.summary,"Antigravity fixture answer.");
});

test("a missing Claude executable fails without switching providers", async t=>{
  const {r,start,wait,cwd}=setup(t);
  r.bins.claude=path.join(cwd,"missing");
  const job=await wait(await start("read"));
  assert.equal(job.status,"failed");
  assert.match(job.error,/ENOENT/);
  assert.equal(r.client,null);
});
