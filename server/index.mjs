#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { MODES, sessionMode } from "./lib/session-mode.mjs";
import { BACKENDS } from "./lib/providers.mjs";
import { CodexRuntime } from "./lib/codex-runtime.mjs";
import { conversationFromMeta, storedConversation } from "./lib/conversation.mjs";
import { VERSION } from "./lib/version.mjs";
import { CERTAINTY_LABELS, EVENT_KINDS, formatForumReadText } from "./lib/forum.mjs";
import { describe, describeToolExtra, recordHostDiagnostic } from "./lib/host-diagnostics.mjs";
import { formatReportText } from "./lib/report.mjs";
import { ROLE_IDS, VALID_SANDBOXES } from "./lib/roles.mjs";
import { INTENSITY_IDS, PERSONA_IDS } from "./lib/roundtable-personas.mjs";


const LIVE_APP_MIME = "text/html;profile=mcp-app";
const BUNDLED_LIVE_HTML_PATH = fileURLToPath(new URL("./live-app.html", import.meta.url));
const DEV_LIVE_HTML_PATH = fileURLToPath(new URL("./dist/live-app.html", import.meta.url));

function resolveLiveHtmlPath() {
  if (fs.existsSync(BUNDLED_LIVE_HTML_PATH)) return BUNDLED_LIVE_HTML_PATH;
  return DEV_LIVE_HTML_PATH;
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--host=codex") opts.host = "codex";
    else if (arg.startsWith("--data-dir=")) {
      opts.dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "--data-dir" && argv[i + 1]) {
      opts.dataDir = argv[++i];
    } else if (arg.startsWith("--codex-bin=")) {
      opts.codexBin = arg.slice("--codex-bin=".length);
    } else if (arg === "--codex-bin" && argv[i + 1]) {
      opts.codexBin = argv[++i];
    } else if (arg.startsWith("--codex-home=")) {
      opts.codexHome = arg.slice("--codex-home=".length);
    }
  }
  return opts;
}

function readLiveAppHtml() {
  const overridePath = process.env.ANTI_FUGATO_LIVE_HTML;
  const target = overridePath ? path.resolve(overridePath) : resolveLiveHtmlPath();
  if (fs.existsSync(target)) {
    return fs.readFileSync(target, "utf8");
  }
  return `<!doctype html><html><body style="font-family:system-ui;padding:16px"><h3>Anti-Fugato Live UI not built</h3><p>Run <code>npm run build:ui</code> in the plugin directory.</p></body></html>`;
}

function toolOk(text, structuredContent = undefined) {
  return {
    content: [{ type: "text", text }],
    ...(structuredContent !== undefined ? { structuredContent } : {})
  };
}

function countLabel(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function toolErr(err) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text", text: `Error: ${message}` }]
  };
}

/**
 * Record what the host sends: client info at initialization and, for each tool, the
 * request metadata shape (first few calls per distinct shape). Arguments are never
 * recorded. See server/lib/host-diagnostics.mjs.
 */
function instrumentHostDiagnostics(server, dataDir) {
  server.server.oninitialized = () => {
    try {
      const client = describe(server.server.getClientVersion?.() ?? null, "clientInfo");
      const capabilities = describe(server.server.getClientCapabilities?.() ?? null, "capabilities");
      recordHostDiagnostic(dataDir, "clients", JSON.stringify([client, process.pid]), {
        pid: process.pid,
        clientInfo: client,
        capabilities
      });
    } catch {
      // never affect initialization
    }
  };

  const seen = new Map();
  const register = server.registerTool.bind(server);
  server.registerTool = (name, config, callback) =>
    register(name, config, (...args) => {
      try {
        const info = describeToolExtra(args[args.length - 1]);
        const tool = describe(name, "toolName");
        const signature = `${tool}|${info.extraKeys.join(",")}|${JSON.stringify(info.meta)}`;
        const shape = `${tool}|${info.extraKeys.join(",")}|${Object.keys(info.meta || {}).sort().join(",")}`;
        const count = seen.get(shape) || 0;
        if (count < 3) {
          seen.set(shape, count + 1);
          recordHostDiagnostic(dataDir, "toolCalls", signature, { pid: process.pid, tool, ...info });
        }
      } catch {
        // never affect the call
      }
      return callback(...args);
    });
}

export function createAntiFugatoServer(options = {}) {
  const runtime = new CodexRuntime(options);
  const codexHost = runtime.host === "codex";
  const name = codexHost ? "codex-fugato" : "anti-fugato";
  const prefix = runtime.toolPrefix;
  const LIVE_APP_URI = `ui://${name}/live.html`;
  const backend = z.enum(codexHost ? ["claude", "antigravity"] : ["codex", "claude"]).optional()
    .describe(codexHost ? "Defaults to claude. Gemini uses antigravity and needs explicit danger-full-access." :
      "Defaults to codex. Set claude for Claude Code via claude -p.");
  const server = new McpServer(
    { name, version: VERSION },
    { capabilities: { tools: {}, resources: {} } }
  );
  instrumentHostDiagnostics(server, runtime.dataDir);
  const register = server.registerTool.bind(server);
  const registerWorker = (tool, config, handler) => register(tool.replace(/^codex_/, prefix + "_"), {
    ...config, description: config.description?.replaceAll("codex_", prefix + "_")
  }, handler);
  const requestConversation = extra => conversationFromMeta(extra?._meta, runtime.dataDir);
  const withConversation = (args, extra) => ({ ...args, conversation: requestConversation(extra) });

  // ---------------------------------------------------------------------------
  // MCP App Resource: Live Codex Side Pane (zero model token cost)
  // ---------------------------------------------------------------------------
  server.registerResource(
    "codex-live-app",
    LIVE_APP_URI,
    {
      title: "Fugato Live Pane",
      description: "Read/interactive live side pane for workers, observed commands, touched files, pending ask_parent questions, and run journal.",
      mimeType: LIVE_APP_MIME,
      _meta: {
        ui: { prefersBorder: false }
      }
    },
    async uri => ({
      contents: [
        {
          uri: uri.href,
          mimeType: LIVE_APP_MIME,
          text: readLiveAppHtml(),
          _meta: {
            ui: { prefersBorder: false }
          }
        }
      ]
    })
  );

  // ---------------------------------------------------------------------------
  // Model-visible Tools
  // ---------------------------------------------------------------------------

  registerWorker(
    "codex_mode",
    {
      title: "Session orchestration mode",
      description: "Read, enable or clear a workflow preference for this host conversation. The chair applies concurrency and round limits.",
      inputSchema: {
        action: z.enum(["status","on","off"]),
        mode: z.enum(MODES).optional(),
        depth: z.enum(["quick","thorough"]).optional(),
        rounds: z.number().int().min(1).max(3).optional(),
        maxWorkers: z.union([z.number().int().min(1).max(64), z.enum(["auto","unlimited"])]).optional()
      }
    },
    async (args, extra) => {
      try {
        const state = sessionMode(runtime.dataDir, requestConversation(extra), args);
        return toolOk(state.mode ? `Session workflow: ${state.mode}. Apply the matching skill.` : "Session workflow off.", state);
      } catch (err) { return toolErr(err); }
    }
  );

  registerWorker(
    "codex_start",
    {
      title: "Start Worker",
      description:
        "Start a bounded worker on a new session. Supports role presets, provider-specific tool profiles, mid-turn ask_parent questions, and optional waitSec for single-call synchronous completion on quick tasks.",
      inputSchema: {
        backend,
        title: z.string().min(1).max(120).optional().describe("Short public task label for Live and Herdr. Omit private details."),
        prompt: z.string().min(1).describe("Bounded assignment brief with context, owned scope, and acceptance criteria."),
        cwd: z.string().optional().describe("Absolute working directory for the worker (defaults to current workspace)."),
        role: z.enum(ROLE_IDS).optional().describe("Optional role preset selecting worker model, effort, and default sandbox."),
        model: z.string().optional().describe("Explicit provider model or Claude alias."),
        effort: z.string().optional().describe("Explicit reasoning effort override (low, medium, high, xhigh, max)."),
        sandbox: z.enum(VALID_SANDBOXES).optional().describe("Claude read-only excludes shell and writes. Claude workspace-write is a tool profile, not an OS sandbox. Gemini requires explicit danger-full-access."),
        name: z.string().optional().describe("Optional readable worker name (defaults to an auto-assigned scientist name)."),
        waitSec: z
          .number()
          .min(0)
          .max(120)
          .optional()
          .describe("Optional seconds to wait immediately after starting (0 = return immediately; up to 120s)."),
        enableAskParent: z
          .boolean()
          .optional()
          .describe("Expose ask_parent MCP tool to a worker so it can pause and ask questions mid-turn (default: true)."),
        roundtableRoomId: z
          .string()
          .optional()
          .describe("Optional Roundtable roomId to bind this worker to (injects forum_read & forum_post tools)."),
        roundtableMember: z
          .enum(PERSONA_IDS)
          .optional()
          .describe("Seated persona name in the bound Roundtable room (e.g., conjecturer, critic, improver, steward, integrator, calibrator).")
      }
    },
    async (args, extra) => {
      try {
        let report = await runtime.startTask(withConversation(args, extra));
        if (args.waitSec && args.waitSec > 0) {
          report = await runtime.waitJob({ jobId: report.jobId, timeoutSec: args.waitSec });
        }
        return toolOk(formatReportText(report), report);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  registerWorker(
    "codex_wait",
    {
      title: "Wait for Worker",
      description:
        "Event-driven wait for a running worker. Returns immediately when the worker finishes, fails, cancels, or pauses with an ask_parent question (`needs_answer`), or returns a progress update after timeoutSec (default 45s, max 120s).",
      inputSchema: {
        jobId: z.string().min(1).describe("Job ID, worker name, or thread ID returned by codex_start / codex_review."),
        timeoutSec: z.number().min(1).max(120).optional().describe("Max seconds to wait before returning progress (default: 45, max: 120)."),
        includeDetails: z.boolean().optional().describe("Include full command output snippets and extended activity log.")
      }
    },
    async (args, extra) => {
      try {
        const report = await runtime.waitJob(withConversation(args, extra));
        return toolOk(formatReportText(report), report);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  registerWorker(
    "codex_continue",
    {
      title: "Continue Worker Session",
      description:
        "Send a follow-up prompt or rework assignment on an existing worker's thread, preserving its full prior context.",
      inputSchema: {
        jobId: z.string().min(1).describe("Existing job ID, worker name, or thread ID."),
        prompt: z.string().min(1).describe("Follow-up brief, review feedback, or rework instructions."),
        backend: backend.describe("Optional guard. Must match this worker."),
        model: z.string().optional().describe("Optional model override for this turn."),
        effort: z.string().optional().describe("Optional reasoning effort override for this turn."),
        sandbox: z.enum(VALID_SANDBOXES).optional().describe("Optional sandbox override."),
        waitSec: z.number().min(0).max(120).optional().describe("Optional seconds to wait immediately after dispatching (default: 0).")
      }
    },
    async (args, extra) => {
      try {
        let report = await runtime.continueTask(withConversation(args, extra));
        if (args.waitSec && args.waitSec > 0) {
          report = await runtime.waitJob({ jobId: report.jobId, timeoutSec: args.waitSec });
        }
        return toolOk(formatReportText(report), report);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  registerWorker(
    "codex_steer",
    {
      title: "Steer Running Worker",
      description:
        "Steer the active worker. Claude queues a stream message and Gemini delivers through its next bridge response. Inspect delivery in status.",
      inputSchema: {
        jobId: z.string().min(1).describe("Active job ID or worker name."),
        message: z.string().min(1).describe("Steering note or correction to inject into the active turn.")
      }
    },
    async (args, extra) => {
      try {
        const res = await runtime.steerJob(withConversation(args, extra));
        return toolOk(
          res.delivery === "queued" ? `Steering queued for ${res.worker}. Check delivery in status.` : `Steered **${res.worker}** (\`${res.jobId}\`, turn \`${res.turnId}\`) mid-turn.`,
          res
        );
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  registerWorker(
    "codex_answer",
    {
      title: "Answer Worker Question",
      description:
        "Answer a pending `ask_parent` question from a worker so it unblocks and continues the exact same turn.",
      inputSchema: {
        jobId: z.string().min(1).describe("Job ID or worker name."),
        questionId: z.string().min(1).describe("Exact pending questionId from the `needs_answer` report."),
        answer: z.string().min(1).describe("Concise, direct answer or decision for the worker."),
        waitSec: z
          .number()
          .min(0)
          .max(120)
          .optional()
          .describe("Optional seconds to keep waiting after delivering the answer (default: 0).")
      }
    },
    async (args, extra) => {
      try {
        const res = await runtime.answerQuestion(withConversation(args, extra));
        if (args.waitSec && args.waitSec > 0) {
          const report = await runtime.waitJob({ jobId: res.jobId, timeoutSec: args.waitSec });
          return toolOk(formatReportText(report), report);
        }
        return toolOk(
          `Delivered answer for \`${res.questionId}\` to **${res.worker}** (\`${res.jobId}\`). Worker resumed in the same turn.`,
          res
        );
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  registerWorker(
    "codex_review",
    {
      title: "Run Read-Only Worker Review",
      description:
        "Run a read-only review (Codex native, or adversarial on Claude or Codex) of uncommitted changes, branch diff against a base branch, or a specific commit.",
      inputSchema: {
        backend: codexHost ? z.literal("claude").optional() : backend,
        cwd: z.string().optional().describe("Path inside the target Git repository."),
        mode: (codexHost ? z.literal("adversarial") : z.enum(["adversarial","native"])).optional().describe("Review mode: `adversarial` challenges assumptions/risks (default); `native` runs Codex built-in review."),
        scope: z.enum(["auto", "working-tree", "branch", "commit"]).optional().describe("Diff scope (default: auto — dirty working tree if present, otherwise branch vs default base)."),
        base: z.string().optional().describe("Base branch/ref for branch scope (e.g., main)."),
        commit: z.string().optional().describe("Specific commit SHA when scope is commit."),
        focus: z.string().optional().describe("Optional focus question or areas to scrutinize."),
        model: z.string().optional().describe("Optional worker model override."),
        effort: z.string().optional().describe("Optional reasoning effort override."),
        name: z.string().optional().describe("Optional worker name."),
        waitSec: z.number().min(0).max(120).optional().describe("Optional seconds to wait immediately (default: 0).")
      }
    },
    async (args, extra) => {
      try {
        let report = await runtime.startReview(withConversation(args, extra));
        if (args.waitSec && args.waitSec > 0) {
          report = await runtime.waitJob({ jobId: report.jobId, timeoutSec: args.waitSec });
        }
        return toolOk(formatReportText(report), report);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  registerWorker(
    "codex_status",
    {
      title: "Inspect Worker Status & Evidence",
      description:
        'List recent/active workers in this conversation (all workers when conversation metadata is unavailable). Use scope: "all" to include other and unknown conversations. Pass jobId to inspect one worker regardless of scope, with its full Evidence-First Report v2 (commandsRan, touchedFiles, pendingQuestion, summary, token usage).',
      inputSchema: {
        jobId: z.string().optional().describe("Optional job ID, worker name, or thread ID to inspect in detail."),
        scope: z.enum(["conversation", "all"]).optional().describe("List workers for this root conversation or all conversations."),
        includeDetails: z.boolean().optional().describe("Include command output snippets and extended activity log."),
        cwd: z.string().optional().describe("Optional workspace filter when listing jobs.")
      }
    },
    async (args, extra) => {
      try {
        const res = runtime.getStatus(withConversation(args, extra));
        if (res.mode === "single") {
          return toolOk(formatReportText(res.report), res.report);
        }
        const lines = [
          `workers: ${res.counts.running} running, ${res.counts.needsAnswer} needs_answer, ${res.counts.completed} completed, ${res.counts.failed} failed, ${res.counts.cancelled} cancelled.`,
          `Scope: ${res.scope}. ${countLabel(res.otherConversations, "worker")} excluded by conversation.` +
            (res.scope === "conversation" ? ' Use scope: "all" to include other and unknown conversations.' : "")
        ];
        if (res.jobs.length === 0) {
          lines.push("No workers in this scope.");
        } else {
          lines.push("");
          for (const j of res.jobs.slice(0, 15)) {
            const q = j.hasPendingQuestion ? ` · ⚠ asks(${j.pendingQuestion.id})` : "";
            const files = j.touchedFileCount ? ` · ${j.touchedFileCount} files` : "";
            const cmds = j.commandCount ? ` · ${j.commandCount} cmds` : "";
            lines.push(`- **${j.workerName}** (\`${j.id}\`) [${j.status}] ${j.backend ?? "codex"} · ${j.model ?? ""}/${j.effort ?? ""}${cmds}${files}${q}`);
          }
        }
        return toolOk(lines.join("\n"), res);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  registerWorker(
    "codex_cancel",
    {
      title: "Cancel Worker",
      description: "Interrupt and stop an active worker cleanly (preserves its thread and any edits already made).",
      inputSchema: {
        jobId: z.string().min(1).describe("Job ID or worker name to cancel.")
      }
    },
    async (args, extra) => {
      try {
        const res = await runtime.cancelJob(withConversation(args, extra));
        return toolOk(
          `Worker **${res.worker}** (\`${res.jobId}\`) is \`${res.status}\`${res.interruptSent ? " (turn/interrupt confirmed)" : ""}.`,
          res
        );
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  registerWorker(
    "codex_models",
    {
      title: "List Worker Models & Role Presets",
      description: "Inspect backend model choices and role routing. Claude returns CLI aliases, Gemini and Codex use live model lists.",
      inputSchema: { backend, cwd: z.string().optional() }
    },
    async args => {
      try {
        const data = await runtime.listModels(args.backend, args.cwd);
        const lines = [`### ${data.backend} models`, data.source || "Advertised by CLI"];
        for (const m of data.models) {
          lines.push(`- \`${m.id}\`${m.isDefault ? " *(default)*" : ""} — efforts: ${m.efforts.join(", ") || "default"}`);
        }
        lines.push("", "### Role Presets");
        for (const r of data.roles) {
          lines.push(`- \`${r.id}\`: \`${r.model}\` / \`${r.effort}\` (${r.defaultSandbox}) — ${r.description}`);
        }
        return toolOk(lines.join("\n"), data);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  registerWorker(
    "codex_journal",
    {
      title: "Read or Append Run Journal",
      description:
        "Persist goals, acceptance criteria, and evidence-based verdicts across context compaction in a lightweight Run Journal.",
      inputSchema: {
        action: z.enum(["list", "add"]).describe("Whether to list recent journal entries or append a new one."),
        cwd: z.string().optional().describe("Workspace directory to scope journal entries."),
        type: z.enum(["goal", "verdict", "decision", "note"]).optional().describe("Entry category when action=add."),
        title: z.string().optional().describe("Short title when action=add."),
        body: z.string().optional().describe("Detailed criteria, evidence, or verdict notes when action=add."),
        jobIds: z.array(z.string()).optional().describe("Linked worker job IDs."),
        mode: z.enum(["pair","duel","ultra","roundtable"]).optional(),
        criteria: z.number().int().nonnegative().optional().describe("Count of acceptance criteria."),
        closed: z.enum(["passed","blocked","abandoned"]).optional(),
        verdict: z.enum(["accepted", "reworked", "rework", "reassigned", "rejected", "pending"]).optional().describe("Acceptance verdict when type=verdict.")
      }
    },
    async (args, extra) => {
      try {
        if (args.action === "add") {
          if (!args.title && !args.body) {
            throw new Error("Provide `title` or `body` when action=add.");
          }
          const entry = runtime.store.appendJournalEntry({
            ...args,
            conversation: storedConversation(requestConversation(extra))
          });
          return toolOk(`Recorded journal entry \`${entry.id}\` (${entry.type}): ${entry.title || entry.body.slice(0, 80)}`, entry);
        }
        const viewer = requestConversation(extra);
        const entries = runtime.store.getJournal(args.cwd || null)
          .filter(e => !viewer || e.conversation?.rootId === viewer.rootId).slice(0, 20);
        if (entries.length === 0) {
          return toolOk("Run Journal is empty.", { entries: [] });
        }
        const lines = ["### Run Journal"];
        for (const e of entries) {
          const v = e.verdict ? ` [${e.verdict}]` : "";
          const jobs = e.jobIds?.length ? ` (jobs: ${e.jobIds.join(", ")})` : "";
          lines.push(`- **${e.title || e.type}** (${e.type}${v})${jobs} — ${e.createdAt}`);
          if (e.body) lines.push(`  ${e.body.slice(0, 300)}`);
        }
        return toolOk(lines.join("\n"), { entries });
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Roundtable Forum Tools (shared by Chair, Gemini subagents, and Codex seats)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "forum_start",
    {
      title: "Start Roundtable Forum",
      description:
        "Create a new Fugato Roundtable room with sealed opening round and epistemic personas (conjecturer, critic, steward, improver, integrator, calibrator). Supports mixing Claude, Codex and Gemini seats in the same forum.",
      inputSchema: {
        goal: z.string().min(1).describe("Complete goal, constraints, and acceptance criteria for the roundtable."),
        title: z.string().optional().describe("Optional short title for the room."),
        cwd: z.string().optional().describe("Workspace directory for this roundtable."),
        intensity: z.enum(INTENSITY_IDS).optional().describe("Roster preset: light (2), standard (3, default), deep (5), or full (6)."),
        roles: z.array(z.enum(PERSONA_IDS)).optional().describe("Optional explicit subset of personas overriding intensity."),
        seats: z
          .record(z.enum(PERSONA_IDS), z.enum(BACKENDS))
          .optional()
          .describe("Optional per-persona assignment. Use the host name for a native seat.")
      }
    },
    async (args, extra) => {
      try {
        const room = runtime.forum.createRoom(withConversation(args, extra));
        const lines = [
          `Created Roundtable **\`${room.roomId}\`** (${room.intensity}) — ${room.title}`,
          "",
          "### Seated Personas (Sealed Opening Round)",
          ...room.members.map(
            m => `- **${m.name}** (${m.title} / ${m.label}) · backend: \`${m.backend}\` · role: \`${m.role}\` (${m.effort})`
          ),
          "",
          `Dispatch external seats via ${prefix}_start with roundtableRoomId="${room.roomId}" and roundtableMember. Use native ${runtime.host} seats via forum_read / forum_post with asMember. Watch via ${prefix}_open_live.`
        ];
        return toolOk(lines.join("\n"), room);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    "forum_read",
    {
      title: "Read Roundtable Forum",
      description:
        "Read posts from a Roundtable forum. Omit `asMember` to read as Chair (full visibility); pass `asMember` for a seated member (enforces sealed opening round until that member submits their first record).",
      inputSchema: {
        roomId: z.string().min(1).describe("Roundtable room ID (rt-...)."),
        asMember: z.enum(PERSONA_IDS).optional().describe("Optional member identity (omit to read as Chair)."),
        after: z.number().int().min(0).optional().describe("Only return posts with seq > after."),
        thread: z.number().int().min(1).optional().describe("Filter to a specific thread root seq."),
        kind: z.enum(EVENT_KINDS).optional().describe("Filter by post kind."),
        limit: z.number().int().min(1).max(200).optional().describe("Max posts to return (default 50).")
      }
    },
    async args => {
      try {
        const res = runtime.forum.read({
          roomId: args.roomId,
          viewerKind: args.asMember ? "member" : "chair",
          viewerName: args.asMember || "chair",
          after: args.after,
          thread: args.thread,
          kind: args.kind,
          limit: args.limit
        });
        return toolOk(formatForumReadText(res), res);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    "forum_post",
    {
      title: "Post to Roundtable Forum",
      description:
        "Append a structured post to a Roundtable forum. Omit `asMember` to post as Chair (required for `decision`); pass `asMember` for a seated member (first post marks `first record` and unseals peer visibility).",
      inputSchema: {
        roomId: z.string().min(1).describe("Roundtable room ID (rt-...)."),
        kind: z.enum(EVENT_KINDS).describe("Post kind: idea, finding, question, request, intent, candidate, or decision (chair-only)."),
        body: z.string().min(1).max(4000).describe("Post content (information gain only: observations, falsified assumptions, candidates, or decisions)."),
        title: z.string().max(160).optional().describe("Short one-line headline shown in the collapsed forum index."),
        asMember: z.enum(PERSONA_IDS).optional().describe("Seated member identity (omit to post as Chair)."),
        replyTo: z.number().int().min(1).optional().describe("Post seq being directly replied to."),
        thread: z.number().int().min(1).optional().describe("Thread root seq."),
        label: z.enum(CERTAINTY_LABELS).optional().describe("Certainty label: hypothesis, draft, or observed."),
        refs: z.array(z.string().max(512)).max(16).optional().describe("Checkable references (file:line, commit SHA, branch, or command)."),
        mentions: z.array(z.string().max(64)).max(8).optional().describe("Mentioned seats or 'chair'.")
      }
    },
    async args => {
      try {
        const res = runtime.forum.post({
          roomId: args.roomId,
          authorKind: args.asMember ? "member" : "chair",
          authorName: args.asMember || "chair",
          kind: args.kind,
          title: args.title,
          body: args.body,
          replyTo: args.replyTo,
          thread: args.thread,
          label: args.label,
          refs: args.refs,
          mentions: args.mentions
        });
        return toolOk(
          `Posted **#${res.post.seq}** (\`${res.post.kind}\`) by **${res.post.author.name}** in \`${args.roomId}\`${res.post.initial ? " *(first record — peer posts unsealed)*" : ""}.`,
          res.post
        );
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    "forum_close",
    {
      title: "Close Roundtable Forum",
      description: "Close an open Roundtable room and optionally append the chair's final acceptance decision.",
      inputSchema: {
        roomId: z.string().min(1).describe("Roundtable room ID (rt-...)."),
        candidate: z.number().int().positive().optional().describe("Candidate post number to accept. Requires a finding from another member."),
        decisionTitle: z.string().max(160).optional().describe("Headline for the closing chair decision."),
        decisionBody: z.string().max(4000).optional().describe("Accepted candidate, supporting evidence, rejected alternatives, and remaining dissent."),
        refs: z.array(z.string().max(512)).max(16).optional().describe("Supporting references.")
      }
    },
    async args => {
      try {
        const res = runtime.forum.closeRoom(args);
        return toolOk(
          `Closed Roundtable \`${res.room.roomId}\`${res.decisionPost ? ` with closing decision #${res.decisionPost.seq}` : ""}.`,
          res
        );
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // MCP App Entrypoint Tool (opens / refreshes the Fugato Live side pane)
  // ---------------------------------------------------------------------------
  registerWorker(
    "codex_open_live",
    {
      title: "Fugato Live",
      description:
        "Open or refresh the interactive Fugato Live side pane showing the shared Workers + Roundtables timeline, real-time commands, touched files, pending ask_parent questions, roundtable forum threads, token usage, and run journal at zero model token cost.",
      inputSchema: {
        focusJobId: z.string().optional().describe("Optional job ID or worker name to pre-select in the live pane."),
        focusRoomId: z.string().optional().describe("Optional roundtable room ID to pre-select in the live pane.")
      },
      _meta: {
        ui: { resourceUri: LIVE_APP_URI },
        ...(!codexHost && { "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Fugato Live" },
            { type: "global", title: "Fugato Live" }
          ]
        } })
      }
    },
    async (args, extra) => {
      const viewer = requestConversation(extra);
      const state = runtime.getLiveState({ viewer });
      const scoped = state.scopedCounts;
      const summary = scoped
        ? `Fugato Live · this conversation has ${scoped.running} running, ${scoped.needsAnswer} waiting for an answer, ` +
          `${countLabel(scoped.openRooms, "open roundtable")} (${countLabel(scoped.total, "worker")}); ` +
          `${countLabel(state.counts.total - scoped.total, "more worker")} in other conversations.`
        : `Fugato Live (${state.counts.running} running, ${state.counts.needsAnswer} waiting for answer, ${state.counts.openRooms} open roundtables, ${state.counts.total} workers).`;
      return toolOk(summary, {
        ...state,
        focusJobId: runtime.resolveJob(args?.focusJobId, viewer)?.id ?? args?.focusJobId ?? null,
        focusRoomId: args?.focusRoomId ?? null
      });
    }
  );

  // ---------------------------------------------------------------------------
  // App-only Tools (hidden from model, zero model token cost)
  // ---------------------------------------------------------------------------
  const APP_ONLY_META = { ui: { visibility: ["app"] } };

  server.registerTool(
    "app_poll_state",
    {
      title: "Poll Fugato Live State",
      description: "App-only poll endpoint for the Fugato Live MCP App.",
      inputSchema: {},
      _meta: APP_ONLY_META
    },
    async (_args, extra) => {
      const state = runtime.getLiveState({ viewer: requestConversation(extra) });
      return toolOk("ok", state);
    }
  );

  server.registerTool(
    "app_report_host_context",
    {
      title: "Report Fugato Live Host Context",
      description: "App-only diagnostics: records the MCP App host context shape once per pane load.",
      inputSchema: {
        context: z.record(z.string(), z.unknown()).optional()
      },
      _meta: APP_ONLY_META
    },
    async args => {
      try {
        const ctx = args?.context || {};
        const context = describe(ctx, "hostContext");
        recordHostDiagnostic(runtime.dataDir, "hostContexts", JSON.stringify(context), {
          pid: process.pid,
          keys: Object.keys(ctx).sort(),
          context
        });
      } catch {
        // diagnostics only
      }
      return toolOk("ok");
    }
  );

  server.registerTool(
    "app_answer_question",
    {
      title: "Answer Question From Live Pane",
      description: "App-only tool allowing the user to answer a pending ask_parent question directly from Fugato Live.",
      inputSchema: {
        jobId: z.string().min(1),
        questionId: z.string().min(1),
        answer: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args, extra) => {
      try {
        const res = await runtime.answerQuestion(withConversation(args, extra));
        return toolOk("answered", res);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    "app_steer_worker",
    {
      title: "Steer Worker From Live Pane",
      description: "App-only tool allowing the user to send mid-turn steering from Fugato Live.",
      inputSchema: {
        jobId: z.string().min(1),
        message: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args, extra) => {
      try {
        const res = await runtime.steerJob(withConversation(args, extra));
        return toolOk("steered", res);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    "app_continue_worker",
    {
      title: "Continue Worker Thread From Live Pane",
      description: "App-only tool allowing the user to send a follow-up prompt on a completed worker session from Fugato Live.",
      inputSchema: {
        jobId: z.string().min(1),
        prompt: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args, extra) => {
      try {
        const res = await runtime.continueTask(withConversation(args, extra));
        return toolOk("continued", res);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    "app_cancel_worker",
    {
      title: "Cancel Worker From Live Pane",
      description: "App-only tool allowing the user to cancel an active worker from Fugato Live.",
      inputSchema: {
        jobId: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args, extra) => {
      try {
        const res = await runtime.cancelJob(withConversation(args, extra));
        return toolOk("cancelled", res);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    "app_forum_post",
    {
      title: "Post Chair Decision or Note From Live Pane",
      description: "App-only tool allowing the user (Chair) to post a decision, question, or comment in a Roundtable directly from Fugato Live.",
      inputSchema: {
        roomId: z.string().min(1),
        kind: z.enum(EVENT_KINDS),
        title: z.string().max(160).optional(),
        body: z.string().min(1).max(4000),
        replyTo: z.number().int().min(1).optional()
      },
      _meta: APP_ONLY_META
    },
    async args => {
      try {
        const res = runtime.forum.post({
          roomId: args.roomId,
          authorKind: "chair",
          authorName: "chair",
          kind: args.kind,
          title: args.title,
          body: args.body,
          replyTo: args.replyTo
        });
        return toolOk("posted", res.post);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    "app_forum_close",
    {
      title: "Close Roundtable From Live Pane",
      description: "App-only tool allowing the user (Chair) to close a Roundtable room from Fugato Live.",
      inputSchema: {
        roomId: z.string().min(1),
        decisionBody: z.string().max(4000).optional()
      },
      _meta: APP_ONLY_META
    },
    async args => {
      try {
        const res = runtime.forum.closeRoom(args);
        return toolOk("closed", res);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  return { server, runtime };
}

// Run over stdio when executed directly (resolve symlinks for symlinked plugin installs)
function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectExecution()) {
  const cliOpts = parseCliArgs(process.argv.slice(2));
  const { server, runtime } = createAntiFugatoServer(cliOpts);

  const shutdown = async () => {
    try {
      await runtime.shutdown();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.stdin.once("end", shutdown);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
