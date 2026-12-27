const MAX_SUMMARY_CHARS = 8000;
const MAX_OUTPUT_SNIPPET_CHARS = 800;

/**
 * Strip ANSI / OSC control sequences for clean display while keeping UTF-8 text intact.
 */
export function stripTerminalControl(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

export function truncateText(text, limit) {
  const clean = stripTerminalControl(String(text ?? "")).trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, Math.max(0, limit - 16))}\n… [truncated]`;
}

/**
 * Developer instructions appended to Codex worker prompts to encourage
 * clean evidence-aware reporting and proactive use of ask_parent when blocked.
 */
export const WORKER_DEVELOPER_INSTRUCTIONS = [
  "You are an engineering worker dispatched by Antigravity (the orchestrating parent agent).",
  "Stay strictly within the assigned scope, cwd, and acceptance criteria.",
  "If you hit genuine ambiguity, missing requirements, or need a decision outside your scope, call the `ask_parent` MCP tool (mcp__anti_fugato_parent__ask_parent) instead of guessing silently.",
  "Never claim you ran tests or commands you did not actually execute — the runtime captures every command execution independently.",
  "End your final response concisely with: (1) What you found or changed, (2) Checks you ran and their outcomes, (3) Any remaining assumptions, risks, or blockers."
].join("\n");

/**
 * Build an Evidence-First Report v2 object from a job record.
 * Strictly separates runtime-observed evidence (`evidence.commandsRan`, `evidence.touchedFiles`)
 * from Codex's self-reported text (`summary`).
 */
export function buildReportV2(job, { includeDetails = false } = {}) {
  const commandsRan = (job.commandsRan ?? []).map(cmd => ({
    command: stripTerminalControl(cmd.command ?? ""),
    cwd: cmd.cwd ?? null,
    exitCode: cmd.exitCode ?? null,
    status: cmd.status ?? "completed",
    durationMs: cmd.durationMs ?? null,
    ...(includeDetails && cmd.outputSnippet
      ? { outputSnippet: truncateText(cmd.outputSnippet, MAX_OUTPUT_SNIPPET_CHARS) }
      : {})
  }));

  const touchedFiles = (job.touchedFiles ?? []).map(fc => ({
    path: fc.path,
    kind: fc.kind ?? "update",
    ...(typeof fc.added === "number" ? { added: fc.added } : {}),
    ...(typeof fc.removed === "number" ? { removed: fc.removed } : {})
  }));

  const pendingQuestion = job.pendingQuestion
    ? {
        id: job.pendingQuestion.id,
        kind: job.pendingQuestion.kind ?? "question",
        question: stripTerminalControl(job.pendingQuestion.question ?? ""),
        options: job.pendingQuestion.options ?? null,
        context: job.pendingQuestion.context ? truncateText(job.pendingQuestion.context, 2000) : null,
        expiresAt: job.pendingQuestion.expiresAt ?? null
      }
    : null;

  let next = null;
  if (job.status === "needs_answer" && pendingQuestion) {
    next = `Call codex_answer(jobId="${job.id}", questionId="${pendingQuestion.id}", answer="<your answer>") to unblock ${job.workerName} in the same turn.`;
  } else if (job.status === "running" || job.status === "queued") {
    next = `Call codex_wait(jobId="${job.id}") to continue waiting, or codex_steer(jobId="${job.id}", message="...") to redirect mid-turn.`;
  } else if (job.status === "completed") {
    next = `Verify evidence (commandsRan + actual git diff). To follow up on the same thread, call codex_continue(jobId="${job.id}", prompt="...").`;
  } else if (job.status === "cancelled") {
    next = `Worker stopped. Its thread (${job.threadId ?? "none"}) and edits remain intact; call codex_continue(jobId="${job.id}", prompt="...") if you want to resume.`;
  } else if (job.status === "failed") {
    next = `Inspect error and commandsRan before retrying or continuing.`;
  }

  if (job.host === "codex") next = next?.replaceAll("codex_", "fugato_");
  const elapsedMs = job.startedAt
    ? Math.max(0, (job.completedAt ? Date.parse(job.completedAt) : Date.now()) - Date.parse(job.startedAt))
    : 0;

  return {
    schemaVersion: 2,
    backend: job.backend || "codex",
    host: job.host || "antigravity",
    title: job.title ?? null,
    unconfirmedSteers: (job.steers || []).filter(s => s.delivery === "unconfirmed").map(s => s.id),
    deniedActions: job.deniedActions || [],
    status: job.status,
    worker: job.workerName,
    jobId: job.id,
    threadId: job.threadId ?? null,
    turnId: job.turnId ?? null,
    turnCount: job.turnCount ?? 1,
    profileDescription: job.backend === "claude" ? "Restricted CLI tools, not an OS sandbox" :
      job.backend === "antigravity" ? "Antigravity native permissions" : "Codex sandbox",
    kind: job.kind ?? "task",
    role: job.role ?? null,
    model: job.actualModel || job.model || null,
    effort: job.effort ?? null,
    sandbox: job.sandbox ?? null,
    cwd: job.cwd ?? null,
    elapsedMs,
    summary: job.summary ? truncateText(job.summary, MAX_SUMMARY_CHARS) : null,
    error: job.error ? stripTerminalControl(job.error) : null,
    pendingQuestion,
    evidence: {
      note: "Observed from worker execution events, independent of model claims.",
      commandsRan,
      touchedFiles
    },
    usage: job.usage ?? null,
    recentActivity: (job.activity ?? []).slice(includeDetails ? -50 : -8),
    ...(includeDetails
      ? {
          answeredQuestions: job.answeredQuestions ?? [],
          steers: job.steers ?? []
        }
      : {}),
    next
  };
}

/**
 * Render a concise, human- & model-friendly markdown text block from Report v2.
 */
export function formatReportText(report) {
  const lines = [];
  const headerBits = [
    `**${report.worker}** (\`${report.jobId}\`)`,
    `status: \`${report.status}\``,
    report.backend === "antigravity" ? "Gemini" : report.backend === "claude" ? "Claude" : "Codex",
    report.model ? `model: \`${report.model}\` (${report.effort ?? "default"})` : null,
    report.sandbox ? `${report.backend === "claude" ? "tool profile" : "sandbox"}: \`${report.sandbox}\`` : null,
    `elapsed: ${(report.elapsedMs / 1000).toFixed(1)}s`
  ].filter(Boolean);
  lines.push(headerBits.join(" · "));

  if (report.threadId) {
    lines.push(`threadId: \`${report.threadId}\` (turn ${report.turnCount})`);
  }

  if (report.status === "needs_answer" && report.pendingQuestion) {
    lines.push("");
    lines.push(`### Pending Question (\`${report.pendingQuestion.id}\`)`);
    lines.push(report.pendingQuestion.question);
    if (report.pendingQuestion.context) {
      lines.push(`\nContext: ${report.pendingQuestion.context}`);
    }
    if (Array.isArray(report.pendingQuestion.options) && report.pendingQuestion.options.length > 0) {
      lines.push("Options:");
      for (const opt of report.pendingQuestion.options) {
        lines.push(`- ${opt}`);
      }
    }
  }

  if (report.error) {
    lines.push("");
    lines.push(`### Error`);
    lines.push(report.error);
  }

  if (report.summary) {
    lines.push("");
    lines.push("### Worker Report (Model Statement)");
    lines.push(report.summary);
  }

  lines.push("");
  lines.push("### Observed Evidence (Captured by Runtime)");
  if (report.evidence.touchedFiles.length === 0) {
    lines.push("- Touched files: none observed");
  } else {
    lines.push(`- Touched files (${report.evidence.touchedFiles.length}):`);
    for (const f of report.evidence.touchedFiles.slice(0, 30)) {
      const counts = typeof f.added === "number" || typeof f.removed === "number"
        ? ` (+${f.added ?? 0} -${f.removed ?? 0})`
        : "";
      lines.push(`  - \`${f.path}\` [${f.kind}]${counts}`);
    }
    if (report.evidence.touchedFiles.length > 30) {
      lines.push(`  - … and ${report.evidence.touchedFiles.length - 30} more`);
    }
  }

  if (report.evidence.commandsRan.length === 0) {
    lines.push("- Commands executed: none observed");
  } else {
    lines.push(`- Commands executed (${report.evidence.commandsRan.length}):`);
    for (const cmd of report.evidence.commandsRan.slice(-20)) {
      const code = cmd.exitCode === null || cmd.exitCode === undefined ? cmd.status : `exit ${cmd.exitCode}`;
      const dur = typeof cmd.durationMs === "number" ? ` · ${cmd.durationMs}ms` : "";
      lines.push(`  - \`${cmd.command}\` → **${code}**${dur}`);
    }
    if (report.evidence.commandsRan.length > 20) {
      lines.push(`  - (showing last 20 of ${report.evidence.commandsRan.length} commands)`);
    }
  }

  if (report.usage && typeof report.usage.totalTokens === "number") {
    const cached = report.usage.cachedInputTokens ? `, cached: ${report.usage.cachedInputTokens}` : "";
    const reasoning = report.usage.reasoningOutputTokens ? `, reasoning: ${report.usage.reasoningOutputTokens}` : "";
    lines.push(`- Tokens: total ${report.usage.totalTokens} (in: ${report.usage.inputTokens ?? 0}${cached}, out: ${report.usage.outputTokens ?? 0}${reasoning})`);
  }

  if (report.status === "running" && report.recentActivity.length > 0) {
    lines.push("");
    lines.push("### Recent Activity");
    for (const act of report.recentActivity.slice(-5)) {
      lines.push(`- [${act.type}] ${act.summary}`);
    }
  }

  if (report.unconfirmedSteers?.length) lines.push("Steering delivery unconfirmed. Inspect steers before resending.");
  if (report.deniedActions?.length) lines.push(`Denied actions: ${report.deniedActions.length}. See deniedActions for guidance.`);
  if (report.next) {
    lines.push("");
    lines.push(`**Next:** ${report.next}`);
  }

  return lines.join("\n");
}
