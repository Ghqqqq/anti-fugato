import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const script = path.join(root, "server/dist/index.mjs");
const sid = "garden";
for (const codex of [true,false]) test(`${codex ? "Codex" : "Antigravity"} installed server → Live → Herdr`, async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),"fugato-host-"));
  const data = path.join(cwd,"plugin_data",codex?"codex-fugato":"anti-fugato");
  const client = new Client({name:"test-host",version:"1.0.0"});
  const prefix = codex ? "fugato_" : "codex_";
  const meta = id => codex ? {"x-codex-turn-metadata":{thread_id:id}} : {"antigravity.google/conversation_id":id};
  const transport = new StdioClientTransport({command:process.execPath,
    args:[script, ...(codex?["--host=codex"]:[]), "--data-dir="+data],cwd,
    env:{...process.env,FUGATO_CLAUDE_BIN:path.join(root,"tests/fake-claude.mjs")}});
  t.after(async()=>{ await client.close(); fs.rmSync(cwd,{recursive:true,force:true}); });
  await client.connect(transport);
  const tools = (await client.listTools()).tools;
  const call = async (name, args, id=sid) => {
    const res=await client.callTool({name:name.startsWith("forum_")?name:prefix+name,arguments:args,_meta:meta(id)});
    assert.ok(!res.isError, res.content[0].text);
    return res.structuredContent;
  };
  const herdr = phase => {
    if (!process.env.HERDR_LINK_ROOT) return;
    execFileSync("python3",["-I","-B",path.join(root,"tests/check-herdr.py"),process.env.HERDR_LINK_ROOT,cwd,codex?"codex":"agy",phase],
      {stdio:"inherit"});
  };
  assert.equal(tools.find(t=>t.name===prefix+"open_live")._meta.ui.resourceUri,
    "ui://"+(codex?"codex-fugato":"anti-fugato")+"/live.html");
  await call("mode",{ action:"on",mode:"ultra",maxWorkers:3 });
  assert.equal((await call("mode",{action:"status"})).maxWorkers,3);
  assert.equal((await call("mode",{action:"status"},"other")).mode,null);
  assert.equal((await call("mode",{action:"off"})).mode,null);
  assert.ok((await call("models",{backend:"claude"})).models.some(m=>m.id==="opus"));
  await call("journal",{action:"add",type:"goal",title:"Scope the change",criteria:2,mode:"pair"});
  const q=await call("start",{title:"Inspect parser",prompt:"ask",backend:"claude",role:"scan",waitSec:5});
  assert.equal(q.status,"needs_answer",q.error || "Claude did not ask");
  assert.equal((await call("status",{},"other")).jobs.length,0);
  assert.equal((await call("journal",{action:"list"},"other")).entries.length,0);
  herdr("waiting");
  const done=await call("answer",{jobId:q.jobId,questionId:q.pendingQuestion.id,answer:"yes",waitSec:5});
  assert.equal(done.status,"completed");
  const resumed=await call("continue",{jobId:q.jobId,prompt:"read",waitSec:5});
  assert.equal(resumed.threadId,q.threadId);
  assert.equal(resumed.turnCount,2);
  await call("journal",{action:"add",type:"verdict",title:"Scope verified",jobIds:[q.jobId],verdict:"accepted",closed:"passed"});
  const live=await call("open_live",{focusJobId:q.jobId});
  assert.equal(live.jobs[0].backend,"claude");
  assert.equal(live.jobs[0].conversation.rootId,sid);
  assert.equal(live.focusJobId,q.jobId);
  herdr("done");
  const room=await call("forum_start",{goal:"Compare",seats:{critic:"claude",improver:"antigravity",conjecturer:"codex"}});
  assert.equal(room.members.length,3);
  assert.equal(room.members.find(m=>m.name==="critic").backend,"claude");
});
