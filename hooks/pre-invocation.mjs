#!/usr/bin/env node
/**
 * Antigravity PreInvocation lifecycle hook for Anti-Fugato.
 * Injects a concise systemMessage whenever:
 *  1. An active Codex worker is paused in `needs_answer` (ask_parent), OR
 *  2. A background Codex worker finished >=5s ago without its report being delivered or noticed.
 *
 * Fail-open: never blocks model invocation; returns `{}` on missing state or errors.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { modeReminder } from "../server/lib/session-mode.mjs";
import { conversationFromHook, recordConversationLink, remindsConversation } from "../server/lib/conversation.mjs";
import { describeHookPayload, hookDiagnosticSignature, recordHostDiagnostic } from "../server/lib/host-diagnostics.mjs";
import { InstanceRegistry } from "../server/lib/instances.mjs";
import { StateStore, safeReadJson } from "../server/lib/state-store.mjs";
import { stripTerminalControl, truncateText } from "../server/lib/report.mjs";

const UNREPORTED_GRACE_MS = 5000;
const MAX_NOTICES = 5;

function readStdin() {
  return new Promise(resolve => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(""));
  });
}

function matchesWorkspace(jobCwd, workspacePaths, hookCwd) {
  if (!jobCwd) return true;
  const normJob = path.resolve(jobCwd);
  const roots = [
    ...(Array.isArray(workspacePaths) ? workspacePaths : []),
    ...(hookCwd ? [hookCwd] : [])
  ]
    .filter(Boolean)
    .map(p => path.resolve(p));

  if (roots.length === 0) return true;
  return roots.some(root => normJob === root || normJob.startsWith(`${root}${path.sep}`));
}

export async function runPreInvocationHook(rawStdin, env = process.env) {
  let payload = {};
  try {
    payload = rawStdin.trim() ? JSON.parse(rawStdin) : {};
  } catch {
    return {};
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) payload = {};

  const dataDir =
    env.ANTI_FUGATO_DATA_DIR ||
    env.PLUGIN_DATA ||
    path.join(os.homedir(), ".gemini", "anti-fugato-data");

  // Diagnostics: which fields Antigravity sends (conversation ids, subagent links).
  // One entry per conversation and payload shape; the user's text is reduced to a length.
  try {
    if (fs.existsSync(dataDir)) {
      const described = describeHookPayload(payload);
      const signature = hookDiagnosticSignature(payload);
      recordHostDiagnostic(dataDir, "hooks", signature, described);
    }
  } catch {
    // diagnostics never block the reminders below
  }

  const current = conversationFromHook(payload, dataDir);
  if (current && current.id !== current.rootId && fs.existsSync(dataDir)) {
    recordConversationLink(dataDir, current);
  }

  const reminder = current?.rootId === current?.id ? modeReminder(dataDir, current) : "";
  const modeOnly = reminder ? { injectSteps: [{ systemMessage: { systemMessage: reminder } }] } : {};
  const indexPath = path.join(dataDir, "index.json");
  if (!fs.existsSync(indexPath)) {
    return modeOnly;
  }

  const index = safeReadJson(indexPath, null);
  const jobs = Array.isArray(index?.jobs) ? index.jobs : [];
  if (jobs.length === 0) {
    return modeOnly;
  }

  const scoped = jobs.filter(
    job => matchesWorkspace(job.cwd, payload.workspacePaths, payload.cwd) && remindsConversation(job.conversation, current)
  );
  const now = Date.now();
  const notices = reminder ? [reminder] : [];

  // 1. Urgent: workers currently paused asking the parent a question
  // A worker whose server process is gone can no longer take an answer.
  const instances = new InstanceRegistry(dataDir);
  const asking = scoped
    .filter(j => j.status === "needs_answer" && j.pendingQuestion?.id && instances.isAlive(j.owner))
    .slice(0, MAX_NOTICES);

  for (const j of asking) {
    const q = truncateText(stripTerminalControl(j.pendingQuestion.question || ""), 160);
    notices.push(
      `Anti-Fugato: ${j.backend === "claude" ? "Claude" : "Codex"} worker **${stripTerminalControl(j.workerName)}** (\`${j.id}\`) is waiting for your answer to \`${j.pendingQuestion.id}\`: "${q}". Reply with \`codex_answer(jobId="${j.id}", questionId="${j.pendingQuestion.id}", answer="...")\`.`
    );
  }

  // 2. Unreported finished jobs
  const store = new StateStore(dataDir);
  const terminalStatuses = new Set(["completed", "failed", "cancelled"]);
  const unreported = scoped
    .filter(j => {
      if (!terminalStatuses.has(j.status)) return false;
      if (j.reportDeliveredAt || j.endingNoticedAt) return false;
      const endedMs = Date.parse(j.completedAt || j.updatedAt || "");
      return Number.isFinite(endedMs) && now - endedMs >= UNREPORTED_GRACE_MS;
    })
    .slice(0, MAX_NOTICES);

  if (unreported.length > 0) {
    const summaryParts = [];
    for (const j of unreported) {
      try {
        const { marked } = store.markEndingNoticed(j.id, { turnCount: j.turnCount ?? 1 });
        if (marked) summaryParts.push(`${stripTerminalControl(j.workerName)} (\`${j.id}\`: ${j.status})`);
      } catch {
        // best effort
      }
    }
    if (summaryParts.length > 0) {
      notices.push(
        `Anti-Fugato: ${summaryParts.length} background worker(s) finished without an inspected report: ${summaryParts.join(", ")}. Call \`codex_status(jobId="<id>")\` to inspect observed evidence.`
      );
    }
  }

  if (notices.length === 0) {
    return {};
  }

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: notices.join("\n")
        }
      }
    ]
  };
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectExecution()) {
  try {
    const raw = await readStdin();
    const out = await runPreInvocationHook(raw, process.env);
    process.stdout.write(`${JSON.stringify(out)}\n`);
  } catch {
    process.stdout.write("{}\n");
  }
}
