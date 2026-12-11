import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER_SCRIPT = fileURLToPath(new URL("../server/index.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fake-codex-app-server.mjs", import.meta.url));

test("MCP Server exposes model tools, app-only tools, and ui:// Live App resource", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-mcp-data-"));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-mcp-work-"));

  // Spawn a tiny wrapper script that points ANTI_FUGATO_CODEX_BIN to node and passes fake script
  const wrapperBin = path.join(dataDir, "fake-codex-bin.mjs");
  fs.writeFileSync(
    wrapperBin,
    `#!/usr/bin/env node\nimport { spawnSync } from "node:child_process";\nconst r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(FAKE_CODEX)}], { stdio: "inherit" });\nprocess.exit(r.status ?? 0);\n`,
    { mode: 0o755 }
  );

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_SCRIPT, `--data-dir=${dataDir}`],
    env: {
      ...process.env,
      ANTI_FUGATO_CODEX_BIN: wrapperBin
    }
  });

  const client = new Client({ name: "anti-fugato-test-client", version: "0.1.0" }, {});
  await client.connect(transport);

  t.after(async () => {
    await client.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  // 1. Check tools & MCP App metadata
  const { tools } = await client.listTools();
  const byName = new Map(tools.map(tool => [tool.name, tool]));

  for (const expected of [
    "codex_start",
    "codex_wait",
    "codex_continue",
    "codex_steer",
    "codex_answer",
    "codex_review",
    "codex_status",
    "codex_cancel",
    "codex_models",
    "codex_journal",
    "codex_open_live",
    "forum_start",
    "forum_read",
    "forum_post",
    "forum_close"
  ]) {
    assert.ok(byName.has(expected), `Missing model tool: ${expected}`);
  }

  const openLive = byName.get("codex_open_live");
  assert.equal(openLive._meta?.ui?.resourceUri, "ui://anti-fugato/live.html");
  const entrypoints = openLive._meta?.["com.google.antigravity/ui"]?.entrypoints || [];
  assert.ok(entrypoints.some(e => e.type === "aux_pane"));
  assert.ok(entrypoints.some(e => e.type === "global"));

  const appPoll = byName.get("app_poll_state");
  assert.deepEqual(appPoll._meta?.ui?.visibility, ["app"]);

  // 2. Check UI resource
  const { resources } = await client.listResources();
  const liveRes = resources.find(r => r.uri === "ui://anti-fugato/live.html");
  assert.ok(liveRes, "ui://anti-fugato/live.html resource missing");
  assert.equal(liveRes.mimeType, "text/html;profile=mcp-app");

  const readRes = await client.readResource({ uri: "ui://anti-fugato/live.html" });
  const html = readRes.contents[0]?.text || "";
  assert.match(html, /Anti-Fugato/);
  assert.ok(Buffer.byteLength(html, "utf8") < 10 * 1024 * 1024);
  assert.equal((html.match(/<!doctype/gi) || []).length, 1, "HTML bundle should contain exactly one doctype");
  const scriptMatch = html.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(scriptMatch?.[1], "HTML bundle must contain inline script");
  assert.doesNotThrow(() => new Function(scriptMatch[1]), "Inline MCP App JS must parse cleanly");

  // 3. Call codex_start with waitSec -> finishes in one call
  const runRes = await client.callTool({
    name: "codex_start",
    arguments: { prompt: "Verify MCP tool path", cwd: workDir, role: "implement", waitSec: 10 }
  });
  assert.equal(runRes.isError, undefined);
  assert.equal(runRes.structuredContent.status, "completed");
  assert.equal(runRes.structuredContent.evidence.commandsRan.length, 1);

  // 4. Journal add & list
  const jAdd = await client.callTool({
    name: "codex_journal",
    arguments: {
      action: "add",
      cwd: workDir,
      type: "verdict",
      title: "Parser fix accepted",
      body: "All tests passed with exit 0.",
      verdict: "accepted",
      jobIds: [runRes.structuredContent.jobId]
    }
  });
  assert.equal(jAdd.isError, undefined);

  // 5. Roundtable MCP tools
  const rtStart = await client.callTool({
    name: "forum_start",
    arguments: { goal: "Compare caching strategies", cwd: workDir, intensity: "light" }
  });
  assert.equal(rtStart.isError, undefined);
  const roomId = rtStart.structuredContent.roomId;
  assert.ok(roomId);

  const rtPost = await client.callTool({
    name: "forum_post",
    arguments: {
      roomId,
      asMember: "improver",
      kind: "idea",
      title: "LRU cache in memory",
      body: "Bound memory to 256 entries.",
      label: "hypothesis",
      refs: ["server/index.mjs:1"]
    }
  });
  assert.equal(rtPost.isError, undefined);

  const rtChairPost = await client.callTool({
    name: "app_forum_post",
    arguments: { roomId, kind: "decision", title: "Proceed with LRU", body: "Accepted.", replyTo: 1 }
  });
  assert.equal(rtChairPost.isError, undefined);

  // 6. App poll sees job, room, and journal
  const pollRes = await client.callTool({ name: "app_poll_state", arguments: {} });
  assert.equal(pollRes.structuredContent.jobs.length, 1);
  assert.equal(pollRes.structuredContent.rooms.length, 1);
  assert.equal(pollRes.structuredContent.rooms[0].postCount, 2);
  assert.equal(pollRes.structuredContent.journal.length, 1);

  // 7. Host diagnostics: client info and tool-call metadata shapes, never arguments
  await client.callTool({
    name: "app_report_host_context",
    arguments: { context: { theme: "dark", toolInfo: { id: 7 }, styles: { variableCount: 40 } } }
  });
  const diag = JSON.parse(fs.readFileSync(path.join(dataDir, "diagnostics", "host-metadata.json"), "utf8"));
  assert.equal(diag.clients[0].clientInfo.name, "anti-fugato-test-client");
  const startCall = diag.toolCalls.find(c => c.tool === "codex_start");
  assert.ok(startCall, "codex_start call shape not recorded");
  assert.ok(startCall.extraKeys.includes("requestId"));
  assert.doesNotMatch(JSON.stringify(diag), /Verify MCP tool path/);
  assert.equal(diag.hostContexts[0].context.toolInfo.id, 7);
});
