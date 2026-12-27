import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { launchExternal } from "./external-turn.mjs";
import { executable, externalModels, profileFor, providerName } from "./providers.mjs";
import { parseActionApprovalAnswer } from "../fugato/server-requests.mjs";
import { CodexAppServerClient } from "./app-server-client.mjs";
import { storedConversation, withRoot } from "./conversation.mjs";
import { ForumStore, formatForumReadText } from "./forum.mjs";
import { buildAdversarialReviewPrompt, resolveReviewTarget } from "./git-review.mjs";
import { WorkerNameAllocator } from "./names.mjs";
import {
  buildReportV2,
  stripTerminalControl,
  truncateText,
  WORKER_DEVELOPER_INSTRUCTIONS
} from "./report.mjs";
import { BUILTIN_ROLES } from "./roles.mjs";
import { buildMemberSystemInstructions } from "./roundtable-personas.mjs";
import { InstanceRegistry } from "./instances.mjs";
import { LockBusyError, StateStore, summarizeJobForIndex } from "./state-store.mjs";

const BUNDLED_BRIDGE_SCRIPT = fileURLToPath(new URL("./parent-bridge-mcp.mjs", import.meta.url));
const DEV_BRIDGE_SCRIPT = fileURLToPath(new URL("../parent-bridge-mcp.mjs", import.meta.url));
const PARENT_BRIDGE_SCRIPT = fs.existsSync(BUNDLED_BRIDGE_SCRIPT)
  ? BUNDLED_BRIDGE_SCRIPT
  : DEV_BRIDGE_SCRIPT;
const PARENT_BRIDGE_SERVER = "anti_fugato_parent";
const MAX_WAIT_SEC = 120;
const DEFAULT_WAIT_SEC = 45;
const QUESTION_TIMEOUT_MS = 900_000;
const ACTIVE_STATUSES = new Set(["running", "queued", "needs_answer"]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
const ORPHAN_SWEEP_MS = 10_000;
const RECONCILE_INDEX_MS = 60_000;
const MAX_RETIRED_TURNS = 16;
const FOREIGN_WAIT_POLL_MS = 1_000;

function countDiffLines(diffText) {
  if (typeof diffText !== "string" || !diffText) return { added: 0, removed: 0 };
  let added = 0;
  let removed = 0;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

function summarizeCommand(cmd) {
  const s = stripTerminalControl(String(cmd ?? "")).replace(/\s+/g, " ").trim();
  return s.length > 96 ? `${s.slice(0, 93)}...` : s;
}

function nowIso() {
  return new Date().toISOString();
}

function turnConversation(conversation, roots = []) {
  return {
    conversation: storedConversation(conversation),
    conversationRoots: withRoot(roots, conversation?.rootId)
  };
}

function belongsTo(job, conversation) {
  return Boolean(conversation?.rootId && job.conversationRoots?.includes(conversation.rootId));
}

function newestFirst(left, right) {
  return String(right.updatedAt || "").localeCompare(String(left.updatedAt || ""));
}

function recentUnion(all, scoped, limit) {
  return [...new Set([...all.slice(0, limit), ...scoped.slice(0, limit)])];
}

function liveCounts(jobs, rooms) {
  return {
    running: jobs.filter(job => job.status === "running" || job.status === "queued").length,
    needsAnswer: jobs.filter(job => job.status === "needs_answer").length,
    openRooms: rooms.filter(room => room.status === "open").length,
    total: jobs.length
  };
}

export class CodexRuntime extends EventEmitter {
  constructor(options = {}) {
    super();
    this.host = options.host === "codex" ? "codex" : "antigravity";
    this.toolPrefix = this.host === "codex" ? "fugato" : "codex";
    this.defaultBackend = this.host === "codex" ? "claude" : "codex";
    this.external = new Map();
    this.bins = { claude: options.claudeBin, antigravity: options.agyBin };
    this.dataDir = path.resolve(
      options.dataDir ||
        (this.host === "codex" ? path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "plugin_data", "codex-fugato") : process.env.ANTI_FUGATO_DATA_DIR) ||
        path.join(os.homedir(), ".gemini", "anti-fugato-data")
    );
    this.codexBin = options.codexBin || process.env.ANTI_FUGATO_CODEX_BIN || "codex";
    this.codexArgs = options.codexArgs || ["app-server"];
    this.codexHome = options.codexHome || process.env.ANTI_FUGATO_CODEX_HOME || null;
    this.questionTimeoutMs = options.questionTimeoutMs || QUESTION_TIMEOUT_MS;

    this.store = new StateStore(this.dataDir);
    this.forum = new ForumStore(this.dataDir);
    this.forum.defaultBackend = this.defaultBackend;
    this.store.reconcileIndex();
    this._lastReconcileAt = Date.now();
    const existingNames = this.store.listIndex().map(j => j.workerName).filter(Boolean);
    this.nameAllocator = new WorkerNameAllocator(existingNames);

    // Several server processes (one per Antigravity client) can share this data
    // directory. `this.jobs` holds only the jobs this process drives; everything else
    // is read from disk, and only jobs whose owning process is gone are interrupted.
    this.instances = new InstanceRegistry(this.dataDir, options.instanceOptions);
    this.instances.start();
    this.owner = this.instances.self;
    this.instanceId = this.owner.instanceId;
    this._lastSweepAt = 0;

    /** @type {Map<string, any>} */
    this.jobs = new Map();
    /** @type {Map<string, string>} threadId -> active jobId */
    this.threadToJob = new Map();
    this.retiredTurns = new Map();
    this.pendingStarts = new Map();
    this.interrupts = new WeakMap();
    /** @type {Map<string, { resolve: Function, reject: Function, question: any, timer: any }>} */
    this.pendingQuestionResolvers = new Map();

    this._sweepOrphans(true);

    this.client = null;
    this.connectPromise = null;
    this.loadedThreads = new Set();
    this.modelsCache = null;

    this.ipcServer = null;
    this.ipcSocketPath = null;
    this.ipcToken = crypto.randomBytes(24).toString("hex");
  }

  async ensureIpcServer() {
    if (this.ipcServer) return this.ipcSocketPath;
    // Concurrent dispatches share one start-up; a second server would leak.
    this.ipcStarting ??= this._startIpcServer().finally(() => {
      this.ipcStarting = null;
    });
    return this.ipcStarting;
  }

  async _startIpcServer() {
    // Keep socket path short (macOS sun_path limit is 104 bytes)
    const sockDir = path.join(os.tmpdir(), "anti-fugato-ipc");
    fs.mkdirSync(sockDir, { recursive: true, mode: 0o700 });
    const sockPath = path.join(sockDir, `af-${process.pid}-${crypto.randomBytes(4).toString("hex")}.sock`);
    try {
      fs.unlinkSync(sockPath);
    } catch {
      // ignore
    }

    await new Promise((resolve, reject) => {
      const server = net.createServer(socket => this._handleIpcConnection(socket));
      server.once("error", reject);
      server.listen(sockPath, () => {
        try {
          fs.chmodSync(sockPath, 0o600);
        } catch {
          // ignore
        }
        this.ipcServer = server;
        this.ipcSocketPath = sockPath;
        resolve();
      });
    });

    return this.ipcSocketPath;
  }

  _handleIpcConnection(socket) {
    let buffer = "";
    socket.on("error", () => socket.destroy());
    socket.setEncoding("utf8");
    const read = chunk => {
      buffer += chunk;
      if (buffer.length > 4 * 1024 * 1024) return socket.destroy();
      const idx = buffer.indexOf("\n");
      if (idx < 0) return;
      socket.off("data", read);
      const line = buffer.slice(0, idx);
      buffer = "";

      let req;
      try {
        req = JSON.parse(line);
      } catch {
        socket.end(`${JSON.stringify({ ok: false, error: "Invalid JSON" })}\n`);
        return;
      }

      const driver = this.external.get(req?.jobId);
      if (driver && driver.token === req.token && !driver.controller.signal.aborted && this._isLocal(driver.job)) {
        const name = req.type === "workspace" ? req.name : req.type;
        if (!driver.tools.includes(name) || driver.job._cancelRequested ||
            (req.type.startsWith("forum_") && (driver.job.roundtable?.roomId !== req.roomId || driver.job.roundtable?.memberName !== req.memberName))) {
          return socket.end(JSON.stringify({ ok: false, error: "Unbound bridge operation." }) + "\n");
        }
        const end = socket.end.bind(socket);
        socket.end = line => {
          const response = JSON.parse(line);
          if (response.ok) response.notes = driver.notes();
          return end(JSON.stringify(response) + "\n");
        };
        if (req.type === "workspace") {
          void driver.workspace(name, req.args).then(result => socket.end(JSON.stringify({ok: true, result})),
            err => socket.end(JSON.stringify({ok: false, error: err.message})));
          return;
        }
      } else if (!req || req.token !== this.ipcToken) {
        socket.end(`${JSON.stringify({ ok: false, error: "Unauthorized IPC token" })}\n`);
        return;
      }

      if (req.type === "ask_parent") {
        this._handleAskParent(req, socket);
      } else if (req.type === "forum_read") {
        try {
          const res = this.forum.read({
            roomId: req.roomId,
            viewerKind: "member",
            viewerName: req.memberName,
            after: req.after,
            thread: req.thread,
            kind: req.kind,
            limit: req.limit
          });
          socket.end(`${JSON.stringify({ ok: true, text: formatForumReadText(res), data: res })}\n`);
        } catch (err) {
          socket.end(`${JSON.stringify({ ok: false, error: err?.message || "forum_read failed" })}\n`);
        }
      } else if (req.type === "forum_post") {
        try {
          const res = this.forum.post({
            roomId: req.roomId,
            authorKind: "member",
            authorName: req.memberName,
            kind: req.kind,
            title: req.title,
            body: req.body,
            replyTo: req.replyTo,
            thread: req.thread,
            label: req.label,
            refs: req.refs,
            mentions: req.mentions
          });
          this.emit("change", { type: "forum_post", roomId: req.roomId, seq: res.post.seq });
          const text = `Posted #${res.post.seq} (${res.post.kind}) as ${res.post.author.name}${res.post.initial ? " [first record — peer posts are now unsealed]" : ""}.`;
          socket.end(`${JSON.stringify({ ok: true, text, post: res.post })}\n`);
        } catch (err) {
          socket.end(`${JSON.stringify({ ok: false, error: err?.message || "forum_post failed" })}\n`);
        }
      } else {
        socket.end(`${JSON.stringify({ ok: false, error: `Unknown IPC request type: ${req.type}` })}\n`);
      }
    };
    socket.on("data", read);
  }

  _handleAskParent(req, socket) {
    const job = this._resolveActiveJobForBridge(req.jobId, req.threadId);
    if (!job) {
      socket.end(`${JSON.stringify({ ok: false, error: "No active job found for ask_parent." })}\n`);
      return;
    }

    if (this.pendingQuestionResolvers.has(job.id)) {
      socket.end(`${JSON.stringify({ ok: false, error: "Another question is already pending for this job." })}\n`);
      return;
    }

    const questionId = `q_${crypto.randomBytes(4).toString("hex")}`;
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + this.questionTimeoutMs).toISOString();
    const questionObj = {
      id: questionId,
      callId: req.callId ?? null,
      kind: req.kind || "question",
      question: stripTerminalControl(String(req.question || "")),
      context: req.context ? stripTerminalControl(String(req.context)) : null,
      options: Array.isArray(req.options) ? req.options.map(o => stripTerminalControl(String(o))) : null,
      createdAt,
      expiresAt
    };

    job.status = "needs_answer";
    job.pendingQuestion = questionObj;
    job.updatedAt = nowIso();
    this._appendActivity(job, {
      type: "question",
      questionId,
      question: questionObj.question,
      context: questionObj.context,
      options: questionObj.options,
      summary: `Asked parent (${questionId}): ${truncateText(questionObj.question, 120)}`
    });
    if (!this._persistAndNotify(job, "needs_answer")) {
      socket.end(`${JSON.stringify({ ok: false, error: "Worker turn is no longer available." })}\n`);
      return;
    }

    const timer = setTimeout(() => {
      const entry = this.pendingQuestionResolvers.get(job.id);
      if (!entry || entry.question.id !== questionId) return;
      this.pendingQuestionResolvers.delete(job.id);
      if (job.pendingQuestion?.id === questionId) {
        job.pendingQuestion = null;
        if (job.status === "needs_answer") job.status = "running";
        job.updatedAt = nowIso();
        this._appendActivity(job, {
          type: "question_timeout",
          summary: `Question ${questionId} timed out waiting for parent.`
        });
        this._persistAndNotify(job, "activity");
      }
      entry.reject(new Error("Question timed out waiting for parent answer."));
    }, this.questionTimeoutMs);
    timer.unref?.();

    const resolver = {
      question: questionObj,
      timer,
      resolve: answerText => {
        clearTimeout(timer);
        if (!socket.destroyed) {
          socket.end(`${JSON.stringify({ ok: true, questionId, answer: answerText })}\n`);
        }
      },
      reject: err => {
        clearTimeout(timer);
        if (!socket.destroyed) {
          socket.end(`${JSON.stringify({ ok: false, error: err?.message || "Cancelled" })}\n`);
        }
      }
    };

    this.pendingQuestionResolvers.set(job.id, resolver);

    socket.once("close", () => {
      const current = this.pendingQuestionResolvers.get(job.id);
      if (current && current.question.id === questionId) {
        clearTimeout(current.timer);
        this.pendingQuestionResolvers.delete(job.id);
        if (job.pendingQuestion?.id === questionId) {
          job.pendingQuestion = null;
          if (job.status === "needs_answer") job.status = "running";
          job.updatedAt = nowIso();
          this._persistAndNotify(job, "activity");
        }
      }
    });
  }

  _resolveActiveJobForBridge(jobId, threadId) {
    if (jobId) {
      const byId = this.jobs.get(jobId);
      if (byId && !byId._cancelRequested && (byId.status === "running" || byId.status === "queued")) return byId;
    }
    if (threadId) {
      const mapped = this.threadToJob.get(threadId);
      if (mapped) {
        const byThread = this.jobs.get(mapped);
        if (byThread && !byThread._cancelRequested && (byThread.status === "running" || byThread.status === "queued")) return byThread;
      }
    }
    return null;
  }

  async ensureClient() {
    if (this.client && this.client.initialized && !this.client.closed) {
      return this.client;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = (async () => {
      const client = new CodexAppServerClient({
        codexBin: this.codexBin,
        codexArgs: this.codexArgs,
        codexHome: this.codexHome,
        onNotification: msg => this._handleCodexNotification(msg),
        onServerRequest: msg => this._handleCodexServerRequest(msg),
        onClose: err => this._handleClientClose(err)
      });
      await client.connect();
      this.client = client;
      this.loadedThreads.clear();
      return client;
    })();

    try {
      return await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  _handleClientClose(err) {
    this.loadedThreads.clear();
    // Fail any in-flight jobs owned by this dead app-server
    for (const job of this.jobs.values()) {
      if (job.backend && job.backend !== "codex") continue;
      if (job.status === "running" || job.status === "queued" || job.status === "needs_answer") {
        this._rejectPendingQuestion(job.id, err);
        job.status = job._cancelRequested ? "cancelled" : "failed";
        job.pendingQuestion = null;
        job.error = err?.message || "Codex app-server disconnected unexpectedly.";
        job.completedAt = nowIso();
        job.updatedAt = job.completedAt;
        this._persistAndNotify(job, "done");
      }
    }
    this.client = null;
  }

  _handleCodexServerRequest(msg) {
    // Under approvalPolicy="never" these should not occur, but always respond safely instead of hanging.
    if (msg.method?.includes("Approval")) {
      return { decision: "decline" };
    }
    return { error: { code: -32601, message: `Unsupported server request: ${msg.method}` } };
  }

  _buildParentBridgeConfig(jobId, threadId = null, roundtable = null) {
    if (!this.ipcSocketPath) return {};
    const hasRoundtable = Boolean(roundtable?.roomId && roundtable?.memberName);
    const env = {
      ANTI_FUGATO_IPC_SOCKET: this.ipcSocketPath,
      ANTI_FUGATO_IPC_TOKEN: this.ipcToken,
      ANTI_FUGATO_QUESTION_TIMEOUT_MS: String(this.questionTimeoutMs),
      ...(threadId ? { ANTI_FUGATO_THREAD_ID: threadId } : { ANTI_FUGATO_JOB_ID: jobId }),
      ...(hasRoundtable
        ? {
            ANTI_FUGATO_ROOM_ID: roundtable.roomId,
            ANTI_FUGATO_MEMBER_NAME: roundtable.memberName
          }
        : {})
    };
    if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;

    const enabledTools = hasRoundtable ? ["ask_parent", "forum_read", "forum_post"] : ["ask_parent"];
    const toolsApproval = hasRoundtable
      ? {
          ask_parent: { approval_mode: "approve" },
          forum_read: { approval_mode: "approve" },
          forum_post: { approval_mode: "approve" }
        }
      : { ask_parent: { approval_mode: "approve" } };

    return {
      mcp_servers: {
        [PARENT_BRIDGE_SERVER]: {
          command: process.execPath,
          args: [PARENT_BRIDGE_SCRIPT],
          env,
          enabled: true,
          enabled_tools: enabledTools,
          omit_tools_from: ["code_mode", "deferred"],
          tools: toolsApproval,
          startup_timeout_sec: 20,
          tool_timeout_sec: Math.min(86400, Math.ceil(this.questionTimeoutMs / 1000) + 60)
        }
      }
    };
  }

  _appendActivity(job, entry) {
    if (!Array.isArray(job.activity)) job.activity = [];
    job.activity.push({
      seq: (job.activity.at(-1)?.seq ?? 0) + 1,
      ts: nowIso(),
      ...entry
    });
    if (job.activity.length > 500) {
      job.activity = job.activity.slice(-500);
    }
  }

  /**
   * Interrupt active jobs whose owning server process has exited (crash, window
   * closed, plugin reload). Jobs owned by another live process are left alone.
   */
  _sweepOrphans(force = false) {
    const now = Date.now();
    if (!force && now - this._lastSweepAt < ORPHAN_SWEEP_MS) return;
    this._lastSweepAt = now;
    this._flushUnsaved();
    if (now - this._lastReconcileAt >= RECONCILE_INDEX_MS) {
      this.store.reconcileIndex();
      this._lastReconcileAt = now;
    }
    for (const summary of this.store.listIndex()) {
      if (!ACTIVE_STATUSES.has(summary.status) || this._hasDriver(summary)) continue;
      this._interruptOrphan(summary.id);
    }
  }

  _hasDriver(job) {
    if (job.owner?.instanceId !== this.instanceId) return this.instances.isAlive(job.owner);
    const local = this.jobs.get(job.id);
    return this._isLocal(local) && (ACTIVE_STATUSES.has(local.status) || Boolean(local._unsaved)) &&
      (local.turnCount ?? 1) === (job.turnCount ?? 1);
  }

  /**
   * Mark one job interrupted if it is still active and its owner is gone, re-checked
   * against the current file under the job's lock. Returns the current job (or null).
   */
  _interruptOrphan(jobId) {
    return this.store.updateJob(jobId, full => {
      if (TERMINAL_STATUSES.has(full.status)) {
        return this.store.listIndex().some(entry => entry.id === jobId && ACTIVE_STATUSES.has(entry.status));
      }
      if (!ACTIVE_STATUSES.has(full.status) || this._hasDriver(full)) return false;
      full.status = "cancelled";
      full.pendingQuestion = null;
      const stranded = full.owner?.instanceId === this.instanceId;
      full.error ||= stranded
        ? "The Anti-Fugato server lost the active turn for this worker."
        : "The Anti-Fugato server process running this worker exited before it finished.";
      full.completedAt = full.completedAt || nowIso();
      full.updatedAt = nowIso();
      this._appendActivity(full, { type: "cancelled", summary: stranded ? "Interrupted: lost active turn" : "Interrupted: its server process exited" });
    });
  }

  /** The job as it is now, after interrupting it if its owner is gone. */
  _settleForeign(job) {
    if (!job || this._isLocal(job) || !ACTIVE_STATUSES.has(job.status)) return job;
    if (this._hasDriver(job)) return job;
    return this._interruptOrphan(job.id) || job;
  }

  /** True when this process drives the job's Codex thread. */
  _isLocal(job) {
    return Boolean(job) && job.owner?.instanceId === this.instanceId && this.jobs.get(job.id) === job;
  }

  /**
   * The current copy of a job: the in-memory object for jobs this process owns,
   * otherwise a fresh read from disk (another process may be updating it).
   */
  _getJob(jobId) {
    const mem = this.jobs.get(jobId);
    if (mem && ACTIVE_STATUSES.has(mem.status) && mem.owner?.instanceId === this.instanceId) return mem;
    const disk = this.store.loadJob(jobId);
    if (!disk) return mem ?? null;
    // A finished turn's file is the truth from here on: the hook or another process
    // may have marked it, or another process may have continued the thread.
    if (mem) this.jobs.delete(jobId);
    return disk;
  }

  /** Refuse live actions on a job another process drives; interrupt it if that process is gone. */
  _assertDrivable(job, action) {
    if (this._isLocal(job) || !ACTIVE_STATUSES.has(job.status)) return;
    if (this._hasDriver(job)) {
      throw new Error(
        `Worker ${job.workerName} (${job.id}) is running in another ${this.host === "codex" ? "Codex Fugato" : "Anti-Fugato"} server process ` +
          `(another ${providerName(this.host)} window or CLI, pid ${job.owner?.pid ?? "unknown"}). ${action} it from there.`
      );
    }
    this._interruptOrphan(job.id);
    throw new Error(
      `Worker ${job.workerName} (${job.id}) was interrupted: the server process running it has exited. ` +
        `Use ${this.toolPrefix}_continue to resume its thread.`
    );
  }

  _allocateName(requested) {
    // Another process may have named workers since we started.
    this.nameAllocator.observe(this.store.listIndex().map(j => j.workerName));
    return this.nameAllocator.allocate(requested);
  }

  _dropLocal(job) {
    if (this.jobs.get(job.id) !== job) return;
    this._retireTurn(job.id, job.turnId);
    this.external.get(job.id)?.controller.abort();
    this.jobs.delete(job.id);
    this._rejectPendingQuestion(job.id, new Error("Worker turn is no longer available."));
  }

  _ownsActiveTurn(fresh, generation) {
    return fresh?.owner?.instanceId === this.instanceId &&
      (fresh.turnCount ?? 1) === generation && ACTIVE_STATUSES.has(fresh.status);
  }

  _canDispatch(job, generation) {
    if (job._cancelRequested || !ACTIVE_STATUSES.has(job.status)) return false;
    const fresh = this.store.loadJob(job.id);
    if (this._isLocal(job) && job.turnCount === generation &&
        this._ownsActiveTurn(fresh, generation) && !fresh._cancelRequested) return true;
    this._dropLocal(job);
    throw new Error(`Worker ${job.id} no longer owns turn ${generation}; check its current status.`);
  }

  _persistAndNotify(job, eventType = "activity", generation = job.turnCount ?? 1) {
    let saved = false;
    if (this._isLocal(job) && (job.turnCount ?? 1) === generation) {
      delete job._unsaved;
      try {
        saved = Boolean(this.store.saveJobIf(job, fresh => !fresh || this._ownsActiveTurn(fresh, generation), { onBusy: "throw" }));
      } catch (err) {
        if (!(err instanceof LockBusyError)) throw err;
        // The state lock stayed busy: this process still drives the turn, so keep it
        // and write it shortly instead of giving the worker up.
        job._unsaved = true;
        this._scheduleFlush();
        saved = true;
      }
    }
    if (!saved) {
      this._dropLocal(job);
      return false;
    }
    if (TERMINAL_STATUSES.has(job.status)) this._retireTurn(job.id, job.turnId);
    this.emit(`job:${job.id}`, { type: eventType, job });
    this.emit("change", { type: eventType, jobId: job.id, status: job.status });
    return true;
  }

  /** Retry writes that a busy state lock deferred (see _persistAndNotify). */
  _flushUnsaved() {
    for (const job of [...this.jobs.values()]) {
      if (job._unsaved && this._isLocal(job)) this._persistAndNotify(job, "activity", job.turnCount ?? 1);
    }
  }

  _scheduleFlush() {
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      try {
        this._flushUnsaved();
      } catch {
        // retried on the next sweep
      }
    }, 500);
    this._flushTimer.unref?.();
  }

  _retireTurn(jobId, turnId) {
    if (!turnId) return;
    const ids = this.retiredTurns.get(jobId) ?? new Set();
    ids.add(turnId);
    if (ids.size > MAX_RETIRED_TURNS) ids.delete(ids.values().next().value);
    this.retiredTurns.set(jobId, ids);
  }

  _handleCodexNotification(msg) {
    const method = msg.method;
    const params = msg.params || {};
    const threadId = params.threadId || params.thread?.id || null;
    if (!threadId) return;

    const jobId = this.threadToJob.get(threadId);
    if (!jobId) return;
    const turnId = params.turnId || params.turn?.id || params.item?.turnId || params.item?.turn?.id;
    if (turnId && this.retiredTurns.get(jobId)?.has(turnId)) return;
    const starting = this.pendingStarts.get(threadId);
    if (turnId && starting?.job._cancelRequested && !starting.job.turnId) {
      this._retireTurn(jobId, turnId);
      void this._interruptTurn(starting.job, starting.client, turnId);
      return;
    }
    const job = this.jobs.get(jobId);
    if (!job) return;
    // A turn that already ended here (cancelled, or the thread continued by another
    // process) must not write late events over the job's current file.
    if (!ACTIVE_STATUSES.has(job.status) || job.owner?.instanceId !== this.instanceId) return;

    // Ignore notifications for unrelated child threads if any
    if (job.threadId && threadId !== job.threadId) return;
    if (turnId && job.turnId && turnId !== job.turnId) return;
    if (!job.turnId && starting && starting.job !== job) return;
    if (turnId && !job.turnId && (method.startsWith("turn/") || method.startsWith("item/"))) job.turnId = turnId;

    if (job.backend && job.backend !== "codex") return;
    this._applyNotification(job, method, params);
  }

  _applyNotification(job, method, params) {
    switch (method) {
      case "turn/started": {
        job.updatedAt = nowIso();
        this._appendActivity(job, {
          type: "turn",
          summary: `Turn started (${job.turnId ?? "active"})`
        });
        this._persistAndNotify(job, "activity");
        break;
      }

      case "thread/tokenUsage/updated": {
        const total = params.tokenUsage?.total;
        if (total && typeof total === "object") {
          const keys = [
            "inputTokens",
            "cachedInputTokens",
            "outputTokens",
            "reasoningOutputTokens",
            "totalTokens"
          ];
          if (!job._usageBaseline) {
            job._usageBaseline = Object.fromEntries(keys.map(k => [k, 0]));
          }
          const delta = {};
          for (const k of keys) {
            const val = Number(total[k] ?? 0);
            const base = Number(job._usageBaseline[k] ?? 0);
            delta[k] = Math.max(0, val - base);
          }
          job.usage = delta;
          job._lastTotalUsage = Object.fromEntries(keys.map(k => [k, Number(total[k] ?? 0)]));
          job.updatedAt = nowIso();
          this._persistAndNotify(job, "usage");
        }
        break;
      }

      case "item/started": {
        const item = params.item;
        if (!item) break;
        if (item.type === "commandExecution") {
          const cleanCmd = stripTerminalControl(String(item.command ?? ""));
          this._appendActivity(job, {
            type: "command_start",
            itemId: item.id,
            command: cleanCmd,
            summary: `Running: ${summarizeCommand(cleanCmd)}`
          });
          job.updatedAt = nowIso();
          this._persistAndNotify(job, "activity");
        } else if (item.type === "mcpToolCall") {
          this._appendActivity(job, {
            type: "tool_start",
            itemId: item.id,
            summary: `Tool: ${item.server}.${item.tool}`
          });
          job.updatedAt = nowIso();
          this._persistAndNotify(job, "activity");
        } else if (item.type === "webSearch") {
          this._appendActivity(job, {
            type: "web_search",
            itemId: item.id,
            summary: `Search: ${truncateText(item.query || "", 90)}`
          });
          job.updatedAt = nowIso();
          this._persistAndNotify(job, "activity");
        }
        break;
      }

      case "item/completed": {
        const item = params.item;
        if (!item) break;

        if (item.type === "commandExecution") {
          const record = {
            id: item.id ?? null,
            command: stripTerminalControl(String(item.command ?? "")),
            cwd: item.cwd ?? job.cwd ?? null,
            exitCode: item.exitCode ?? null,
            status: item.status ?? "completed",
            durationMs: typeof item.durationMs === "number" ? item.durationMs : null,
            outputSnippet: item.aggregatedOutput ? truncateText(item.aggregatedOutput, 1200) : null
          };
          if (!Array.isArray(job.commandsRan)) job.commandsRan = [];
          job.commandsRan.push(record);
          const exitLabel = record.exitCode !== null ? `exit ${record.exitCode}` : record.status;
          this._appendActivity(job, {
            type: "command",
            itemId: item.id,
            command: record.command,
            cwd: record.cwd,
            exitCode: record.exitCode,
            durationMs: record.durationMs,
            status: record.status,
            outputSnippet: record.outputSnippet,
            summary: `${summarizeCommand(record.command)} → ${exitLabel}`
          });
          job.updatedAt = nowIso();
          this._persistAndNotify(job, "activity");
        } else if (item.type === "fileChange") {
          const changes = Array.isArray(item.changes) ? item.changes : [];
          if (!Array.isArray(job.touchedFiles)) job.touchedFiles = [];
          for (const ch of changes) {
            const filePath = ch?.path;
            if (!filePath) continue;
            const kind = typeof ch.kind === "string" ? ch.kind : ch.kind?.type || "update";
            const { added, removed } = Number.isInteger(ch.added) && Number.isInteger(ch.removed) ? ch : countDiffLines(ch.diff);
            const diffSnippet = typeof ch.diff === "string" && ch.diff ? truncateText(ch.diff, 2400) : null;
            const existing = job.touchedFiles.find(f => f.path === filePath);
            if (existing) {
              existing.kind = kind;
              existing.added = (existing.added ?? 0) + added;
              existing.removed = (existing.removed ?? 0) + removed;
              if (diffSnippet) existing.diffSnippet = diffSnippet;
            } else {
              job.touchedFiles.push({ path: filePath, kind, added, removed, ...(diffSnippet ? { diffSnippet } : {}) });
            }
            this._appendActivity(job, {
              type: "file_change",
              itemId: item.id,
              path: filePath,
              kind,
              added,
              removed,
              diffSnippet,
              summary: `${kind === "add" ? "Write" : kind === "delete" ? "Delete" : "Edit"}(${filePath}) +${added} -${removed}`
            });
          }
          job.updatedAt = nowIso();
          this._persistAndNotify(job, "activity");
        } else if (item.type === "agentMessage") {
          if (typeof item.text === "string" && item.text.trim()) {
            job.summary = item.text;
            this._appendActivity(job, {
              type: "message",
              itemId: item.id,
              text: truncateText(item.text, 8000),
              summary: truncateText(item.text, 140)
            });
            job.updatedAt = nowIso();
            this._persistAndNotify(job, "activity");
          }
        } else if (item.type === "exitedReviewMode") {
          if (typeof item.review === "string" && item.review.trim()) {
            job.summary = item.review;
            this._appendActivity(job, {
              type: "review",
              itemId: item.id,
              text: truncateText(item.review, 8000),
              summary: truncateText(item.review, 140)
            });
            job.updatedAt = nowIso();
            this._persistAndNotify(job, "activity");
          }
        } else if (item.type === "plan") {
          if (typeof item.text === "string" && item.text.trim()) {
            this._appendActivity(job, {
              type: "plan",
              itemId: item.id,
              summary: truncateText(item.text, 140)
            });
            job.updatedAt = nowIso();
            this._persistAndNotify(job, "activity");
          }
        } else if (item.type === "mcpToolCall") {
          this._appendActivity(job, {
            type: "tool",
            itemId: item.id,
            summary: `${item.server}.${item.tool} → ${item.status || "completed"}`
          });
          job.updatedAt = nowIso();
          this._persistAndNotify(job, "activity");
        }
        break;
      }

      case "error": {
        const errMsg = params.error?.message || "Codex reported an error.";
        job.error = errMsg;
        this._appendActivity(job, {
          type: "error",
          summary: truncateText(errMsg, 160)
        });
        job.updatedAt = nowIso();
        this._persistAndNotify(job, "activity");
        break;
      }

      case "turn/completed": {
        const turnStatus = params.turn?.status || "completed";
        const turnErr = params.turn?.error?.message || null;
        this._rejectPendingQuestion(job.id, new Error("Turn completed before question was answered."));
        job.pendingQuestion = null;

        if (job._cancelRequested || turnStatus === "interrupted") {
          job.status = "cancelled";
        } else if (turnStatus === "failed") {
          job.status = "failed";
          job.error = turnErr || job.error || "Codex turn failed.";
        } else {
          job.status = "completed";
        }

        job.completedAt = nowIso();
        job.updatedAt = job.completedAt;
        this._appendActivity(job, {
          type: "turn_completed",
          summary: `Turn ${job.status}`
        });
        this._persistAndNotify(job, "done");
        break;
      }

      default:
        break;
    }
  }

  _rejectPendingQuestion(jobId, err) {
    const entry = this.pendingQuestionResolvers.get(jobId);
    if (!entry) return;
    this.pendingQuestionResolvers.delete(jobId);
    entry.reject(err);
  }

  resolveJob(jobIdOrName, conversation = null) {
    const key = String(jobIdOrName ?? "").trim();
    if (!key) return null;
    const direct = this._getJob(key);
    if (direct) return direct;

    // Match by workerName (case-insensitive) or threadId across processes.
    const target = key.toLowerCase();
    const newest = new Map();
    for (const j of [...this.jobs.values(), ...this.store.listIndex()]) {
      if (!j || !(j.workerName?.toLowerCase() === target || j.threadId === key)) continue;
      const prev = newest.get(j.id);
      if (!prev || String(j.updatedAt || "") > String(prev.updatedAt || "")) newest.set(j.id, j);
    }
    const matches = [...newest.values()].sort((left, right) =>
      Number(belongsTo(right, conversation)) - Number(belongsTo(left, conversation)) || newestFirst(left, right)
    );
    if (new Set(matches.filter(j => j.threadId === key).map(j => j.backend || "codex")).size > 1) {
      throw new Error("Multiple providers share this session ID. Use the exact job ID.");
    }
    return matches.length > 0 ? this._getJob(matches[0].id) : null;
  }

  async listModels(backend = this.defaultBackend, cwd) {
    if (backend !== "codex") return externalModels(backend, executable(backend, this.bins[backend]), cwd);
    if (this.modelsCache && Date.now() - this.modelsCache.fetchedAt < 60_000) {
      return this.modelsCache.data;
    }
    const client = await this.ensureClient();
    const res = await client.request("model/list", { limit: 50 });
    const models = (res?.data || []).map(m => ({
      id: m.id,
      displayName: m.displayName || m.id,
      isDefault: Boolean(m.isDefault),
      efforts: (m.supportedReasoningEfforts || []).map(e => e.reasoningEffort)
    }));
    const payload = {
      backend, models,
      roles: Object.values(BUILTIN_ROLES)
    };
    this.modelsCache = { fetchedAt: Date.now(), data: payload };
    return payload;
  }

  async startTask({
    backend = null,
    title = null,
    prompt,
    cwd,
    role = null,
    model = null,
    effort = null,
    sandbox = null,
    name = null,
    conversation = null,
    developerInstructions = null,
    enableAskParent = true,
    roundtableRoomId = null,
    roundtableMember = null
  }, kind = "task") {
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw new Error("`prompt` must be a non-empty string.");
    }
    const resolvedCwd = path.resolve(cwd || process.cwd());
    if (!fs.existsSync(resolvedCwd) || !fs.statSync(resolvedCwd).isDirectory()) {
      throw new Error(`Working directory does not exist: ${resolvedCwd}`);
    }

    let roundtableBinding = null;
    let effectiveRole = role;
    let effectiveEffort = effort;
    let effectiveName = name;
    let memberInstructions = null;

    if (roundtableRoomId || roundtableMember) {
      if (!roundtableRoomId || !roundtableMember) {
        throw new Error("Both `roundtableRoomId` and `roundtableMember` must be provided together.");
      }
      const room = this.forum.loadRoom(roundtableRoomId);
      if (!room) throw new Error(`Roundtable room not found: ${roundtableRoomId}`);
      const member = room.members.find(m => m.name === roundtableMember);
      if (!member) {
        throw new Error(`Member "${roundtableMember}" is not seated in room ${roundtableRoomId}.`);
      }
      if (room.status !== "open") throw new Error("Roundtable is closed.");
      if (backend && backend !== member.backend) throw new Error("Backend conflicts with this Roundtable seat.");
      backend = member.backend;
      roundtableBinding = { roomId: room.roomId, memberName: member.name };
      if (!effectiveRole) effectiveRole = member.role;
      if (!effectiveEffort) effectiveEffort = member.effort;
      if (!effectiveName) effectiveName = member.name;
      memberInstructions = buildMemberSystemInstructions(room.roomId, member);
    }

    backend ||= this.defaultBackend;
    if (backend === this.host) throw new Error(`Use the host's native agent for a ${providerName(backend)} seat.`);
    const profile = profileFor({ backend, role: effectiveRole, model, effort: effectiveEffort, sandbox });
    return this._startNewJob({
      name: effectiveName, title,
      kind: roundtableBinding ? "roundtable" : kind,
      roundtable: roundtableBinding,
      conversation,
      profile,
      cwd: resolvedCwd,
      prompt: prompt.trim(),
      enableAskParent,
      developerInstructions: [WORKER_DEVELOPER_INSTRUCTIONS.split("\n")
        .filter(line => enableAskParent || !line.includes("ask_parent")).join("\n")
        .replace("Antigravity", this.host === "codex" ? "Codex" : "Antigravity"), memberInstructions, developerInstructions].filter(Boolean).join("\n\n")
    });
  }

  async _startNewJob({ name, title, kind, roundtable = null, conversation, profile, cwd, prompt, enableAskParent, developerInstructions, review }) {
    const jobId = `${review ? "rev" : "job"}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const workerName = this._allocateName(name);

    const job = {
      id: jobId,
      title: truncateText(title || "", 120) || null,
      host: this.host,
      backend: profile.backend,
      ...(profile.backend !== "codex" ? { instructions: developerInstructions, enableAskParent, modelDefault: profile.modelDefault, effortDefault: profile.effortDefault } : {}),
      workerName,
      owner: this.owner,
      ...turnConversation(conversation),
      kind,
      roundtable,
      status: "queued",
      role: profile.role,
      model: profile.model,
      effort: profile.effort,
      sandbox: profile.sandbox,
      cwd,
      prompt,
      threadId: null,
      turnId: null,
      turnCount: 1,
      summary: null,
      error: null,
      pendingQuestion: null,
      answeredQuestions: [],
      steers: [],
      commandsRan: [],
      touchedFiles: [],
      usage: null,
      activity: [],
      startedAt: nowIso(),
      updatedAt: nowIso(),
      completedAt: null,
      reportDeliveredAt: null,
      endingNoticedAt: null
    };
    const generation = job.turnCount;
    try {
      this.jobs.set(job.id, job);
      if (roundtable) this.forum.linkMemberJob(roundtable.roomId, roundtable.memberName, job.id);
      this._persistAndNotify(job, "created", generation);
      if (!this._canDispatch(job, generation)) return buildReportV2(job);

      let config;
      if (enableAskParent || roundtable || job.backend !== "codex") {
        await this.ensureIpcServer();
        if (!this._canDispatch(job, generation)) return buildReportV2(job);
        config = this._buildParentBridgeConfig(job.id, null, roundtable);
      }
      if (job.backend !== "codex") {
        this._appendActivity(job, { type: "started", summary: `Started ${workerName} (${providerName(job.backend)} · ${job.model}/${job.effort})` });
        launchExternal(this, job, prompt, config.mcp_servers[PARENT_BRIDGE_SERVER]);
        return buildReportV2(job);
      }
      const client = await this.ensureClient();
      if (!this._canDispatch(job, generation)) return buildReportV2(job);
      const threadRes = await client.request("thread/start", {
        cwd,
        model: profile.model,
        sandbox: profile.sandbox,
        approvalPolicy: "never",
        ...(developerInstructions ? { developerInstructions } : {}),
        ...(config && Object.keys(config).length ? { config } : {})
      });
      if (!this._canDispatch(job, generation)) return buildReportV2(job);

      const threadId = threadRes?.thread?.id;
      if (!threadId) {
        throw new Error("codex thread/start returned no thread ID.");
      }

      job.threadId = threadId;
      job.status = "running";
      job.updatedAt = nowIso();
      this.loadedThreads.add(threadId);
      this.threadToJob.set(threadId, job.id);
      this._appendActivity(job, {
        type: "started",
        summary: review ? `Started read-only review (${review.scope})` : `Started ${workerName} (${profile.model}/${profile.effort}, ${profile.sandbox})`
      });
      this._persistAndNotify(job, "started", generation);
      return await this._dispatchTurn(job, generation, client, prompt, review?.codexTarget);
    } catch (err) {
      return this._startupFailure(job, generation, err);
    }
  }

  _startupFailure(job, generation, err) {
    if (job?._cancelRequested) return buildReportV2(job);
    if (this._isLocal(job) && job.turnCount === generation && ACTIVE_STATUSES.has(job.status)) {
      this._rejectPendingQuestion(job.id, err);
      job.pendingQuestion = null;
      job.status = "failed";
      job.error = err?.message || "Failed to start Codex turn.";
      job.completedAt = nowIso();
      job.updatedAt = job.completedAt;
      this._persistAndNotify(job, "done", generation);
    }
    throw err;
  }

  async _dispatchTurn(job, generation, client, prompt, target = null) {
    const { threadId } = job;
    const previous = this.pendingStarts.get(threadId);
    if (previous && !previous.job.turnId) await previous.request.catch(() => {});
    if (!this._canDispatch(job, generation)) return buildReportV2(job);

    const request = target
      ? client.request("review/start", { threadId, target })
      : client.request("turn/start", {
          threadId,
          cwd: job.cwd,
          model: job.model,
          effort: job.effort,
          approvalPolicy: "never",
          input: [{ type: "text", text: prompt, text_elements: [] }]
        });
    const starting = { request, job, client };
    this.pendingStarts.set(threadId, starting);
    try {
      const result = await request;
      const turnId = result?.turn?.id;
      if (job._cancelRequested && turnId && !job.turnId) {
        this._retireTurn(job.id, turnId);
        await this._interruptTurn(job, client, turnId);
      }
      if (!this._canDispatch(job, generation)) return buildReportV2(job);
      if (turnId && !job.turnId) {
        job.turnId = turnId;
        job.updatedAt = nowIso();
        if (!this._persistAndNotify(job, "activity", generation)) {
          throw new Error(`Could not record turn ${generation} for worker ${job.id}.`);
        }
      }
      return buildReportV2(job);
    } finally {
      if (this.pendingStarts.get(threadId) === starting) this.pendingStarts.delete(threadId);
    }
  }

  async continueTask({ jobId, prompt, backend = null, model = null, effort = null, sandbox = null, conversation = null }) {
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw new Error("`prompt` must be a non-empty string.");
    }
    const found = this._settleForeign(this.resolveJob(jobId, conversation));
    if (!found) {
      throw new Error(`Worker/job not found: ${jobId}`);
    }
    if (!found.threadId) {
      throw new Error(`Job ${found.id} (${found.workerName}) has no recorded threadId to continue.`);
    }
    const busy = j =>
      new Error(
        `Job ${j.id} (${j.workerName}) is currently "${j.status}". Use ${this.toolPrefix}_steer for running turns or ${this.toolPrefix}_answer for pending questions.`
      );
    if (ACTIVE_STATUSES.has(found.status)) throw busy(found);
    const provider = found.backend || "codex";
    if (backend && backend !== provider) throw new Error("Cannot change backend on a bound session.");
    if (provider !== "codex" && sandbox && sandbox !== found.sandbox) throw new Error("Start a fresh worker to change its tool profile.");
    if (found.roundtable && this.forum.loadRoom(found.roundtable.roomId)?.status !== "open") throw new Error("Roundtable is closed.");
    if (provider !== "codex") profileFor({ backend: provider, model: model || found.model, effort: effort || found.effort, sandbox: found.sandbox });
    const observed = found.turnCount ?? 1;
    const generation = observed + 1;

    await this.ensureIpcServer();
    const client = provider === "codex" ? await this.ensureClient() : null;

    // Claim the thread atomically against its current file: another call here, or
    // another process, may have continued it while we were starting the client.
    let job = null;
    try {
      this.store.updateJob(found.id, fresh => {
        if (ACTIVE_STATUSES.has(fresh.status)) throw busy(fresh);
        if ((fresh.turnCount ?? 1) !== observed) {
          throw new Error(`Worker ${fresh.workerName} (${fresh.id}) ran another turn meanwhile; check its report, then resend.`);
        }
        if ((fresh.backend || "codex") !== provider || fresh.threadId !== found.threadId) {
          throw new Error("Worker binding changed. Inspect its current job before continuing.");
        }
        if (provider === "codex" && fresh.owner?.instanceId !== this.instanceId) this.loadedThreads.delete(fresh.threadId);
        this._retireTurn(fresh.id, fresh.turnId);
        if (conversation) Object.assign(fresh, turnConversation(conversation, fresh.conversationRoots));
        if (fresh._lastTotalUsage) fresh._usageBaseline = { ...fresh._lastTotalUsage };
        fresh.status = "running";
        fresh.model = model?.trim() || fresh.model;
        fresh.effort = effort?.trim() || fresh.effort;
        fresh.sandbox = sandbox || fresh.sandbox || "workspace-write";
        if (provider !== "codex") {
          fresh.status = "queued";
          if (model) fresh.modelDefault = false;
          if (effort) fresh.effortDefault = false;
          fresh.actualModel = null;
          fresh.usage = null;
          fresh.deniedActions = [];
        }
        fresh.turnCount = generation;
        fresh.turnId = null;
        fresh.error = null;
        fresh.summary = null;
        fresh.pendingQuestion = null;
        fresh.completedAt = null;
        fresh.reportDeliveredAt = null;
        fresh.endingNoticedAt = null;
        fresh._cancelRequested = false;
        fresh.startedAt = nowIso();
        fresh.updatedAt = fresh.startedAt;
        fresh.owner = this.owner;
        job = fresh;
        this.jobs.set(job.id, job);
      });
      if (!job) throw new Error(`Worker/job not found: ${jobId}`);
      if (client) this.threadToJob.set(job.threadId, job.id);
      this._appendActivity(job, {
        type: "continued",
        turnNumber: job.turnCount,
        prompt: truncateText(prompt.trim(), 4000),
        summary: `Turn ${job.turnCount}: ${truncateText(prompt.trim(), 120)}`
      });
      this._persistAndNotify(job, "started", generation);
      if (!this._canDispatch(job, generation)) return buildReportV2(job);

      if (provider !== "codex") {
        const config = this._buildParentBridgeConfig(job.id, null, job.roundtable);
        launchExternal(this, job, prompt.trim(), config.mcp_servers[PARENT_BRIDGE_SERVER]);
        return buildReportV2(job);
      }
      if (!this.loadedThreads.has(job.threadId)) {
        const config = this._buildParentBridgeConfig(job.id, job.threadId, job.roundtable || null);
        await client.request("thread/resume", {
          threadId: job.threadId,
          cwd: job.cwd,
          model: job.model,
          sandbox: job.sandbox,
          approvalPolicy: "never",
          ...(Object.keys(config).length ? { config } : {})
        });
        if (!this._canDispatch(job, generation)) return buildReportV2(job);
        this.loadedThreads.add(job.threadId);
      }

      return await this._dispatchTurn(job, generation, client, prompt.trim());
    } catch (err) {
      return this._startupFailure(job, generation, err);
    }
  }

  async waitJob({ jobId, timeoutSec = DEFAULT_WAIT_SEC, includeDetails = false, conversation = null }) {
    let job = this._settleForeign(this.resolveJob(jobId, conversation));
    if (!job) {
      throw new Error(`Worker/job not found: ${jobId}`);
    }

    const boundedTimeoutMs = Math.max(1, Math.min(MAX_WAIT_SEC, Number(timeoutSec) || DEFAULT_WAIT_SEC)) * 1000;

    const isReadyToReturn = j =>
      j.status === "completed" ||
      j.status === "failed" ||
      j.status === "cancelled" ||
      j.status === "needs_answer";

    if (!isReadyToReturn(job) && !this._isLocal(job)) {
      // Another process drives this job: follow its saved state, and stop following
      // if that process goes away.
      const deadline = performance.now() + boundedTimeoutMs;
      while (!isReadyToReturn(job) && performance.now() < deadline) {
        // Keep this timer referenced: nothing else (no Codex child, no event) holds
        // the event loop open while we follow another process, and the wait is
        // bounded by its deadline. The server still exits at once on stdin end.
        await new Promise(r => setTimeout(r, Math.min(FOREIGN_WAIT_POLL_MS, Math.max(1, deadline - performance.now()))));
        job = this._settleForeign(this._getJob(job.id) || job);
      }
    } else if (!isReadyToReturn(job)) {
      await new Promise(resolve => {
        const onEvent = ({ job: updated }) => {
          if (isReadyToReturn(updated)) {
            cleanup();
            resolve();
          }
        };
        const timer = setTimeout(() => {
          cleanup();
          resolve();
        }, boundedTimeoutMs);
        timer.unref?.();

        const cleanup = () => {
          clearTimeout(timer);
          this.off(`job:${job.id}`, onEvent);
        };

        this.on(`job:${job.id}`, onEvent);
      });
    }

    this._markDelivered(job);
    return buildReportV2(job, { includeDetails });
  }

  /**
   * Record that a finished job's report reached the agent. Writes against the current
   * file (never a possibly stale copy) and only while that turn is still the latest.
   */
  _markDelivered(job) {
    if (!TERMINAL_STATUSES.has(job.status) || job.reportDeliveredAt) return;
    const turnCount = job.turnCount ?? 1;
    const { job: fresh } = this.store.markDelivered(job.id, { turnCount });
    if (fresh && (fresh.turnCount ?? 1) === turnCount) job.reportDeliveredAt = fresh.reportDeliveredAt ?? null;
  }

  async steerJob({ jobId, message, conversation = null }) {
    if (typeof message !== "string" || !message.trim()) {
      throw new Error("`message` must be a non-empty string.");
    }
    const job = this.resolveJob(jobId, conversation);
    if (!job) {
      throw new Error(`Worker/job not found: ${jobId}`);
    }
    this._assertDrivable(job, "Steer");
    if (job.status === "needs_answer") {
      throw new Error(
        `Worker ${job.workerName} is waiting on question ${job.pendingQuestion?.id}. Answer it with ${this.toolPrefix}_answer first.`
      );
    }
    if (job.status !== "running" || !job.threadId || !job.turnId) {
      throw new Error(
        `Worker ${job.workerName} is not in an active steerable turn (status: ${job.status}). Use ${this.toolPrefix}_continue to start a new turn.`
      );
    }

    const generation = job.turnCount;
    if (job.backend && job.backend !== "codex") {
      const driver = this.external.get(job.id);
      if (!driver || !this._canDispatch(job, generation)) throw new Error("Worker is no longer steerable.");
      const id = driver.steer(message.trim());
      return { ok: true, jobId: job.id, worker: job.workerName, threadId: job.threadId,
        turnId: job.turnId, status: job.status, delivery: "queued", id };
    }
    const client = await this.ensureClient();
    if (!this._canDispatch(job, generation)) throw new Error(`Worker ${job.id} is no longer steerable.`);
    await client.request("turn/steer", {
      threadId: job.threadId,
      expectedTurnId: job.turnId,
      input: [{ type: "text", text: message.trim(), text_elements: [] }]
    });

    if (this._canDispatch(job, generation)) {
      if (!Array.isArray(job.steers)) job.steers = [];
      job.steers.push({ ts: nowIso(), message: message.trim() });
      this._appendActivity(job, {
        type: "steer",
        summary: `Steered mid-turn: ${truncateText(message.trim(), 120)}`
      });
      job.updatedAt = nowIso();
      this._persistAndNotify(job, "activity", generation);
    }

    return {
      ok: true,
      jobId: job.id,
      worker: job.workerName,
      threadId: job.threadId,
      turnId: job.turnId,
      status: job.status
    };
  }

  async answerQuestion({ jobId, questionId, answer, conversation = null }) {
    if (typeof answer !== "string" || !answer.trim()) {
      throw new Error("`answer` must be a non-empty string.");
    }
    const job = this.resolveJob(jobId, conversation);
    if (!job) {
      throw new Error(`Worker/job not found: ${jobId}`);
    }
    this._assertDrivable(job, "Answer");
    if (job.status !== "needs_answer" || !job.pendingQuestion) {
      throw new Error(`Worker ${job.workerName} (${job.id}) has no pending question (status: ${job.status}).`);
    }
    if (questionId && job.pendingQuestion.id !== questionId) {
      throw new Error(
        `Question ID mismatch: expected "${job.pendingQuestion.id}", received "${questionId}". Refusing stale answer.`
      );
    }

    if (job.pendingQuestion.kind === "action-approval" &&
        (!questionId || !parseActionApprovalAnswer(answer, job.pendingQuestion.options).valid)) {
      throw new Error("Use the exact questionId and a displayed approval choice, or Deny: <guidance>.");
    }
    const resolver = this.pendingQuestionResolvers.get(job.id);
    if (!resolver) {
      throw new Error(`Pending question "${job.pendingQuestion.id}" no longer has an active waiting bridge.`);
    }

    const answered = {
      ...job.pendingQuestion,
      answer: answer.trim(),
      answeredAt: nowIso()
    };

    this.pendingQuestionResolvers.delete(job.id);
    job.pendingQuestion = null;
    job.status = "running";
    if (!Array.isArray(job.answeredQuestions)) job.answeredQuestions = [];
    job.answeredQuestions.push(answered);
    this._appendActivity(job, {
      type: "answer",
      questionId: answered.id,
      answer: answered.answer,
      summary: `Parent answered (${answered.id}): ${truncateText(answered.answer, 120)}`
    });
    job.updatedAt = nowIso();
    if (!this._persistAndNotify(job, "activity")) {
      const err = new Error(`Worker ${job.id} is no longer waiting for this answer.`);
      resolver.reject(err);
      throw err;
    }

    resolver.resolve(answered.answer);

    return {
      ok: true,
      jobId: job.id,
      worker: job.workerName,
      questionId: answered.id,
      status: job.status
    };
  }

  async startReview({
    backend = this.defaultBackend,
    cwd,
    mode = "adversarial",
    scope = "auto",
    base = null,
    commit = null,
    focus = "",
    model = null,
    effort = null,
    name = null,
    conversation = null
  }) {
    const resolvedCwd = path.resolve(cwd || process.cwd());
    const targetInfo = resolveReviewTarget(resolvedCwd, { scope, base, commit });

    if (backend === this.host || backend === "antigravity") throw new Error("Read-only reviews require an external Claude or Codex worker.");
    if (mode === "native" && backend !== "codex") throw new Error("Native review requires Codex. Use adversarial mode for Claude.");
    const profile = profileFor({
      backend,
      role: mode === "adversarial" ? "verify" : "review",
      model,
      effort,
      sandbox: "read-only"
    });

    if (mode === "adversarial" || (focus && focus.trim())) {
      const prompt = buildAdversarialReviewPrompt(targetInfo, focus);
      return this.startTask({
        backend, prompt,
        conversation,
        cwd: targetInfo.repoRoot,
        role: null,
        model: profile.model,
        effort: profile.effort,
        sandbox: "read-only",
        name: name || "Reviewer",
        enableAskParent: false
      }, "adversarial-review");
    }

    return this._startNewJob({
      name: name || "Reviewer",
      kind: "review",
      conversation,
      profile,
      cwd: targetInfo.repoRoot,
      prompt: `Native read-only Codex review (${targetInfo.scope}${targetInfo.base ? ` vs ${targetInfo.base}` : ""})`,
      review: targetInfo
    });
  }

  _interruptTurn(job, client, turnId) {
    if (this.interrupts.has(job)) return this.interrupts.get(job);
    const interrupt = (async () => {
      try {
        await client.request("turn/interrupt", { threadId: job.threadId, turnId }, { timeoutMs: 8000 });
        return true;
      } catch {
        return false;
      }
    })();
    this.interrupts.set(job, interrupt);
    return interrupt;
  }

  async cancelJob({ jobId, conversation = null }) {
    const job = this.resolveJob(jobId, conversation);
    if (!job) {
      throw new Error(`Worker/job not found: ${jobId}`);
    }
    if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") {
      return {
        ok: true,
        alreadyTerminal: true,
        jobId: job.id,
        worker: job.workerName,
        status: job.status
      };
    }

    if (!this._isLocal(job)) {
      if (this._hasDriver(job)) this._assertDrivable(job, "Cancel");
      const swept = this._interruptOrphan(job.id);
      if (!swept || !TERMINAL_STATUSES.has(swept.status)) {
        if (swept) this._assertDrivable(swept, "Cancel");
        throw new Error(`Worker ${job.id} changed while cancelling; check its current status.`);
      }
      return { ok: true, alreadyTerminal: true, jobId: swept.id, worker: swept.workerName, status: swept.status };
    }

    const generation = job.turnCount;
    job._cancelRequested = true;
    this._rejectPendingQuestion(job.id, new Error("Job cancelled by parent."));
    job.pendingQuestion = null;

    const driver = this.external.get(job.id);
    if (driver) {
      driver.controller.abort();
      await driver.done;
    }
    const interruptSent = driver ? true : (!job.backend || job.backend === "codex") && this.client && !this.client.closed && job.threadId && job.turnId
      ? await this._interruptTurn(job, this.client, job.turnId)
      : false;

    if (ACTIVE_STATUSES.has(job.status)) {
      job.status = "cancelled";
      job.completedAt = nowIso();
      job.updatedAt = job.completedAt;
      this._appendActivity(job, {
        type: "cancelled",
        summary: interruptSent ? "Cancelled (turn/interrupt confirmed)" : "Cancelled"
      });
      if (!this._persistAndNotify(job, "done", generation)) {
        throw new Error(`Worker ${job.id} changed while cancelling; check its current status.`);
      }
    }

    return {
      ok: true,
      jobId: job.id,
      worker: job.workerName,
      status: job.status,
      interruptSent
    };
  }

  getStatus({
    jobId = null,
    includeDetails = false,
    cwd = null,
    conversation = null,
    scope = conversation ? "conversation" : "all"
  } = {}) {
    this._sweepOrphans();
    if (jobId) {
      const job = this._settleForeign(this.resolveJob(jobId, conversation));
      if (!job) throw new Error(`Worker/job not found: ${jobId}`);
      this._markDelivered(job);
      return {
        mode: "single",
        report: buildReportV2(job, { includeDetails })
      };
    }

    const index = this.store.listIndex();
    const normCwd = cwd ? path.resolve(cwd) : null;
    const workspace = normCwd ? index.filter(j => !j.cwd || path.resolve(j.cwd) === normCwd) : index;
    const filtered = scope === "conversation" ? workspace.filter(job => belongsTo(job, conversation)) : workspace;
    return {
      mode: "list",
      scope,
      otherConversations: workspace.length - filtered.length,
      counts: {
        running: filtered.filter(j => j.status === "running" || j.status === "queued").length,
        needsAnswer: filtered.filter(j => j.status === "needs_answer").length,
        completed: filtered.filter(j => j.status === "completed").length,
        failed: filtered.filter(j => j.status === "failed").length,
        cancelled: filtered.filter(j => j.status === "cancelled").length
      },
      jobs: filtered.slice(0, 30)
    };
  }

  getLiveState({ viewer = null } = {}) {
    this._sweepOrphans();
    const index = this.store.listIndex().sort(newestFirst);
    const scopedJobs = viewer ? index.filter(job => belongsTo(job, viewer)) : [];
    const jobsById = new Map(index.map(job => [job.id, job]));
    const jobs = recentUnion(index, scopedJobs, 40).map(summary => {
      const full = this._getJob(summary.id);
      if (full) jobsById.set(full.id, full);
      if (!full) return summary;
      return {
        ...summarizeJobForIndex(full),
        roundtable: full.roundtable ?? null,
        prompt: truncateText(full.prompt || "", 4000),
        commandsRan: (full.commandsRan || []).slice(-40),
        touchedFiles: (full.touchedFiles || []).slice(-50),
        activity: (full.activity || []).slice(-80),
        answeredQuestions: (full.answeredQuestions || []).slice(-20),
        steers: (full.steers || []).slice(-20)
      };
    });

    const roomIndex = this.forum.listRooms();
    const scopedRooms = viewer ? roomIndex.filter(room => room.conversation?.rootId === viewer.rootId) : [];
    const rooms = this.forum.getLiveRooms(jobsById, roomIndex, scopedRooms);
    const journal = this.store.getJournal();
    const scopedIds = new Set(scopedJobs.map(job => job.id));
    const scopedJournal = viewer
      ? journal.filter(entry => entry.conversation?.rootId === viewer.rootId || entry.jobIds?.some(id => scopedIds.has(id)))
      : [];

    return {
      updatedAt: nowIso(),
      dataDir: this.dataDir,
      instance: { instanceId: this.instanceId, pid: this.owner.pid },
      viewer: viewer ? { conversationId: viewer.id, rootConversationId: viewer.rootId } : null,
      counts: liveCounts(index, roomIndex),
      scopedCounts: viewer ? liveCounts(scopedJobs, scopedRooms) : null,
      jobs,
      rooms,
      journal: recentUnion(journal, scopedJournal, 25)
    };
  }

  async shutdown() {
    if (this._flushTimer) clearTimeout(this._flushTimer);
    for (const jobId of [...this.pendingQuestionResolvers.keys()]) {
      this._rejectPendingQuestion(jobId, new Error("Server shutting down."));
    }
    await Promise.allSettled([...this.external.keys()].map(jobId => this.cancelJob({ jobId })));
    if (this.client) {
      await this.client.close();
      this.client = null;
    }
    if (this.ipcServer) {
      await new Promise(resolve => this.ipcServer.close(() => resolve()));
      this.ipcServer = null;
    }
    if (this.ipcSocketPath) {
      try {
        fs.unlinkSync(this.ipcSocketPath);
      } catch {
        // ignore
      }
      this.ipcSocketPath = null;
    }
    // Last: other processes treat this one as alive until its jobs are settled.
    this.instances.stop();
  }
}
