#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
import { once } from "node:events";
const argv = process.argv;
const arg = key => argv[argv.indexOf(key) + 1];
if (argv.includes("--version")) { console.log("test CLI"); process.exit(); }
for (const option of ["-p","--verbose","--strict-mcp-config","--restricted","--permission-prompt-tool"]) assert.ok(argv.includes(option));
for (const option of ["--input-format","--output-format"]) assert.equal(arg(option), "stream-json");
assert.ok(!argv.includes("--dangerously-skip-permissions"));
const resuming = argv.includes("--resume");
const sid = arg(resuming ? "--resume" : "--session-id");
const cfg = JSON.parse(fs.readFileSync(arg("--mcp-config"))).mcpServers.anti_fugato_parent;
function send(type, fields) { console.log(JSON.stringify({ type, session_id: sid, ...fields })); }
const input = readline.createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const next = async () => JSON.parse((await lines.next()).value);
const initial = await next();
assert.equal(initial.session_id, sid);
const task = initial.message.content;
send("system", {subtype:"init",model:"claude-fixture"});
if (task === "foreign") send("system", {session_id:"different",subtype:"init"});
if (task === "exit") process.exit(2);
if (task === "hold") await new Promise(() => {});
if (task === "steer") {
  send("assistant", {message:{content:[{type:"text",text:"Ready"}]}});
  const note = await next();
  assert.equal(note.message.content, "追加中文");
  send("user", {uuid:note.uuid, message:note.message, isReplay:true});
}
if (task === "permission") {
  send("control_request", {request_id:"control",request:{subtype:"can_use_tool",tool_name:"Bash",tool_use_id:"call", input:{command:"npm test"}}});
  const response = await next();
  assert.equal(response.response.response.behavior, "allow");
  send("assistant", {message:{content:[{type:"tool_use",name:"Bash",id:"call",input:{command:"npm test"}}]}});
  send("user", {message:{content:[{type:"tool_result",tool_use_id:"call",content:"ok"}]}, tool_use_result:{stdout:"ok"}});
}
if (["ask","seat","edit","read"].includes(task)) {
  const proc = spawn(cfg.command, cfg.args, {env:{...process.env,...cfg.env},stdio:["pipe","pipe","inherit"]});
  const out = readline.createInterface({input:proc.stdout});
  async function rpc(method, name, args) {
    proc.stdin.write(JSON.stringify({jsonrpc:"2.0",id:1,method,params:{name,arguments:args}})+"\n");
    const result = JSON.parse((await once(out,"line"))[0]).result;
    assert.ok(!result.isError, JSON.stringify(result));
    return result;
  }
  try {
    const tools = (await rpc("tools/list")).tools.map(t=>t.name);
    const call = (name,args)=>rpc("tools/call",name,args);
    if (task === "ask") assert.match(JSON.stringify(await call("ask_parent",{question:"Decision?"})),/yes/);
    if (task === "seat") {
      await call("forum_post",{kind:"idea",title:"proposal",body:"Claude opening"});
      assert.match(JSON.stringify(await call("forum_read",{})),/Claude opening/);
    }
    if (task === "read") {
      assert.ok(!tools.includes("workspace_write"));
      assert.ok(!arg("--tools").includes("Bash"));
      await call("workspace_list",{});
    }
    if (task === "edit") await call("workspace_write",{path:"out.txt",content:"ok\n",mode:"create"});
  } finally { proc.stdin.end(); }
}
send("result", {subtype:"success",result:resuming?"Resumed "+sid:"Finished "+task,
  usage:{input_tokens:10,cache_creation_input_tokens:1,cache_read_input_tokens:4,output_tokens:3}});
