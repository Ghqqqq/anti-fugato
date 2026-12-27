import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { runClaude } from "./claude-print.mjs";
import { executable } from "./providers.mjs";
import { runAntigravityTurn, commandResult, changedPaths, failedPermissionCheck } from "../fugato/antigravity.mjs";
import { WORKSPACE_READ_TOOL_NAMES, callWorkspaceReadTool } from "../fugato/workspace-read-tools.mjs";
import { WORKSPACE_WRITE_TOOL_NAMES, callWorkspaceWriteTool } from "../fugato/workspace-write-tools.mjs";
import { parseActionApprovalAnswer } from "../fugato/server-requests.mjs";
import { parseStructuredReport, redactCommandCredentials, redactReportText } from "../fugato/worker-report.mjs";
import { truncateText } from "./report.mjs";

async function runGemini(ctx) {
  const { job, bridge, signal } = ctx;
  const { env, ...server } = bridge.server;
  const queued = [];
  ctx.steer = (text, id) => queued.push({ id, text });
  ctx.drain = () => queued.splice(0);
  const res = await runAntigravityTurn(job.cwd, {
    signal, prompt: ctx.prompt, developerInstructions: job.instructions.replaceAll("anti_fugato_parent", bridge.name), sandbox: job.sandbox,
    resumeThreadId: job.threadId, jobId: job.id, executable: ctx.bin,
    model: job.model, effort: job.effort, modelDefault: job.modelDefault, effortDefault: job.effortDefault,
    env: { ...process.env, FUGATO_APPROVAL_STATE: ctx.dataDir },
    parentBridge: { serverName: bridge.name, tools: bridge.tools, backend: job.backend, roundtable: Boolean(job.roundtable),
      servers: [{ ...server, name: bridge.name, env: Object.entries(env).map(([name, value]) => ({ name, value })) }] },
    onSession: ctx.session,
    onApprovalRequest: ctx.approve,
    async queueNote(text, { source, deliveryId }) {
      queued.push({ id: deliveryId, text, source });
      return { status: "queued" };
    },
    drainNotes: ctx.drain,
    onProgress({ activity = [] }) {
      for (const a of activity) {
        if (a.type === "agentMessage") ctx.item("completed", { type: "agentMessage", text: a.body || a.text });
        if (a.type === "plan") ctx.activity("plan", a.steps.join(" · "));
        if (a.type === "permissionAutoDenied") ctx.activity("denied", a.text);
      }
    },
    onTool(tool, diffs, permission, lifecycle) {
      const id = tool.toolCallId;
      if (permission === "denied" || failedPermissionCheck(tool)) return;
      if (tool.kind === "execute") {
        const item = commandResult(tool);
        if (item.command && tool.status !== "cancelled") {
          ctx.item(lifecycle, { ...item, command: redactCommandCredentials(item.command),
            aggregatedOutput: redactReportText(String(item.aggregatedOutput || "")) });
        }
      } else if (tool.status === "completed" && (diffs.length || ["edit","delete","move"].includes(tool.kind))) {
        const changes = changedPaths(tool, diffs).map(path => ({ path, kind: tool.kind === "delete" ? "delete" : "update" }));
        ctx.item("completed", { id, type: "fileChange", changes });
      } else ctx.item(lifecycle, { id, type: "mcpToolCall", server: "agy", tool: tool.name || tool.kind, status: tool.status });
    }
  });
  if (res.notice) ctx.activity("notice", res.notice);
  job.deniedActions = res.deniedActions ?? [];
  const missing = new Set(res.unconsumedSteers?.map(m => m.id));
  for (const note of job.steers) if (note.delivery === "queued" && !missing.has(note.id)) ctx.delivered(note.id);
  job.usage = res.usage || null;
  if (res.turnStatus !== "completed" || res.blockers?.length) {
    throw new Error(res.error?.message || res.blockers?.map(b => b.message).join("\n") || res.stopReason);
  }
  const report = parseStructuredReport(res.finalMessage);
  if (report && report.status !== "completed") throw new Error(report.question || report.summary || report.status);
  return { text: report?.summary || res.finalMessage, usage: res.usage };
}

// One disposable driver per turn. Capabilities never enter a job file. Neither
// errors from a sibling provider nor late frames may mutate a replacement turn.
export function launchExternal(runtime, job, prompt, config) {
  const generation = job.turnCount;
  const controller = new AbortController();
  const { signal } = controller;
  const token = randomBytes(24).toString("hex");
  const tools = [...WORKSPACE_READ_TOOL_NAMES, ...(job.sandbox === "read-only" ? [] : WORKSPACE_WRITE_TOOL_NAMES),
    ...(job.enableAskParent ? ["ask_parent"] : []), ...(job.roundtable ? ["forum_read","forum_post"] : [])];
  const bridge = {
    name: job.backend === "antigravity" ? "fugato_" + randomBytes(6).toString("hex") : "anti_fugato_parent", tools,
    server: { command: config.command, args: config.args, env: {
      ...config.env, ANTI_FUGATO_IPC_TOKEN: token, FUGATO_BRIDGE_TOOLS: tools.join(",")
    } }
  };
  const current = () => !signal.aborted && runtime._isLocal(job) && job.turnCount === generation &&
    !job._cancelRequested && ["running","needs_answer","queued"].includes(job.status);
  function save(type) {
    job.updatedAt = new Date().toISOString();
    if (!runtime._persistAndNotify(job, type, generation)) controller.abort();
  }
  function activity(type, summary, extra = {}) {
    if (!current()) return;
    runtime._appendActivity(job, { type, summary: truncateText(redactReportText(summary), 500), ...extra });
    save("activity");
  }
  function item(lifecycle, item) {
    if (current()) runtime._applyNotification(job, "item/" + lifecycle, { item });
  }
  function session(info) {
    if (!current()) throw new Error("Worker lost ownership before submission.");
    if (job.threadId && info.threadId !== job.threadId) throw new Error("Unexpected provider session.");
    Object.assign(job, info);
    if (job.status === "queued") job.status = "running";
    save("started");
  }
  function delivered(id) {
    const steer = job.steers.find(s => s.id === id);
    if (steer && current()) { steer.delivery = "delivered"; save("activity"); }
  }
  function approve(req) {
    if (!current() || req.signal.aborted) return { decision: "deny" };
    return new Promise(resolve => {
      // Reuse the pending-question timeout, cancellation and generation checks.
      const channel = new EventEmitter();
      const abort = () => { channel.emit("close"); resolve({ decision: "deny" }); };
      req.signal.addEventListener("abort", abort, { once: true });
      channel.end = line => {
        req.signal.removeEventListener("abort", abort);
        const reply = JSON.parse(line);
        resolve(parseActionApprovalAnswer(reply.answer, req.options));
      };
      runtime._handleAskParent({ jobId: job.id, kind: "action-approval", question: req.question, options: req.options }, channel);
    });
  }
  const ctx = { job, signal, prompt, bridge, session, activity, item, delivered, approve, dataDir: runtime.dataDir };
  const driver = {
    token, job, tools, controller,
    steer(text) {
      if (!current() || !ctx.steer) throw new Error("Worker is no longer accepting steering.");
      const id = randomUUID();
      ctx.steer(text, id);
      job.steers.push({ id, message: text, delivery: "queued", ts: new Date().toISOString() });
      activity("steer", "Steering queued for this turn.", { itemId: id });
      return id;
    },
    notes() {
      const notes = ctx.drain?.() || [];
      for (const note of notes) delivered(note.id);
      return notes.map(n => n.text);
    },
    async workspace(name, args) {
      if (!current() || !tools.includes(name)) throw new Error("Tool unavailable for this turn.");
      if (WORKSPACE_READ_TOOL_NAMES.includes(name)) return callWorkspaceReadTool(name, args, job.cwd);
      if (!WORKSPACE_WRITE_TOOL_NAMES.includes(name)) throw new Error("Unknown workspace tool.");
      if (!runtime._canDispatch(job, generation)) throw new Error("Turn has ended.");
      const { result, fileChange } = callWorkspaceWriteTool(name, args, job.cwd);
      if (fileChange) item("completed", { type: "fileChange", id: randomUUID(),
        changes: [{ ...fileChange, kind: fileChange.kind === "create" ? "add" : "update" }] });
      return result;
    }
  };
  runtime.external.set(job.id, driver);
  driver.done = (async () => {
    let problem;
    try {
      ctx.bin = executable(job.backend, runtime.bins[job.backend]);
      const result = await (job.backend === "claude" ? runClaude(ctx) : runGemini(ctx));
      if (!current()) return;
      if (!result.text?.trim()) throw new Error("Worker ended without a final report.");
      job.summary = truncateText(redactReportText(result.text), 65536);
      job.usage = result.usage || null;
    } catch (err) {
      problem = truncateText(redactReportText(err.message || String(err)), 3000);
    } finally {
      if (runtime.external.get(job.id) === driver) runtime.external.delete(job.id);
      for (const note of job.steers) if (note.delivery === "queued") note.delivery = "unconfirmed";
      if (current()) runtime._applyNotification(job, "turn/completed", { turn: {
        status: problem ? "failed" : "completed", error: problem ? { message: problem } : null
      } });
    }
  })();
  driver.done.catch(err => process.stderr.write("Fugato could not finalize a worker: " + redactReportText(String(err.message)) + "\n"));
}
