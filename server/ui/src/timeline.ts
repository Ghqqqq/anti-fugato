// Projects a worker's raw activity log into the rows shown in its Activity tab.
import { isExploration } from "./format";
import type { ActivityEntry, AnsweredQuestion, CommandRecord, LiveJob, TouchedFile } from "./types";

export type TimelineNode =
  | { kind: "turn"; key: string; turnNumber: number; prompt?: string; ts?: string }
  | { kind: "explore"; key: string; items: ActivityEntry[]; totalMs: number }
  | { kind: "command"; key: string; entry: ActivityEntry; running: boolean }
  | { kind: "file"; key: string; entry: ActivityEntry }
  | { kind: "steer"; key: string; text: string; ts?: string }
  | { kind: "qa"; key: string; question: string; answer: string; options?: string[] | null }
  | { kind: "prose"; key: string; text: string; final: boolean }
  | { kind: "tool"; key: string; label: string; running: boolean }
  | { kind: "error"; key: string; text: string };

export function projectTimeline(job: LiveJob): TimelineNode[] {
  const activity = job.activity || [];
  const active = job.status === "running" || job.status === "queued" || job.status === "needs_answer";
  const finishedItems = new Set(
    activity.filter(a => a.itemId && (a.type === "command" || a.type === "tool" || a.type === "denied")).map(a => a.itemId!)
  );

  const answers = new Map<string, AnsweredQuestion>();
  for (const aq of job.answeredQuestions || []) answers.set(aq.id, aq);
  for (const a of activity) {
    if (a.type === "answer" && a.questionId && a.answer && !answers.has(a.questionId)) {
      answers.set(a.questionId, { id: a.questionId, kind: "question", question: a.question || "", answer: a.answer });
    }
  }

  const commandsById = new Map<string, CommandRecord>();
  for (const c of job.commandsRan || []) if (c.id) commandsById.set(c.id, c);
  const filesByPath = new Map<string, TouchedFile>();
  for (const f of job.touchedFiles || []) filesByPath.set(f.path, f);

  let lastProse = -1;
  for (let i = activity.length - 1; i >= 0; i--) {
    if (activity[i].type === "message" || activity[i].type === "review") {
      lastProse = i;
      break;
    }
  }

  const nodes: TimelineNode[] = [];
  let sawCommand = false;
  let sawFile = false;

  activity.forEach((a, i) => {
    // seq repeats once the runtime trims the log at 500 entries, so add the index.
    const key = `${a.type}-${a.seq ?? 0}-${i}`;
    switch (a.type) {
      case "continued":
        nodes.push({ kind: "turn", key, turnNumber: a.turnNumber || 2, prompt: a.prompt || a.summary, ts: a.ts });
        return;
      case "command_start":
        if (!active || (a.itemId && finishedItems.has(a.itemId))) return;
        nodes.push({ kind: "command", key, entry: a, running: true });
        return;
      case "command": {
        const full = a.itemId ? commandsById.get(a.itemId) : undefined;
        sawCommand = true;
        nodes.push({
          kind: "command",
          key,
          running: false,
          entry: {
            ...a,
            command: a.command || full?.command || a.summary.replace(/\s*→.*$/, ""),
            durationMs: a.durationMs ?? full?.durationMs ?? null,
            outputSnippet: a.outputSnippet ?? full?.outputSnippet ?? null,
            exitCode: a.exitCode ?? full?.exitCode ?? null
          }
        });
        return;
      }
      case "file_change": {
        const f = a.path ? filesByPath.get(a.path) : undefined;
        sawFile = true;
        nodes.push({ kind: "file", key, entry: { ...a, diffSnippet: a.diffSnippet ?? f?.diffSnippet ?? null } });
        return;
      }
      case "steer": {
        const note = a.itemId && job.steers?.find(s => s.id === a.itemId);
        const text = note ? `${note.message} · ${note.delivery}` : a.summary.replace(/^Steered mid-turn:\s*/, "");
        nodes.push({ kind: "steer", key, text, ts: a.ts });
        return;
      }
      case "question": {
        const qid = a.questionId || "";
        if (qid && job.pendingQuestion?.id === qid) return;
        const aq = qid ? answers.get(qid) : undefined;
        nodes.push({
          kind: "qa",
          key,
          question: a.question || aq?.question || a.summary,
          options: a.options || aq?.options || null,
          answer: aq?.answer || ""
        });
        return;
      }
      case "message":
      case "review": {
        // The job summary is the complete final message; the activity entry may be a preview.
        const final = !active && i === lastProse;
        const text = final && job.summary ? job.summary : a.text || a.summary;
        nodes.push({ kind: "prose", key, text, final });
        return;
      }
      case "tool_start":
        if (!active || (a.itemId && finishedItems.has(a.itemId))) return;
        nodes.push({ kind: "tool", key, label: a.summary, running: true });
        return;
      case "tool":
      case "web_search":
        nodes.push({ kind: "tool", key, label: a.summary, running: false });
        return;
      case "notice":
      case "denied":
      case "error":
        nodes.push({ kind: "error", key, text: a.text ? `${a.summary}: ${a.text}` : a.summary });
        return;
      default:
        return;
    }
  });

  // Older job records may lack per-item activity; fall back to the evidence lists.
  if (!sawCommand && !nodes.some(n => n.kind === "command")) {
    (job.commandsRan || []).forEach((c, i) => {
      nodes.unshift({
        kind: "command",
        key: `cmd-fallback-${i}`,
        running: false,
        entry: { type: "command", command: c.command, status: c.status, exitCode: c.exitCode, durationMs: c.durationMs, outputSnippet: c.outputSnippet, summary: c.command }
      });
    });
  }
  if (!sawFile) {
    (job.touchedFiles || []).forEach((f, i) => {
      nodes.push({
        kind: "file",
        key: `file-fallback-${i}`,
        entry: { type: "file_change", path: f.path, kind: f.kind, added: f.added, removed: f.removed, diffSnippet: f.diffSnippet, summary: f.path }
      });
    });
  }
  if (job.summary && !nodes.some(n => n.kind === "prose" && n.text === job.summary)) {
    nodes.push({ kind: "prose", key: "summary", text: job.summary, final: !active });
  }
  if (job.error) {
    // Error activity carries a 160-character summary of the same message; show the
    // full text once, and still show job.error when it is a different failure.
    const norm = (t: string) => t.replace(/\s+/g, " ").replace(/…$/, "").trim();
    const full = norm(job.error);
    const errors = nodes.filter((n): n is Extract<TimelineNode, { kind: "error" }> => n.kind === "error");
    const last = errors[errors.length - 1];
    if (last && full.startsWith(norm(last.text))) last.text = job.error;
    else if (!errors.some(n => norm(n.text) === full)) nodes.push({ kind: "error", key: "job-error", text: job.error });
  }

  // Fold runs of two or more successful read-only commands into one row.
  const folded: TimelineNode[] = [];
  const explorable = (n: TimelineNode | undefined): n is Extract<TimelineNode, { kind: "command" }> =>
    !!n && n.kind === "command" && !n.running && n.entry.exitCode === 0 && isExploration(n.entry.command || "");
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!explorable(node)) {
      folded.push(node);
      continue;
    }
    const group = [node];
    while (explorable(nodes[i + 1])) group.push(nodes[++i] as Extract<TimelineNode, { kind: "command" }>);
    if (group.length === 1) {
      folded.push(node);
    } else {
      folded.push({
        kind: "explore",
        key: `explore-${node.key}`,
        items: group.map(g => g.entry),
        totalMs: group.reduce((sum, g) => sum + (g.entry.durationMs || 0), 0)
      });
    }
  }
  return folded;
}
