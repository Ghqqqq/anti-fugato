#!/usr/bin/env node
/**
 * Deterministic fake `codex app-server` for testing Anti-Fugato end-to-end,
 * including real stdio spawning of `parent-bridge-mcp.mjs` for `ask_parent`.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { createJsonLineReader } from "../server/lib/app-server-client.mjs";

let threadCounter = 0;
let turnCounter = 0;
const threads = new Map();
const activeTurns = new Map();
const gates = new Map();
const historyDir = process.argv[2] === "--history-dir" ? process.argv[3] : null;
if (historyDir) fs.mkdirSync(historyDir, { recursive: true });

function historyFile(threadId) {
  return path.join(historyDir, `${encodeURIComponent(threadId)}.json`);
}

function pause(method, phase, resume) {
  const gate = gates.get(method);
  if (!gate || gate.phase !== phase || gate.resume) return false;
  gate.resume = resume;
  send({ id: gate.id, result: {} });
  return true;
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function callParentBridgeTool(bridgeCfg, toolName, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bridgeCfg.command, bridgeCfg.args || [], {
      env: { ...process.env, ...(bridgeCfg.env || {}) },
      stdio: ["pipe", "pipe", "pipe"]
    });

    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(val);
    };

    const reader = createJsonLineReader(
      line => {
        const msg = JSON.parse(line);
        if (msg.id === 1) {
          child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);
          child.stdin.write(
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: {
                name: toolName,
                arguments: args,
                _meta: { callId: "call_fake_1" }
              }
            })}\n`
          );
        } else if (msg.id === 2) {
          if (msg.result?.isError) {
            done(new Error(msg.result?.content?.[0]?.text || `${toolName} returned error`));
          } else {
            done(null, msg.result?.content?.[0]?.text || "");
          }
        }
      },
      err => done(err)
    );

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => reader(chunk));
    child.once("error", err => done(err));
    child.once("exit", code => {
      if (!settled) done(new Error(`bridge exited early (${code})`));
    });

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-codex", version: "0.1.0" } }
      })}\n`
    );
  });
}

function callParentBridgeAskParent(bridgeCfg, question, options = ["Option A", "Option B"]) {
  return callParentBridgeTool(bridgeCfg, "ask_parent", { question, options, kind: "decision" });
}

function runTurn(threadId, turnId, text) {
  const thread = threads.get(threadId);
  const turnState = { threadId, turnId, steered: null, interrupted: false };
  activeTurns.set(turnId, turnState);

  send({ method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } });

  if (text.includes("ROUNDTABLE_POST")) {
    const bridgeCfg = thread?.config?.mcp_servers?.anti_fugato_parent;
    if (!bridgeCfg) {
      send({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "failed", error: { message: "No parent bridge configured" } } }
      });
      activeTurns.delete(turnId);
      return;
    }
    (async () => {
      const before = await callParentBridgeTool(bridgeCfg, "forum_read", {});
      const posted = await callParentBridgeTool(bridgeCfg, "forum_post", {
        kind: "finding",
        title: "Codex seat verified invariant",
        body: "Observed zero races after atomic rename.",
        label: "observed",
        refs: ["server/lib/forum.mjs:1"]
      });
      const after = await callParentBridgeTool(bridgeCfg, "forum_read", {});
      send({
        method: "item/completed",
        params: {
          threadId,
          turnId,
          item: {
            id: "msg_rt",
            type: "agentMessage",
            text: `BEFORE:\n${before}\nPOSTED:\n${posted}\nAFTER:\n${after}`
          }
        }
      });
      send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
      activeTurns.delete(turnId);
    })().catch(err => {
      send({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "failed", error: { message: err.message } } }
      });
      activeTurns.delete(turnId);
    });
    return;
  }

  if (text.includes("ASK_PARENT")) {
    const bridgeCfg = thread?.config?.mcp_servers?.anti_fugato_parent;
    if (!bridgeCfg) {
      send({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "failed", error: { message: "No parent bridge configured" } } }
      });
      activeTurns.delete(turnId);
      return;
    }
    callParentBridgeAskParent(bridgeCfg, "Should we preserve backward compatibility?")
      .then(answerText => {
        if (turnState.interrupted) return;
        send({
          method: "item/completed",
          params: {
            threadId,
            turnId,
            item: {
              id: "msg_qa",
              type: "agentMessage",
              text: `Completed using parent answer -> ${answerText}`
            }
          }
        });
        send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
        activeTurns.delete(turnId);
      })
      .catch(err => {
        if (turnState.interrupted) return;
        send({
          method: "turn/completed",
          params: { threadId, turn: { id: turnId, status: "failed", error: { message: err.message } } }
        });
        activeTurns.delete(turnId);
      });
    return;
  }

  if (text.includes("SLOW_STEER")) {
    turnState.onSteer = steerText => {
      send({
        method: "item/completed",
        params: {
          threadId,
          turnId,
          item: { id: "msg_steered", type: "agentMessage", text: `Applied steer: ${steerText}` }
        }
      });
      send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
      activeTurns.delete(turnId);
    };
    return;
  }

  if (text.includes("SLOW_CANCEL")) {
    // Wait indefinitely until turn/interrupt
    return;
  }

  // Standard fast turn with observed command + fileChange + token usage
  setTimeout(() => {
    if (turnState.interrupted) return;
    const prevTokens = thread.totalTokens || 0;
    thread.totalTokens = prevTokens + 1500;
    let summary = `Done on ${threadId}: ${text.slice(0, 80)}`;
    if (text.includes("PRODUCE_SENTINEL")) summary = `sentinel:${turnId}`;
    if (text.includes("READ_HISTORY")) summary = thread.history.join("\n");
    thread.history.push(summary);
    if (historyDir) {
      fs.writeFileSync(historyFile(threadId), JSON.stringify({ history: thread.history, totalTokens: thread.totalTokens }));
    }

    send({
      method: "item/started",
      params: {
        threadId,
        turnId,
        item: { id: "cmd_1", type: "commandExecution", command: "npm test", cwd: thread.cwd }
      }
    });
    send({
      method: "item/completed",
      params: {
        threadId,
        turnId,
        item: {
          id: "cmd_1",
          type: "commandExecution",
          command: "npm test",
          cwd: thread.cwd,
          exitCode: 0,
          durationMs: 42,
          status: "completed",
          aggregatedOutput: "2 passing"
        }
      }
    });
    send({
      method: "item/completed",
      params: {
        threadId,
        turnId,
        item: {
          id: "fc_1",
          type: "fileChange",
          status: "completed",
          changes: [
            {
              path: "src/parser.js",
              kind: { type: "update", move_path: null },
              diff: "@@ -1,2 +1,3 @@\n-old\n+new1\n+new2\n"
            }
          ]
        }
      }
    });
    send({
      method: "thread/tokenUsage/updated",
      params: {
        threadId,
        turnId,
        tokenUsage: {
          total: {
            inputTokens: Math.floor(thread.totalTokens * 0.7),
            cachedInputTokens: 200,
            outputTokens: Math.floor(thread.totalTokens * 0.3),
            reasoningOutputTokens: 100,
            totalTokens: thread.totalTokens
          },
          last: {
            inputTokens: 1050,
            cachedInputTokens: 200,
            outputTokens: 450,
            reasoningOutputTokens: 100,
            totalTokens: 1500
          }
        }
      }
    });
    send({
      method: "item/completed",
      params: {
        threadId,
        turnId,
        item: {
          id: `msg_${turnId}`,
          type: "agentMessage",
          text: summary
        }
      }
    });
    send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
    activeTurns.delete(turnId);
  }, 30);
}

const reader = createJsonLineReader(
  function receive(line) {
    const msg = JSON.parse(line);
    const { id, method, params } = msg;

    if (method === "fake/hold") {
      gates.set(params.method, { id, phase: params.phase || "request" });
      return;
    }
    if (method === "fake/release") {
      const gate = gates.get(params.method);
      gates.delete(params.method);
      gate.resume();
      return send({ id, result: {} });
    }
    if (method === "fake/notify") {
      for (const event of params.events) send(event);
      return send({ id, result: {} });
    }
    if (method === "fake/history") return send({ id, result: threads.get(params.threadId)?.history || [] });
    if (pause(method, "request", () => receive(line))) return;
    const reply = result => {
      const respond = () => send({ id, result });
      if (!pause(method, "reply", respond)) respond();
    };

    if (method === "initialize") {
      return send({ id, result: { userAgent: "fake-codex/0.1.0" } });
    }
    if (method === "initialized") {
      return;
    }
    if (method === "model/list") {
      return send({
        id,
        result: {
          data: [
            {
              id: "gpt-6.2-sol",
              displayName: "GPT-6.2 Sol",
              isDefault: true,
              supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }]
            },
            {
              id: "gpt-6.2-astra",
              displayName: "GPT-6.2 Astra",
              isDefault: false,
              supportedReasoningEfforts: [{ reasoningEffort: "high" }, { reasoningEffort: "xhigh" }]
            }
          ]
        }
      });
    }
    if (method === "thread/start") {
      const threadId = `thr_fake_${process.pid}_${++threadCounter}`;
      threads.set(threadId, {
        id: threadId,
        cwd: params?.cwd || process.cwd(),
        config: params?.config || {},
        history: [],
        totalTokens: 0
      });
      return reply({ thread: { id: threadId } });
    }
    if (method === "thread/resume") {
      const threadId = params?.threadId;
      const saved = historyDir && fs.existsSync(historyFile(threadId))
        ? JSON.parse(fs.readFileSync(historyFile(threadId), "utf8"))
        : threads.get(threadId);
      threads.set(threadId, {
        id: threadId,
        cwd: params?.cwd || process.cwd(),
        config: params?.config || {},
        history: saved?.history || [],
        totalTokens: saved?.totalTokens || 0
      });
      return reply({ thread: { id: threadId } });
    }
    if (method === "turn/start") {
      const threadId = params?.threadId;
      const turnId = `turn_fake_${process.pid}_${++turnCounter}`;
      const text = params?.input?.[0]?.text || "";
      reply({ turn: { id: turnId } });
      runTurn(threadId, turnId, text);
      return;
    }
    if (method === "turn/steer") {
      const turnState = activeTurns.get(params?.expectedTurnId);
      const steerText = params?.input?.[0]?.text || "";
      if (!turnState) {
        return send({ id, error: { code: -32000, message: "No matching active turn" } });
      }
      reply({ turnId: turnState.turnId });
      turnState.onSteer?.(steerText);
      return;
    }
    if (method === "turn/interrupt") {
      const turnState = activeTurns.get(params?.turnId);
      reply({});
      if (turnState) {
        turnState.interrupted = true;
        send({
          method: "turn/completed",
          params: { threadId: turnState.threadId, turn: { id: turnState.turnId, status: "interrupted" } }
        });
        activeTurns.delete(turnState.turnId);
      }
      return;
    }
    if (method === "review/start") {
      const threadId = params?.threadId;
      const turnId = `turn_rev_${process.pid}_${++turnCounter}`;
      activeTurns.set(turnId, { threadId, turnId });
      reply({ turn: { id: turnId } });
      setTimeout(() => {
        if (!activeTurns.delete(turnId)) return;
        send({ method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } });
        send({
          method: "item/completed",
          params: {
            threadId,
            turnId,
            item: { id: "rev_1", type: "exitedReviewMode", review: "Native review: 0 high-severity issues found." }
          }
        });
        send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
      }, 25);
      return;
    }
    if (id !== undefined) {
      send({ id, error: { code: -32601, message: `Unknown method: ${method}` } });
    }
  },
  () => process.exit(1)
);

process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => reader(chunk));
process.stdin.on("end", () => process.exit(0));
