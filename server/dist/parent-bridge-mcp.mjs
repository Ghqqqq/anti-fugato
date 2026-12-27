#!/usr/bin/env node
import { createRequire as __afCreateRequire } from "node:module"; const require = __afCreateRequire(import.meta.url);

// server/lib/bridge-definitions.mjs
import { WORKSPACE_READ_TOOLS } from "../fugato/workspace-read-tools.mjs";
import { WORKSPACE_WRITE_TOOLS } from "../fugato/workspace-write-tools.mjs";

// server/parent-bridge-mcp.mjs
import net from "node:net";
import process from "node:process";

// server/lib/version.mjs
import fs from "node:fs";
function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}
var VERSION = readVersion();

// server/lib/app-server-client.mjs
var MAX_INBOUND_FRAME_BYTES = 64 * 1024 * 1024;
var MAX_STDERR_BYTES = 64 * 1024;
function createJsonLineReader(onLine, onError) {
  let fragments = [];
  let bytes = 0;
  let stopped = false;
  const fail = (message, code) => {
    if (stopped) return;
    stopped = true;
    fragments = [];
    const err = Object.assign(new Error(message), { code });
    onError?.(err);
  };
  const read = (chunk) => {
    const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    for (let start = 0; !stopped && start < str.length; ) {
      const end = str.indexOf("\n", start);
      const part = str.slice(start, end < 0 ? str.length : end);
      bytes += Buffer.byteLength(part, "utf8");
      if (bytes > MAX_INBOUND_FRAME_BYTES) {
        fail("Codex JSONL frame exceeded inbound byte limit.", "CODEX_FRAME_TOO_LARGE");
        return;
      }
      if (end < 0) {
        fragments.push(part);
        return;
      }
      const line = fragments.length ? `${fragments.join("")}${part}` : part;
      fragments = [];
      bytes = 0;
      if (line.trim().length > 0) {
        onLine(line);
      }
      start = end + 1;
    }
  };
  read.stop = () => {
    stopped = true;
    fragments = [];
  };
  return read;
}

// server/parent-bridge-mcp.mjs
var ipcSocketPath = process.env.ANTI_FUGATO_IPC_SOCKET;
var ipcToken = process.env.ANTI_FUGATO_IPC_TOKEN;
var boundJobId = process.env.ANTI_FUGATO_JOB_ID || null;
var boundThreadId = process.env.ANTI_FUGATO_THREAD_ID || null;
var boundRoomId = process.env.ANTI_FUGATO_ROOM_ID || null;
var boundMemberName = process.env.ANTI_FUGATO_MEMBER_NAME || null;
var questionTimeoutMs = Math.max(
  15e3,
  Number(process.env.ANTI_FUGATO_QUESTION_TIMEOUT_MS) || 9e5
);
if (!ipcSocketPath || !ipcToken) {
  process.stderr.write("anti-fugato parent-bridge-mcp: missing IPC socket or token.\n");
  process.exit(2);
}
var ASK_PARENT_TOOL = {
  name: "ask_parent",
  description: "Ask the parent orchestrator a concise question when blocked by genuine ambiguity, missing requirements, or a decision outside your assigned scope. Execution pauses in the current turn until the parent replies.",
  inputSchema: {
    type: "object",
    required: ["question"],
    properties: {
      question: { type: "string", minLength: 1, maxLength: 4e3 },
      context: { type: "string", maxLength: 2e3 },
      options: { type: "array", maxItems: 6, items: { type: "string", maxLength: 200 } },
      kind: { type: "string", enum: ["question", "clarification", "decision", "approval"] }
    },
    additionalProperties: false
  },
  annotations: {
    title: "Ask Parent Agent",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false
  }
};
var FORUM_READ_TOOL = {
  name: "forum_read",
  description: "Read posts in your bound Fugato Roundtable forum. Peer posts stay sealed until you submit your independent initial record via forum_post.",
  inputSchema: {
    type: "object",
    properties: {
      after: { type: "integer", minimum: 0, description: "Only return posts with seq > after." },
      thread: { type: "integer", minimum: 1, description: "Filter to a specific thread root seq." },
      kind: { type: "string", enum: ["idea", "finding", "question", "request", "intent", "candidate", "decision"] },
      limit: { type: "integer", minimum: 1, maximum: 200 }
    },
    additionalProperties: false
  },
  annotations: {
    title: "Read Roundtable Forum",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  }
};
var FORUM_POST_TOOL = {
  name: "forum_post",
  description: "Post an entry to your bound Fugato Roundtable forum as your seated persona. First post unseals peer posts. Only the chair may post `decision`.",
  inputSchema: {
    type: "object",
    required: ["kind", "body"],
    properties: {
      kind: { type: "string", enum: ["idea", "finding", "question", "request", "intent", "candidate"] },
      title: { type: "string", maxLength: 160 },
      body: { type: "string", minLength: 1, maxLength: 4e3 },
      reply_to: { type: "integer", minimum: 1 },
      thread: { type: "integer", minimum: 1 },
      label: { type: "string", enum: ["hypothesis", "draft", "observed"] },
      refs: { type: "array", maxItems: 16, items: { type: "string", maxLength: 512 } },
      mentions: { type: "array", maxItems: 8, items: { type: "string", maxLength: 64 } }
    },
    additionalProperties: false
  },
  annotations: {
    title: "Post to Roundtable Forum",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false
  }
};
var exposed = process.env.FUGATO_BRIDGE_TOOLS?.split(",");
function availableTools() {
  if (exposed) return [ASK_PARENT_TOOL, FORUM_READ_TOOL, FORUM_POST_TOOL, ...WORKSPACE_READ_TOOLS, ...WORKSPACE_WRITE_TOOLS].filter((t) => exposed.includes(t.name));
  return boundRoomId && boundMemberName ? [ASK_PARENT_TOOL, FORUM_READ_TOOL, FORUM_POST_TOOL] : [ASK_PARENT_TOOL];
}
function send(msg) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}
`);
}
function sendIpc(payload, timeoutMs = 15e3) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: ipcSocketPath });
    let settled = false;
    let buffer = "";
    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
      }
      if (err) reject(err);
      else resolve(data);
    };
    const timer = setTimeout(() => {
      finish(new Error(`Parent IPC timed out after ${Math.round(timeoutMs / 1e3)}s.`));
    }, timeoutMs);
    timer.unref?.();
    socket.on("error", (err) => finish(new Error(`Parent IPC failed: ${err.message}`)));
    socket.on("connect", () => {
      socket.write(`${JSON.stringify({ token: ipcToken, jobId: boundJobId, ...payload })}
`, "utf8");
    });
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      const idx = buffer.indexOf("\n");
      if (idx >= 0) {
        const line = buffer.slice(0, idx);
        try {
          const reply = JSON.parse(line);
          if (reply.ok) {
            if (reply.notes?.length) {
              const text = "\n[Parent steering]\n" + reply.notes.join("\n");
              if (reply.result) reply.result.content.push({ type: "text", text });
              else if (reply.answer) reply.answer += text;
              else reply.text += text;
            }
            finish(null, reply);
          } else finish(new Error(reply.error || "Parent IPC request failed."));
        } catch (err) {
          finish(new Error(`Invalid IPC reply: ${err.message}`));
        }
      }
    });
    socket.on("close", () => {
      if (!settled) {
        finish(new Error("Parent IPC closed before returning a reply."));
      }
    });
  });
}
async function handleRequest(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    return send({
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "anti_fugato_parent", version: VERSION }
      }
    });
  }
  if (method === "notifications/initialized") return;
  if (method === "ping") return send({ id, result: {} });
  if (method === "tools/list") return send({ id, result: { tools: availableTools() } });
  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};
    const meta = params?._meta && typeof params._meta === "object" ? params._meta : {};
    if (exposed && !exposed.includes(toolName)) {
      return send({ id, result: { isError: true, content: [{ type: "text", text: "Tool is outside this worker profile." }] } });
    }
    if (exposed && toolName.startsWith("workspace_")) {
      try {
        const reply = await sendIpc({ type: "workspace", name: toolName, args });
        return send({ id, result: reply.result });
      } catch (err) {
        return send({ id, result: { isError: true, content: [{ type: "text", text: err.message }] } });
      }
    }
    if (toolName === "ask_parent") {
      const question = typeof args.question === "string" ? args.question.trim() : "";
      if (!question) {
        return send({ id, result: { isError: true, content: [{ type: "text", text: "ask_parent requires a non-empty `question`." }] } });
      }
      try {
        const reply = await sendIpc(
          {
            type: "ask_parent",
            jobId: boundJobId,
            threadId: boundThreadId,
            callId: typeof meta.callId === "string" ? meta.callId : null,
            turnId: typeof meta.turnId === "string" ? meta.turnId : null,
            question,
            context: typeof args.context === "string" ? args.context.trim() : null,
            options: Array.isArray(args.options) ? args.options.map(String).slice(0, 6) : null,
            kind: typeof args.kind === "string" ? args.kind : "question"
          },
          questionTimeoutMs
        );
        return send({
          id,
          result: {
            isError: false,
            content: [{ type: "text", text: `[Parent Answer (${reply.questionId})]
${reply.answer}` }]
          }
        });
      } catch (err) {
        return send({ id, result: { isError: true, content: [{ type: "text", text: `ask_parent failed: ${err.message}` }] } });
      }
    }
    if (toolName === "forum_read" && boundRoomId && boundMemberName) {
      try {
        const reply = await sendIpc({
          type: "forum_read",
          roomId: boundRoomId,
          memberName: boundMemberName,
          after: args.after,
          thread: args.thread,
          kind: args.kind,
          limit: args.limit
        });
        return send({ id, result: { isError: false, content: [{ type: "text", text: reply.text }] } });
      } catch (err) {
        return send({ id, result: { isError: true, content: [{ type: "text", text: `forum_read failed: ${err.message}` }] } });
      }
    }
    if (toolName === "forum_post" && boundRoomId && boundMemberName) {
      try {
        const reply = await sendIpc({
          type: "forum_post",
          roomId: boundRoomId,
          memberName: boundMemberName,
          kind: args.kind,
          title: args.title,
          body: args.body,
          replyTo: args.reply_to,
          thread: args.thread,
          label: args.label,
          refs: args.refs,
          mentions: args.mentions
        });
        return send({ id, result: { isError: false, content: [{ type: "text", text: reply.text }] } });
      } catch (err) {
        return send({ id, result: { isError: true, content: [{ type: "text", text: `forum_post failed: ${err.message}` }] } });
      }
    }
    return send({ id, result: { isError: true, content: [{ type: "text", text: `Unknown or unbound tool: ${toolName}` }] } });
  }
  if (id !== void 0) {
    send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}
var reader = createJsonLineReader(
  (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    void handleRequest(msg);
  },
  () => process.exit(1)
);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => reader(chunk));
process.stdin.on("end", () => process.exit(0));
