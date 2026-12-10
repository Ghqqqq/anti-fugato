import {
  App,
  applyDocumentTheme
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";

interface PendingQuestion {
  id: string;
  kind: string;
  question: string;
  options?: string[] | null;
  context?: string | null;
  expiresAt?: string | null;
}

interface AnsweredQuestion extends PendingQuestion {
  answer: string;
  answeredAt?: string;
}

interface CommandRecord {
  id?: string | null;
  command: string;
  cwd?: string | null;
  exitCode?: number | null;
  status?: string;
  durationMs?: number | null;
  outputSnippet?: string | null;
}

interface TouchedFile {
  path: string;
  kind: string;
  added?: number;
  removed?: number;
  diffSnippet?: string | null;
}

interface ActivityEntry {
  seq?: number;
  ts?: string;
  type: string;
  itemId?: string;
  command?: string;
  cwd?: string | null;
  exitCode?: number | null;
  durationMs?: number | null;
  status?: string;
  outputSnippet?: string | null;
  path?: string;
  kind?: string;
  added?: number;
  removed?: number;
  diffSnippet?: string | null;
  text?: string;
  prompt?: string;
  turnNumber?: number;
  questionId?: string;
  question?: string;
  context?: string | null;
  options?: string[] | null;
  answer?: string;
  summary: string;
}

interface LiveJob {
  id: string;
  workerName: string;
  kind?: string;
  status: string;
  role?: string | null;
  model?: string | null;
  effort?: string | null;
  sandbox?: string | null;
  cwd?: string | null;
  threadId?: string | null;
  turnCount?: number;
  roundtable?: { roomId: string; member: string } | null;
  prompt?: string;
  summary?: string | null;
  error?: string | null;
  startedAt?: string;
  updatedAt?: string;
  completedAt?: string | null;
  pendingQuestion?: PendingQuestion | null;
  answeredQuestions?: AnsweredQuestion[];
  commandsRan?: CommandRecord[];
  touchedFiles?: TouchedFile[];
  activity?: ActivityEntry[];
  steers?: { ts: string; message: string }[];
  usage?: {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    reasoningOutputTokens?: number;
    totalTokens?: number;
  } | null;
}

interface RoundtableMember {
  name: string;
  title?: string;
  label?: string;
  backend?: string;
  role?: string;
  effort?: string;
  initialPostedAt?: string | null;
  lastReadSeq?: number;
  jobIds?: string[];
  tokens?: number;
  status?: string;
  latestJobId?: string | null;
}

interface RoundtablePost {
  seq: number;
  at: string;
  initial?: boolean;
  author: { kind: "chair" | "member"; name: string };
  kind: string;
  thread: number;
  replyTo?: number | null;
  title?: string | null;
  body: string;
  label?: string | null;
  refs?: string[];
  mentions?: string[];
}

interface RoundtableTimelineTick {
  seq: number;
  at: string;
  kind: string;
  isDecision: boolean;
}

interface LiveRoom {
  roomId: string;
  title: string;
  goal: string;
  cwd?: string | null;
  status: "open" | "closed";
  intensity: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
  postCount: number;
  activeSeats: number;
  totalTokens: number;
  members: RoundtableMember[];
  timeline: RoundtableTimelineTick[];
  posts: RoundtablePost[];
}

interface JournalEntry {
  id: string;
  createdAt: string;
  type: string;
  title: string;
  body: string;
  verdict?: string | null;
  jobIds?: string[];
}

interface LiveState {
  updatedAt?: string;
  focusJobId?: string | null;
  focusRoomId?: string | null;
  counts?: { running: number; needsAnswer: number; openRooms?: number; total: number };
  jobs: LiveJob[];
  rooms?: LiveRoom[];
  journal: JournalEntry[];
}

// ---------------------------------------------------------------------------
// App State (Persistent across polls; bottom composer stays mounted)
// ---------------------------------------------------------------------------
const app = new App({ name: "anti-fugato-live", version: "0.4.0" }, {});

let state: LiveState = {
  jobs: [],
  rooms: [],
  journal: [],
  counts: { running: 0, needsAnswer: 0, openRooms: 0, total: 0 }
};

let viewMode: "roundtable" | "worker" | "journal" = "roundtable";
let selectedJobId: string | null = null;
let selectedRoomId: string | null = null;
let backToRoomId: string | null = null;
let roomFilter = "all";
let rosterCollapsed = false;
let confirmCloseRoomId: string | null = null;
let hasInitializedSelection = false;

// Chair Roundtable composer state
let rtPostKind: "decision" | "question" | "finding" | "idea" = "decision";
let rtReplyTo: number | null = null;

let menuOpen = false;
let following = true;
let busyAction = false;
let pendingViewEnter = true;
let enterTimer: ReturnType<typeof setTimeout> | null = null;
const seenRoomMaxSeq = new Map<string, number>();
let transientNotice = { text: "", state: "idle" };
let lastStreamKey = "";
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let elapsedTimer: ReturnType<typeof setInterval> | null = null;
let pollingInFlight = false;
const openFolds = new Set<string>();

// DOM handles (mounted once)
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const shellEl = $<HTMLDivElement>("shell");
const switcherBtn = $<HTMLButtonElement>("switcherBtn");
const switcherGlyph = $<HTMLSpanElement>("switcherGlyph");
const switcherDot = $<HTMLSpanElement>("switcherDot");
const switcherName = $<HTMLSpanElement>("switcherName");
const switcherSub = $<HTMLSpanElement>("switcherSub");
const workerMenu = $<HTMLDivElement>("workerMenu");
const statusChip = $<HTMLSpanElement>("statusChip");
const statusChipText = $<HTMLSpanElement>("statusChipText");
const rosterPinBtn = $<HTMLButtonElement>("rosterPinBtn");
const journalToggle = $<HTMLButtonElement>("journalToggle");
const refreshBtn = $<HTMLButtonElement>("refreshBtn");
const rosterSection = $<HTMLElement>("rosterSection");
const rosterToggle = $<HTMLButtonElement>("rosterToggle");
const rosterSummary = $<HTMLSpanElement>("rosterSummary");
const rosterBody = $<HTMLDivElement>("rosterBody");
const rosterList = $<HTMLDivElement>("rosterList");
const axisStart = $<HTMLSpanElement>("axisStart");
const axisEnd = $<HTMLSpanElement>("axisEnd");
const streamEl = $<HTMLElement>("stream");
const jumpLatestBtn = $<HTMLButtonElement>("jumpLatest");
const composerWrap = $<HTMLElement>("composerWrap");
const composerStatus = $<HTMLDivElement>("composerStatus");
const rtKindSeg = $<HTMLDivElement>("rtKindSeg");
const rtReplyChip = $<HTMLSpanElement>("rtReplyChip");
const rtReplyText = $<HTMLSpanElement>("rtReplyText");
const rtReplyClear = $<HTMLButtonElement>("rtReplyClear");
const rtTitleInput = $<HTMLInputElement>("rtTitleInput");
const composerInput = $<HTMLTextAreaElement>("composerInput");
const composerSend = $<HTMLButtonElement>("composerSend");
const composerStop = $<HTMLButtonElement>("composerStop");

// ---------------------------------------------------------------------------
// Formatting & Visual Helpers
// ---------------------------------------------------------------------------
function esc(text: unknown): string {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function shortModel(model?: string | null): string {
  if (!model) return "";
  return model.replace(/^gpt-[\d.]+-(.+)$/i, "$1");
}

function formatDurationMs(ms?: number | null): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}m${s > 0 ? `${s}s` : ""}`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60}m`;
}

function formatElapsed(startedAt?: string, completedAt?: string | null): string {
  if (!startedAt) return "";
  const start = Date.parse(startedAt);
  const end = completedAt ? Date.parse(completedAt) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  return formatDurationMs(Math.max(0, end - start));
}

function formatRelativeAge(iso?: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 5) return "now";
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function formatTokensCompact(n?: number | null): string {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return "";
  if (n < 1000) return `${n}`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

function mapJobDotState(status?: string): "live" | "ask" | "fail" | "idle" {
  if (status === "running" || status === "queued") return "live";
  if (status === "needs_answer") return "ask";
  if (status === "failed") return "fail";
  return "idle";
}

function mapJobRosterState(status?: string): "running" | "ask" | "ok" | "fail" {
  if (status === "running" || status === "queued") return "running";
  if (status === "needs_answer") return "ask";
  if (status === "failed") return "fail";
  return "ok";
}

function statusWord(status: string): string {
  switch (status) {
    case "running": return "running";
    case "queued": return "queued";
    case "needs_answer": return "needs answer";
    case "completed": return "completed";
    case "failed": return "failed";
    case "cancelled": return "stopped";
    default: return status;
  }
}

function unwrapShell(raw: string): string {
  const s = String(raw || "").trim();
  const m = s.match(/^(?:\/(?:usr\/local\/|opt\/homebrew\/)?bin\/)?(?:zsh|bash|sh)\s+-[a-z]*c\s+([\s\S]+)$/);
  if (!m) return s;
  let inner = m[1].trim();
  if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
    inner = inner.slice(1, -1).replace(/\\"/g, '"');
  }
  return inner.trim();
}

function exploreProgram(rawCommand: string): string | null {
  const cmd = unwrapShell(rawCommand);
  if (!cmd || cmd.includes("\n") || /[><`]|\$\(/.test(cmd) || cmd.length > 180) return null;
  const firstPart = cmd.split(/&&|\|\||[;|]/)[0]?.trim() || "";
  const tokens = firstPart.match(/(?:[^\s'"]+|'[^']*'|"[^"]*")+/g) || [];
  const prog = (tokens[0] || "").split("/").pop() || "";
  if (["rg", "grep", "cat", "head", "tail", "ls", "find", "tree", "wc", "stat", "file"].includes(prog)) {
    return prog;
  }
  if (prog === "sed" && tokens[1] === "-n") return "sed";
  if (prog === "git" && ["status", "diff", "log", "show", "rev-parse", "ls-files"].includes(tokens[1] || "")) {
    return `git ${tokens[1]}`;
  }
  return null;
}

function classifyVerb(rawCommand: string, failed: boolean): string {
  if (failed) return "fail";
  const clean = unwrapShell(rawCommand);
  const first = (clean.split(/\s+/)[0] || "").split("/").pop() || "";
  if (["rg", "grep", "find", "fd", "ag"].includes(first)) return "search";
  if (["cat", "head", "tail", "ls", "tree", "wc", "sed", "stat", "file"].includes(first)) return "read";
  if (/\b(test|vitest|jest|pytest|mocha)\b/.test(clean) || /^npm\s+test/.test(clean)) return "test";
  if (["git"].includes(first)) {
    const sub = clean.split(/\s+/)[1] || "";
    if (["status", "diff", "log", "show", "ls-files"].includes(sub)) return "read";
    return "run";
  }
  return "run";
}

function highlightCommandMainHtml(rawCommand: string, cwd?: string | null): string {
  let clean = unwrapShell(rawCommand);
  if (cwd) {
    const normCwd = cwd.replace(/\/+$/, "");
    if (normCwd) clean = clean.split(`${normCwd}/`).join("");
  }
  const tokens = clean.split(/(\s+)/);
  return tokens
    .map((tok, i) => {
      if (/^\s+$/.test(tok)) return tok;
      if (i === 0) return `<span class="path-base">${esc(tok)}</span>`;
      if (tok.includes("/") && !tok.startsWith("-")) {
        const idx = tok.lastIndexOf("/");
        return `<span class="path-dir">${esc(tok.slice(0, idx + 1))}</span><span class="path-base">${esc(tok.slice(idx + 1))}</span>`;
      }
      return `<span class="act-args">${esc(tok)}</span>`;
    })
    .join("");
}

function splitPath(filePath: string, cwd?: string | null): { name: string; dir: string } {
  let rel = filePath;
  if (cwd) {
    const prefix = cwd.replace(/\/+$/, "") + "/";
    if (rel.startsWith(prefix)) rel = rel.slice(prefix.length);
  }
  const slash = rel.lastIndexOf("/");
  if (slash < 0) return { name: rel, dir: "" };
  return { name: rel.slice(slash + 1), dir: rel.slice(0, slash + 1) };
}

function splitRefParts(ref: string): { base: string; line: string } {
  const m = ref.trim().match(/^(.+?)(:\d+(?:-\d+)?)$/);
  if (!m) return { base: ref.trim(), line: "" };
  return { base: m[1], line: m[2] };
}

function firstHeadline(post: RoundtablePost): string {
  if (post.title && post.title.trim()) return post.title.trim();
  const line = String(post.body || "")
    .split(/\r?\n/)
    .map(l => l.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "").trim())
    .find(Boolean);
  return line || "(empty post)";
}

// ---------------------------------------------------------------------------
// XSS-Safe Markdown Renderer (supports *italic* serif marginalia too!)
// ---------------------------------------------------------------------------
function renderInlineMd(text: string): string {
  const escaped = esc(text);
  return escaped
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
      if (/^https?:\/\//i.test(href)) {
        return `<a href="${href}" target="_blank" rel="noopener">${label}</a>`;
      }
      return `<code>${label}</code>`;
    });
}

function renderMarkdown(source: string): string {
  const lines = String(source || "").replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inCode = false;
  let codeBuf: string[] = [];
  let listType: "ul" | "ol" | null = null;

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (inCode) {
        out.push(`<pre><code>${esc(codeBuf.join("\n"))}</code></pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        closeList();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    if (!line.trim()) {
      closeList();
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      closeList();
      out.push("<hr>");
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeList();
      const lvl = heading[1].length;
      out.push(`<h${lvl}>${renderInlineMd(heading[2])}</h${lvl}>`);
      continue;
    }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      closeList();
      out.push(`<blockquote>${renderInlineMd(quote[1])}</blockquote>`);
      continue;
    }
    const ul = line.match(/^\s*[-*]\s+(.+)$/);
    if (ul) {
      if (listType !== "ul") {
        closeList();
        listType = "ul";
        out.push("<ul>");
      }
      out.push(`<li>${renderInlineMd(ul[1])}</li>`);
      continue;
    }
    const ol = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (ol) {
      if (listType !== "ol") {
        closeList();
        listType = "ol";
        out.push("<ol>");
      }
      out.push(`<li>${renderInlineMd(ol[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${renderInlineMd(line)}</p>`);
  }

  if (inCode) {
    out.push(`<pre><code>${esc(codeBuf.join("\n"))}</code></pre>`);
  }
  closeList();
  return out.join("");
}

// ---------------------------------------------------------------------------
// Worker Chronological Timeline Projection
// ---------------------------------------------------------------------------
type ProjectedNode =
  | { kind: "turn"; turnNumber: number; prompt?: string; ts?: string }
  | { kind: "explore"; key: string; items: ActivityEntry[]; totalMs: number }
  | { kind: "command"; key: string; entry: ActivityEntry; running: boolean }
  | { kind: "file"; key: string; entry: ActivityEntry }
  | { kind: "steer"; text: string }
  | { kind: "qa_resolved"; question: string; answer: string; questionId?: string; options?: string[] | null }
  | { kind: "qa_pending"; q: PendingQuestion }
  | { kind: "prose"; text: string; isFinal: boolean }
  | { kind: "tool"; label: string; running: boolean }
  | { kind: "error"; text: string };

function projectJobTimeline(job: LiveJob): ProjectedNode[] {
  const activity = job.activity || [];
  const completedItemIds = new Set(
    activity
      .filter(a => a.itemId && (a.type === "command" || a.type === "tool"))
      .map(a => a.itemId!)
  );

  const answerByQId = new Map<string, AnsweredQuestion>();
  for (const aq of job.answeredQuestions || []) answerByQId.set(aq.id, aq);
  for (const a of activity) {
    if (a.type === "answer" && a.questionId && a.answer && !answerByQId.has(a.questionId)) {
      answerByQId.set(a.questionId, {
        id: a.questionId,
        kind: "question",
        question: a.question || "",
        answer: a.answer
      });
    }
  }

  const cmdById = new Map<string, CommandRecord>();
  for (const c of job.commandsRan || []) {
    if (c.id) cmdById.set(c.id, c);
  }
  const fileByPath = new Map<string, TouchedFile>();
  for (const f of job.touchedFiles || []) fileByPath.set(f.path, f);

  const rawNodes: ProjectedNode[] = [];
  const renderedCommandIds = new Set<string>();
  const renderedFilePaths = new Set<string>();
  const isJobActive = job.status === "running" || job.status === "queued" || job.status === "needs_answer";

  let lastProseIdx = -1;
  for (let i = activity.length - 1; i >= 0; i--) {
    if (activity[i].type === "message" || activity[i].type === "review") {
      lastProseIdx = i;
      break;
    }
  }

  for (let i = 0; i < activity.length; i++) {
    const a = activity[i];
    if (a.type === "started" || a.type === "turn" || a.type === "turn_completed" || a.type === "answer") {
      continue;
    }
    if (a.type === "continued") {
      rawNodes.push({ kind: "turn", turnNumber: a.turnNumber || 2, prompt: a.prompt || a.summary, ts: a.ts });
      continue;
    }
    if (a.type === "command_start") {
      if (a.itemId && completedItemIds.has(a.itemId)) continue;
      if (!isJobActive) continue;
      rawNodes.push({ kind: "command", key: `cmd-start-${a.seq ?? i}`, entry: a, running: true });
      continue;
    }
    if (a.type === "command") {
      const full = (a.itemId ? cmdById.get(a.itemId) : null) || null;
      const merged: ActivityEntry = {
        ...a,
        command: a.command || full?.command || a.summary.replace(/\s*→.*$/, ""),
        durationMs: a.durationMs ?? full?.durationMs ?? null,
        outputSnippet: a.outputSnippet ?? full?.outputSnippet ?? null,
        exitCode: a.exitCode ?? full?.exitCode ?? null
      };
      if (a.itemId) renderedCommandIds.add(a.itemId);
      rawNodes.push({ kind: "command", key: `cmd-${a.seq ?? i}`, entry: merged, running: false });
      continue;
    }
    if (a.type === "file_change") {
      const f = a.path ? fileByPath.get(a.path) : null;
      if (a.path) renderedFilePaths.add(a.path);
      rawNodes.push({
        kind: "file",
        key: `file-${a.seq ?? i}-${a.path ?? ""}`,
        entry: { ...a, diffSnippet: a.diffSnippet ?? f?.diffSnippet ?? null }
      });
      continue;
    }
    if (a.type === "steer") {
      rawNodes.push({ kind: "steer", text: a.summary.replace(/^Steered mid-turn:\s*/, "") });
      continue;
    }
    if (a.type === "question") {
      const qid = a.questionId || "";
      if (qid && job.pendingQuestion?.id === qid) continue;
      const aq = qid ? answerByQId.get(qid) : null;
      rawNodes.push({
        kind: "qa_resolved",
        questionId: qid,
        question: a.question || aq?.question || a.summary,
        options: a.options || aq?.options || null,
        answer: aq?.answer || "(timed out / unanswered)"
      });
      continue;
    }
    if (a.type === "message" || a.type === "review") {
      const text = a.text || (i === lastProseIdx && job.summary ? job.summary : a.summary);
      rawNodes.push({ kind: "prose", text, isFinal: !isJobActive && i === lastProseIdx });
      continue;
    }
    if (a.type === "tool_start") {
      if (a.itemId && completedItemIds.has(a.itemId)) continue;
      if (!isJobActive) continue;
      rawNodes.push({ kind: "tool", label: a.summary, running: true });
      continue;
    }
    if (a.type === "tool" || a.type === "web_search") {
      rawNodes.push({ kind: "tool", label: a.summary, running: false });
      continue;
    }
    if (a.type === "error") {
      rawNodes.push({ kind: "error", text: a.summary });
    }
  }

  if (renderedCommandIds.size === 0 && (job.commandsRan || []).length > 0 && !rawNodes.some(n => n.kind === "command")) {
    for (let i = 0; i < (job.commandsRan || []).length; i++) {
      const c = job.commandsRan![i];
      rawNodes.unshift({
        kind: "command",
        key: `cmd-fb-${i}`,
        entry: {
          type: "command",
          command: c.command,
          exitCode: c.exitCode,
          durationMs: c.durationMs,
          outputSnippet: c.outputSnippet,
          summary: c.command
        },
        running: false
      });
    }
  }

  if (renderedFilePaths.size === 0 && (job.touchedFiles || []).length > 0) {
    for (let i = 0; i < (job.touchedFiles || []).length; i++) {
      const f = job.touchedFiles![i];
      rawNodes.push({
        kind: "file",
        key: `file-fb-${i}-${f.path}`,
        entry: {
          type: "file_change",
          path: f.path,
          kind: f.kind,
          added: f.added,
          removed: f.removed,
          diffSnippet: f.diffSnippet,
          summary: f.path
        }
      });
    }
  }

  if (job.summary && !rawNodes.some(n => n.kind === "prose" && n.text === job.summary)) {
    rawNodes.push({ kind: "prose", text: job.summary, isFinal: !isJobActive });
  }
  if (job.error && !rawNodes.some(n => n.kind === "error" && n.text === job.error)) {
    rawNodes.push({ kind: "error", text: job.error });
  }
  if (job.pendingQuestion) {
    rawNodes.push({ kind: "qa_pending", q: job.pendingQuestion });
  }

  const folded: ProjectedNode[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const node = rawNodes[i];
    const isExplorable = (n: ProjectedNode): n is Extract<ProjectedNode, { kind: "command" }> =>
      n.kind === "command" && !n.running && n.entry.exitCode === 0 && Boolean(exploreProgram(n.entry.command || ""));

    if (isExplorable(node)) {
      const group: ActivityEntry[] = [node.entry];
      const firstKey = node.key;
      while (i + 1 < rawNodes.length && isExplorable(rawNodes[i + 1])) {
        i++;
        group.push((rawNodes[i] as Extract<ProjectedNode, { kind: "command" }>).entry);
      }
      if (group.length >= 2) {
        const totalMs = group.reduce((sum, item) => sum + (item.durationMs || 0), 0);
        folded.push({ kind: "explore", key: `exp-${firstKey}`, items: group, totalMs });
      } else {
        folded.push(node);
      }
    } else {
      folded.push(node);
    }
  }
  return folded;
}

function renderDiffHtml(diffText: string): string {
  let lineNum = 0;
  return diffText
    .split("\n")
    .slice(0, 64)
    .map(line => {
      const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
      if (hunk) {
        lineNum = Number(hunk[1]) - 1;
        return `<div class="dl is-hunk"><span class="dl-n">@@</span><span class="dl-s">·</span><span class="dl-t">${esc(line)}</span></div>`;
      }
      const isAdd = line.startsWith("+") && !line.startsWith("+++");
      const isDel = line.startsWith("-") && !line.startsWith("---");
      if (!isDel) lineNum++;
      const sign = isAdd ? "+" : isDel ? "−" : " ";
      const cls = isAdd ? "is-add" : isDel ? "is-del" : "";
      const numLabel = isDel ? "" : lineNum > 0 ? String(lineNum) : "";
      const body = isAdd || isDel ? line.slice(1) : line;
      return `<div class="dl ${cls}"><span class="dl-n">${esc(numLabel)}</span><span class="dl-s">${sign}</span><span class="dl-t">${esc(body || " ")}</span></div>`;
    })
    .join("");
}

function renderCommandRow(entry: ActivityEntry, key: string, running: boolean, cwd?: string | null): string {
  const cmdText = entry.command || entry.summary;
  const failed = !running && entry.exitCode != null && entry.exitCode !== 0;
  const verb = running ? "run" : classifyVerb(cmdText, failed);
  const dur = formatDurationMs(entry.durationMs);
  const tail = running ? "live" : failed ? `exit ${entry.exitCode}` : dur;
  const hasDetails = Boolean(entry.outputSnippet || (entry.command && unwrapShell(entry.command) !== entry.command));

  const rowHtml = `
    <div class="act-row">
      <span class="act-verb" data-verb="${esc(verb)}">${esc(verb)}</span>
      <span class="act-main">${highlightCommandMainHtml(cmdText, cwd)}</span>
      ${tail ? `<span class="act-dur ${failed ? "is-fail" : ""}">${esc(tail)}</span>` : ""}
    </div>
  `;
  if (!hasDetails) return rowHtml;

  const isOpen = openFolds.has(key) ? "open" : "";
  return `
    <details class="cmd-fold" data-fold="${esc(key)}" ${isOpen}>
      <summary>${rowHtml}</summary>
      <div class="cmd-output">
        ${entry.command ? `<div class="cmd-raw">$ ${esc(entry.command)}</div>` : ""}
        ${entry.outputSnippet ? esc(entry.outputSnippet) : "(no output captured)"}
      </div>
    </details>
  `;
}

// ---------------------------------------------------------------------------
// Roundtable Thread Builder (roots in seq order + Staff Rail depth 1..2)
// ---------------------------------------------------------------------------
interface ThreadedPostItem {
  post: RoundtablePost;
  depth: 0 | 1 | 2;
}

function buildThreadedPosts(posts: RoundtablePost[], filter: string): ThreadedPostItem[] {
  if (filter !== "all") {
    return posts.filter(p => p.kind === filter).map(post => ({ post, depth: 0 }));
  }

  const bySeq = new Map<number, RoundtablePost>();
  const children = new Map<number, RoundtablePost[]>();
  const roots: RoundtablePost[] = [];

  for (const p of posts) bySeq.set(p.seq, p);
  for (const p of posts) {
    if (p.replyTo && bySeq.has(p.replyTo) && p.replyTo !== p.seq) {
      const list = children.get(p.replyTo) || [];
      list.push(p);
      children.set(p.replyTo, list);
    } else {
      roots.push(p);
    }
  }

  const out: ThreadedPostItem[] = [];
  const visited = new Set<number>();

  const walk = (p: RoundtablePost, depth: number) => {
    if (visited.has(p.seq)) return;
    visited.add(p.seq);
    out.push({ post: p, depth: Math.min(2, depth) as 0 | 1 | 2 });
    for (const k of children.get(p.seq) || []) walk(k, depth + 1);
  };

  for (const r of roots) walk(r, 0);
  for (const p of posts) {
    if (!visited.has(p.seq)) walk(p, 0);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Host RPCs & Actions
// ---------------------------------------------------------------------------
function toFileUri(cwd: string | null | undefined, filePath: string): string | null {
  if (!filePath) return null;
  const cleaned = filePath.trim().replace(/:\d+(?:-\d+)?$/, "");
  if (!cleaned || /\s/.test(cleaned)) return null;
  let abs = cleaned;
  if (!abs.startsWith("/")) {
    if (!cwd || !cwd.startsWith("/")) return null;
    abs = `${cwd.replace(/\/+$/, "")}/${abs.replace(/^\/+/, "")}`;
  }
  return `file://${encodeURI(abs)}`;
}

async function openFileInSidePane(cwd: string | null | undefined, filePath: string) {
  const uri = toFileUri(cwd, filePath);
  if (!uri) {
    setNotice("Reference is not a local file path.", "idle");
    return;
  }
  try {
    await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri }
      },
      z.object({ isError: z.boolean().optional() }).passthrough()
    );
  } catch {
    setNotice("File preview unavailable on this surface.", "error");
  }
}

function setNotice(text: string, stateVal = "idle") {
  transientNotice = { text, state: stateVal };
  updateComposer();
  if (text) {
    setTimeout(() => {
      if (transientNotice.text === text) {
        transientNotice = { text: "", state: "idle" };
        updateComposer();
      }
    }, 3500);
  }
}

async function runAction(label: string, fn: () => Promise<void>) {
  if (busyAction) return;
  busyAction = true;
  setNotice(label, "running");
  try {
    await fn();
    await pollOnce(true);
  } catch (err) {
    setNotice((err as Error).message || "Action failed", "error");
  } finally {
    busyAction = false;
    updateComposer();
  }
}

function getRooms(): LiveRoom[] {
  return state.rooms || [];
}

function getSelectedJob(): LiveJob | null {
  if (!state.jobs.length) return null;
  return state.jobs.find(j => j.id === selectedJobId) || state.jobs[0];
}

function getSelectedRoom(): LiveRoom | null {
  const rooms = getRooms();
  if (!rooms.length) return null;
  return rooms.find(r => r.roomId === selectedRoomId) || rooms[0];
}

// ---------------------------------------------------------------------------
// Header & Switcher Popover
// ---------------------------------------------------------------------------
function renderHeader() {
  const rooms = getRooms();
  const job = getSelectedJob();
  const room = getSelectedRoom();
  const running = state.counts?.running ?? 0;
  const waiting = state.counts?.needsAnswer ?? 0;
  const openRooms = state.counts?.openRooms ?? rooms.filter(r => r.status === "open").length;

  shellEl.dataset.view = viewMode;

  if (viewMode === "roundtable" && room) {
    const isOpen = room.status === "open";
    switcherBtn.dataset.kind = "roundtable";
    switcherGlyph.textContent = isOpen ? "◆" : "◇";
    switcherName.textContent = room.title || room.roomId;
    switcherSub.textContent = `${room.intensity} · ${room.postCount}p`;
    switcherDot.dataset.state = room.activeSeats > 0 ? "live" : "idle";
  } else if (viewMode === "journal") {
    switcherBtn.dataset.kind = "journal";
    switcherGlyph.textContent = "§";
    switcherName.textContent = "Run Journal";
    switcherSub.textContent = `${state.journal.length} entries`;
    switcherDot.dataset.state = "idle";
  } else if (job) {
    switcherBtn.dataset.kind = "worker";
    switcherGlyph.textContent = "▸";
    switcherName.textContent = job.workerName;
    const subParts = [job.role || job.kind || "worker", shortModel(job.model), job.effort].filter(Boolean);
    switcherSub.textContent = subParts.join(" · ");
    switcherDot.dataset.state = mapJobDotState(job.status);
  } else {
    switcherBtn.dataset.kind = "roundtable";
    switcherGlyph.textContent = "◆";
    switcherName.textContent = "Codex Live";
    switcherSub.textContent = "idle";
    switcherDot.dataset.state = "idle";
  }
  switcherBtn.setAttribute("aria-expanded", String(menuOpen));

  if (waiting > 0) {
    statusChip.hidden = false;
    statusChip.dataset.state = "ask";
    statusChipText.textContent = `${waiting} ask`;
    shellEl.dataset.activity = "ask";
  } else if (running > 0) {
    statusChip.hidden = false;
    statusChip.dataset.state = "live";
    statusChipText.textContent = `${running} live`;
    shellEl.dataset.activity = "live";
  } else if (openRooms > 0) {
    statusChip.hidden = false;
    statusChip.dataset.state = "resolve";
    statusChipText.textContent = `${openRooms} open`;
    shellEl.dataset.activity = "resolve";
  } else if (state.jobs.length > 0 || rooms.length > 0) {
    statusChip.hidden = false;
    statusChip.dataset.state = "idle";
    statusChipText.textContent = `${state.jobs.length} voices`;
    shellEl.dataset.activity = "idle";
  } else {
    statusChip.hidden = true;
    shellEl.dataset.activity = "idle";
  }

  const hasScore = rooms.length > 0 || state.jobs.length >= 2;
  rosterPinBtn.hidden = !hasScore;
  rosterPinBtn.classList.toggle("is-on", !rosterCollapsed);
  rosterPinBtn.setAttribute("aria-pressed", String(!rosterCollapsed));
  journalToggle.classList.toggle("is-on", viewMode === "journal");
  journalToggle.setAttribute("aria-pressed", String(viewMode === "journal"));

  // Unified Switcher Popover
  workerMenu.hidden = !menuOpen;
  if (menuOpen) {
    const groups: string[] = [];
    if (rooms.length > 0) {
      const items = rooms
        .slice(0, 8)
        .map(r => {
          const isOpen = r.status === "open";
          const active = viewMode === "roundtable" && room?.roomId === r.roomId;
          const dotState = r.activeSeats > 0 ? "live" : isOpen ? "open" : "idle";
          return `
            <button class="menu-item ${active ? "is-active" : ""}" role="menuitem" type="button"
                    data-kind="roundtable" data-state="${esc(r.status)}" data-pick-room="${esc(r.roomId)}">
              <span class="mi-glyph">${isOpen ? "◆" : "◇"}</span>
              <span class="mi-name">${esc(r.title || r.roomId)}</span>
              <span class="mi-meta">${r.postCount}p</span>
              <i class="mi-dot" data-state="${dotState}"></i>
            </button>
          `;
        })
        .join("");
      groups.push(
        `<div class="menu-group"><div class="menu-group-label"><span>Roundtables</span><b>${rooms.length}</b></div>${items}</div>`
      );
    }
    if (state.jobs.length > 0) {
      const items = state.jobs
        .slice(0, 16)
        .map(j => {
          const active = viewMode === "worker" && job?.id === j.id;
          const el = formatElapsed(j.startedAt, j.completedAt);
          const roleSuffix = j.roundtable?.member ? ` · ${j.roundtable.member}` : j.role ? ` · ${j.role}` : "";
          return `
            <button class="menu-item ${active ? "is-active" : ""}" role="menuitem" type="button"
                    data-kind="worker" data-pick-job="${esc(j.id)}">
              <span class="mi-glyph">▸</span>
              <span class="mi-name">${esc(j.workerName + roleSuffix)}</span>
              <span class="mi-meta">${esc(el)}</span>
              <i class="mi-dot" data-state="${mapJobDotState(j.status)}"></i>
            </button>
          `;
        })
        .join("");
      groups.push(
        `<div class="menu-group"><div class="menu-group-label"><span>Workers</span><b>${state.jobs.length}</b></div>${items}</div>`
      );
    }
    workerMenu.innerHTML = groups.length
      ? `${groups.join("")}<div class="menu-foot">⌘K · switch focus</div>`
      : `<div class="menu-foot">No roundtables or workers recorded yet.</div>`;
  }
}

// ---------------------------------------------------------------------------
// Shared Polyphonic Score Roster (strict CSSOM geometry — zero inline styles)
// ---------------------------------------------------------------------------
function renderRoster() {
  const rooms = getRooms();
  const jobs = state.jobs;
  const shouldShow = rooms.length > 0 || jobs.length >= 2;
  rosterSection.hidden = !shouldShow;
  if (!shouldShow) return;

  rosterSection.classList.toggle("is-collapsed", rosterCollapsed);
  rosterToggle.setAttribute("aria-expanded", String(!rosterCollapsed));

  const summaryParts: string[] = [];
  if (rooms.length > 0) summaryParts.push(`${rooms.length} room${rooms.length > 1 ? "s" : ""}`);
  if (jobs.length > 0) summaryParts.push(`${jobs.length} voice${jobs.length > 1 ? "s" : ""}`);
  const activeCount = state.counts?.running ?? 0;
  if (activeCount > 0) summaryParts.push(`${activeCount} live`);
  rosterSummary.textContent = summaryParts.join(" · ") || "—";

  if (rosterCollapsed) return;

  const visRooms = rooms.slice(0, 4);
  const visJobs = jobs.slice(0, 8);

  const now = Date.now();
  let minTs = Infinity;
  let maxTs = 0;
  let anyLive = false;

  for (const r of visRooms) {
    const s = Date.parse(r.createdAt);
    const e = r.closedAt ? Date.parse(r.closedAt) : now;
    if (Number.isFinite(s)) minTs = Math.min(minTs, s);
    if (Number.isFinite(e)) maxTs = Math.max(maxTs, e);
    if (r.status === "open") anyLive = true;
    for (const t of r.timeline || []) {
      const tt = Date.parse(t.at);
      if (Number.isFinite(tt)) {
        minTs = Math.min(minTs, tt);
        maxTs = Math.max(maxTs, tt);
      }
    }
  }
  for (const j of visJobs) {
    const s = Date.parse(j.startedAt || "");
    const isLive = j.status === "running" || j.status === "queued" || j.status === "needs_answer";
    const e = j.completedAt ? Date.parse(j.completedAt) : isLive ? now : Date.parse(j.updatedAt || "") || now;
    if (Number.isFinite(s)) minTs = Math.min(minTs, s);
    if (Number.isFinite(e)) maxTs = Math.max(maxTs, e);
    if (isLive) anyLive = true;
  }

  if (!Number.isFinite(minTs)) minTs = now - 60_000;
  if (anyLive) maxTs = Math.max(maxTs, now);
  const span = Math.max(1000, maxTs - minTs);
  const pct = (ts: number) => Math.max(1, Math.min(99, ((ts - minTs) / span) * 100));

  const activeRoom = getSelectedRoom();
  const activeJob = getSelectedJob();
  const rowsHtml: string[] = [];

  for (const r of visRooms) {
    const isOpen = r.status === "open";
    const isActive = viewMode === "roundtable" && activeRoom?.roomId === r.roomId;
    const firstSeqs = new Set(r.posts.filter(p => p.initial).map(p => p.seq));
    const ticks = (r.timeline || [])
      .map(t => {
        const at = pct(Date.parse(t.at));
        const cls = [
          "rr-tick",
          t.isDecision ? "is-decision" : "",
          !t.isDecision && firstSeqs.has(t.seq) ? "is-first" : "",
          !t.isDecision && (t.kind === "question" || t.kind === "request") ? "is-question" : ""
        ]
          .filter(Boolean)
          .join(" ");
        return `<i class="${cls}" data-at="${at.toFixed(2)}%" title="#${pad2(t.seq)} ${esc(t.kind)}"></i>`;
      })
      .join("");
    rowsHtml.push(`
      <button class="roster-row ${isActive ? "is-active" : ""}" type="button"
              data-kind="roundtable" data-state="${esc(r.status)}" data-pick-room="${esc(r.roomId)}"
              title="${esc(r.title)} (${r.postCount} posts)">
        <span class="rr-label"><span class="rr-glyph">${isOpen ? "◆" : "◇"}</span><span class="rr-name">${esc(r.title || r.roomId)}</span></span>
        <span class="rr-track">${ticks}</span>
        <span class="rr-fig">${r.postCount}p</span>
      </button>
    `);
  }

  visJobs.forEach((j, idx) => {
    const isActive = viewMode === "worker" && activeJob?.id === j.id;
    const isGroupStart = idx === 0 && visRooms.length > 0;
    const st = mapJobRosterState(j.status);
    const isLive = j.status === "running" || j.status === "queued" || j.status === "needs_answer";
    const s = Date.parse(j.startedAt || "") || minTs;
    const e = j.completedAt ? Date.parse(j.completedAt) : isLive ? now : Date.parse(j.updatedAt || "") || s + 1000;
    const from = pct(s);
    const to = Math.max(from + 2.5, pct(e));
    const width = Math.min(100 - from, Math.max(2.5, to - from));
    const el = formatElapsed(j.startedAt, j.completedAt);
    const displayName = j.roundtable?.member ? `${j.workerName} · ${j.roundtable.member}` : j.workerName;

    rowsHtml.push(`
      <button class="roster-row ${isActive ? "is-active" : ""} ${isGroupStart ? "is-group-start" : ""}" type="button"
              data-kind="worker" data-state="${st}" data-pick-job="${esc(j.id)}"
              title="${esc(displayName)} (${esc(statusWord(j.status))})">
        <span class="rr-label"><span class="rr-status" data-state="${st}"><i></i></span><span class="rr-name">${esc(displayName)}</span></span>
        <span class="rr-track"><i class="rr-bar" data-state="${st}" data-from="${from.toFixed(2)}%" data-span="${width.toFixed(2)}%"></i></span>
        <span class="rr-fig">${esc(el)}</span>
      </button>
    `);
  });

  rosterList.innerHTML = rowsHtml.join("");

  // Hydrate timeline geometry via CSSOM (no inline style attributes)
  rosterList.querySelectorAll<HTMLElement>("[data-at]").forEach(el => {
    if (el.dataset.at) el.style.setProperty("--at", el.dataset.at);
  });
  rosterList.querySelectorAll<HTMLElement>("[data-from]").forEach(el => {
    if (el.dataset.from) el.style.setProperty("--from", el.dataset.from);
    if (el.dataset.span) el.style.setProperty("--span", el.dataset.span);
  });

  axisStart.textContent = "start";
  axisEnd.textContent = anyLive ? "now" : `${formatDurationMs(span)}`;
  axisEnd.classList.toggle("is-now", anyLive);
  rosterSection.dataset.live = String(anyLive);
}

// ---------------------------------------------------------------------------
// Mounted Dual-Mode Composer
// ---------------------------------------------------------------------------
function updateComposer() {
  if (viewMode === "journal") {
    composerWrap.hidden = true;
    return;
  }

  if (viewMode === "roundtable") {
    const room = getSelectedRoom();
    if (!room) {
      composerWrap.hidden = true;
      return;
    }
    composerWrap.hidden = false;
    if (room.status !== "open") {
      composerWrap.dataset.mode = "closed";
      composerStatus.textContent = "roundtable closed · read-only archive";
      composerStatus.dataset.state = "idle";
      return;
    }

    composerWrap.dataset.mode = "roundtable";
    composerStop.hidden = true;
    composerSend.disabled = busyAction;
    composerSend.textContent = "Post";

    rtKindSeg.querySelectorAll<HTMLButtonElement>("[data-kind]").forEach(btn => {
      btn.setAttribute("aria-checked", String(btn.dataset.kind === rtPostKind));
    });

    if (rtReplyTo != null) {
      rtReplyChip.hidden = false;
      rtReplyText.textContent = `↳ #${pad2(rtReplyTo)}`;
    } else {
      rtReplyChip.hidden = true;
    }

    if (transientNotice.text) {
      composerStatus.textContent = transientNotice.text;
      composerStatus.dataset.state = transientNotice.state;
    } else {
      composerStatus.textContent = `chair · ${rtPostKind} in ${room.title || room.roomId}`;
      composerStatus.dataset.state = rtPostKind === "decision" ? "resolve" : rtPostKind === "question" ? "ask" : "idle";
    }
    composerInput.placeholder =
      rtPostKind === "decision"
        ? "Write authoritative chair decision or acceptance criteria… (Enter to post)"
        : `Post ${rtPostKind} as Chair… (Enter to post)`;
    return;
  }

  // Worker mode
  const job = getSelectedJob();
  if (!job) {
    composerWrap.hidden = true;
    return;
  }
  composerWrap.hidden = false;
  composerWrap.dataset.mode = "worker";

  const isRunning = job.status === "running" || job.status === "queued";
  const isWaiting = job.status === "needs_answer" && Boolean(job.pendingQuestion);

  composerStop.hidden = !isRunning;
  composerSend.disabled = busyAction;
  composerSend.textContent = isWaiting ? "Reply" : isRunning ? "Steer" : "Send";

  if (transientNotice.text) {
    composerStatus.textContent = transientNotice.text;
    composerStatus.dataset.state = transientNotice.state;
  } else if (isWaiting && job.pendingQuestion) {
    composerStatus.textContent = `answering ${job.workerName} (${job.pendingQuestion.id}) · resumes same turn`;
    composerStatus.dataset.state = "ask";
  } else if (isRunning) {
    composerStatus.textContent = `${job.workerName} running · Enter to steer mid-turn`;
    composerStatus.dataset.state = "running";
  } else {
    composerStatus.textContent = `thread ready · Enter to follow up with ${job.workerName}`;
    composerStatus.dataset.state = "idle";
  }

  if (isWaiting) {
    composerInput.placeholder = `Reply to ${job.workerName}…`;
  } else if (isRunning) {
    composerInput.placeholder = `Steer ${job.workerName} mid-turn…`;
  } else {
    composerInput.placeholder = `Follow up with ${job.workerName}…`;
  }
}

// ---------------------------------------------------------------------------
// Stream Key & View Renderers
// ---------------------------------------------------------------------------
function computeStreamKey(): string {
  if (viewMode === "journal") {
    return `journal:${state.journal.map(e => e.id).join(",")}`;
  }
  if (viewMode === "roundtable") {
    const r = getSelectedRoom();
    if (!r) return "room:empty";
    return [
      "room",
      r.roomId,
      r.status,
      r.updatedAt,
      r.postCount,
      r.totalTokens,
      roomFilter,
      confirmCloseRoomId || "",
      r.members.map(m => `${m.name}:${m.status}:${Boolean(m.initialPostedAt)}:${m.latestJobId || ""}`).join(",")
    ].join("|");
  }
  const job = getSelectedJob();
  if (!job) return "worker:empty";
  return [
    "worker",
    job.id,
    job.status,
    job.updatedAt,
    job.turnCount,
    job.pendingQuestion?.id || "",
    backToRoomId || job.roundtable?.roomId || "",
    (job.activity || []).length,
    (job.commandsRan || []).length,
    (job.touchedFiles || []).length,
    job.summary?.length || 0,
    job.usage?.totalTokens || 0
  ].join("|");
}

function renderRoomView(room: LiveRoom): string {
  const tokCompact = formatTokensCompact(room.totalTokens);
  const ageText = formatRelativeAge(room.createdAt);
  const allExpanded =
    room.posts.length > 0 && room.posts.every(p => openFolds.has(`rt-${room.roomId}-${p.seq}`));
  const isConfirmingClose = confirmCloseRoomId === room.roomId;

  const goalKey = `rt-goal-${room.roomId}`;
  const goalFirst = (room.goal || "").trim().split("\n")[0]?.slice(0, 120) || "";

  const seatsHtml = room.members
    .map(m => {
      const sealed = !m.initialPostedAt;
      const seatState =
        m.status === "running" || m.status === "queued"
          ? "live"
          : m.status === "needs_answer"
            ? "ask"
            : m.status === "failed"
              ? "fail"
              : sealed
                ? "sealed"
                : m.status === "completed"
                  ? "done"
                  : "idle";
      const model = m.backend === "antigravity" ? "gemini" : "codex";
      const inner = `
        <span class="seat-dot"></span>
        <span class="seat-name">${esc(m.name)}</span>
        <span class="seat-model" data-model="${esc(model)}">${esc(model)}${sealed ? `<span class="seat-tag">sealed</span>` : ""}</span>
      `;
      if (m.latestJobId) {
        return `<button class="seat is-linked" type="button" data-state="${seatState}" data-seat-job="${esc(m.latestJobId)}" data-seat-room="${esc(room.roomId)}" title="Inspect ${esc(m.name)}'s Codex transcript">${inner}</button>`;
      }
      return `<div class="seat" data-state="${seatState}" title="${esc(m.title || m.name)} (${esc(model)})">${inner}</div>`;
    })
    .join("");

  const kindCounts = new Map<string, number>();
  for (const p of room.posts) kindCounts.set(p.kind, (kindCounts.get(p.kind) || 0) + 1);

  const filterDefs = [
    { id: "all", label: "All" },
    { id: "decision", label: "Decisions" },
    { id: "candidate", label: "Candidates" },
    { id: "finding", label: "Findings" },
    { id: "question", label: "Questions" },
    { id: "idea", label: "Ideas" },
    { id: "request", label: "Requests" }
  ].filter(f => f.id === "all" || f.id === "decision" || (kindCounts.get(f.id) || 0) > 0);
  if (!filterDefs.some(f => f.id === roomFilter)) roomFilter = "all";

  const filtersHtml = filterDefs
    .map(f => {
      const count = f.id === "all" ? room.posts.length : kindCounts.get(f.id) || 0;
      return `<button class="kind-tab ${roomFilter === f.id ? "is-on" : ""}" type="button" data-kind="${esc(f.id)}" data-rt-filter="${esc(f.id)}">${esc(f.label)}<i>${count}</i></button>`;
    })
    .join("");

  const prevMaxSeq = seenRoomMaxSeq.get(room.roomId);
  const latestSeq = room.posts.length ? room.posts[room.posts.length - 1].seq : 0;
  seenRoomMaxSeq.set(room.roomId, latestSeq);

  const threaded = buildThreadedPosts(room.posts, roomFilter);
  const feedHtml =
    threaded.length === 0
      ? `<div class="empty"><p class="empty-title">No voices in this register yet.</p><p class="empty-hint">Sealed seats submit their independent first record before peers unseal.</p></div>`
      : threaded
          .map(({ post: p, depth }, idx) => {
            const foldKey = `rt-${room.roomId}-${p.seq}`;
            const isOpen = openFolds.has(foldKey) ? "open" : "";
            const isFresh = prevMaxSeq !== undefined && p.seq > prevMaxSeq;
            const authorKey = p.author.kind === "chair" ? "chair" : p.author.name;
            const headline = firstHeadline(p);
            const mentionsHtml =
              p.mentions && p.mentions.length > 0
                ? `<span class="rt-mentions">→ ${p.mentions
                    .map(
                      m =>
                        `<span class="mention ${m.toLowerCase() === "chair" ? "is-chair" : ""}">@${esc(m)}</span>`
                    )
                    .join(" ")}</span>`
                : "";
            const refsHtml =
              p.refs && p.refs.length > 0
                ? `<span class="refs">${p.refs
                    .map(ref => {
                      const { base, line } = splitRefParts(ref);
                      return `<button class="ref" type="button" data-open-ref="${esc(ref)}" title="Open ${esc(ref)}"><span class="ref-path">${esc(base)}</span>${line ? `<span class="ref-line">${esc(line)}</span>` : ""}</button>`;
                    })
                    .join("")}</span>`
                : "";

            return `
              <details class="rt-post anim-item ${isFresh ? "is-fresh" : ""}" data-stagger="${Math.min(idx + 2, 10)}" data-fold="${esc(foldKey)}" data-kind="${esc(p.kind)}" data-depth="${depth}" ${isOpen}>
                <summary class="rt-sum">
                  <span class="rt-l1">
                    <span class="rt-seq">#${pad2(p.seq)}</span>
                    <span class="rt-kind">${esc(p.kind)}</span>
                    <span class="rt-author" data-author="${esc(authorKey)}">${esc(p.author.name)}</span>
                    ${p.initial ? `<span class="rt-tag">first record</span>` : ""}
                    ${mentionsHtml}
                    ${p.replyTo ? `<span class="rt-replyto">↳ #${pad2(p.replyTo)}</span>` : ""}
                    <span class="rt-age">${esc(formatRelativeAge(p.at))}</span>
                  </span>
                  <span class="rt-l2">${esc(headline)}</span>
                </summary>
                <div class="rt-body">
                  <div class="prose-block">${renderMarkdown(p.body)}</div>
                  <div class="rt-meta">
                    ${p.label ? `<span class="certainty" data-c="${esc(p.label)}">${esc(p.label)}</span>` : ""}
                    ${refsHtml}
                    ${room.status === "open" ? `<button class="link-btn rt-reply" type="button" data-reply-seq="${p.seq}">Reply</button>` : ""}
                  </div>
                </div>
              </details>
            `;
          })
          .join("");

  return `
    <header class="room-head anim-item" data-stagger="0">
      <div class="eyebrow" data-state="${esc(room.status)}">
        <i class="dot"></i>
        <span>${esc(room.status)}</span>
        <span class="sep">/</span>
        <b>${esc(room.intensity)}</b>
        <span class="sep">/</span>
        <span>${room.members.length} seats</span>
      </div>
      <h1 class="room-title">${esc(room.title || room.roomId)}</h1>
      <div class="room-meta">
        <div class="figs">
          <span class="fig"><b>${room.postCount}</b> ${room.postCount === 1 ? "post" : "posts"}</span>
          ${tokCompact ? `<span class="fig"><b>${esc(tokCompact)}</b> tok</span>` : ""}
          ${ageText ? `<span class="fig"><b>${esc(ageText)}</b> ago</span>` : ""}
        </div>
        <div class="room-actions">
          ${room.posts.length > 0 ? `<button class="link-btn" type="button" data-rt-toggle-all="${allExpanded ? "collapse" : "expand"}">${allExpanded ? "Collapse" : "Expand all"}</button>` : ""}
          ${room.status === "open" ? `<button class="link-btn is-danger" type="button" data-rt-close="${esc(room.roomId)}">${isConfirmingClose ? "Confirm close" : "Close"}</button>` : ""}
        </div>
      </div>
      ${room.goal ? `
        <details class="brief" data-fold="${esc(goalKey)}" ${openFolds.has(goalKey) ? "open" : ""}>
          <summary><span class="brief-label">Goal</span><span class="brief-peek">${esc(goalFirst)}</span></summary>
          <div class="prose-block">${esc(room.goal)}</div>
        </details>
      ` : ""}
    </header>
    <div class="seats anim-item" data-stagger="1">${seatsHtml}</div>
    <nav class="kind-tabs" aria-label="Filter posts by kind">${filtersHtml}</nav>
    <div class="rt-feed">${feedHtml}</div>
  `;
}

function renderWorkerView(job: LiveJob): string {
  const isRunning = job.status === "running" || job.status === "queued";
  const eyebrowState = mapJobRosterState(job.status);
  const elapsed = formatElapsed(job.startedAt, job.completedAt);
  const tokCompact = formatTokensCompact(job.usage?.totalTokens);

  const linkedRoomId = job.roundtable?.roomId || backToRoomId;
  const linkedRoom = linkedRoomId ? getRooms().find(r => r.roomId === linkedRoomId) : null;
  const backBarHtml = linkedRoom
    ? `
      <button class="rt-back-bar" type="button" data-pick-room="${esc(linkedRoom.roomId)}">
        <span class="back-arrow">←</span>
        <span class="back-diamond">◆</span>
        <span class="back-name">${esc(linkedRoom.title || linkedRoom.roomId)}</span>
        ${job.roundtable?.member ? `<span class="fig">${esc(job.roundtable.member)}</span>` : ""}
      </button>
    `
    : "";

  const promptText = (job.prompt || "").trim();
  const promptFirstLine = promptText.split("\n")[0]?.slice(0, 120) || "";
  const assignKey = `assign-${job.id}`;

  const eyebrowDetail = [
    job.roundtable?.member ? `seat ${job.roundtable.member}` : job.role || job.kind || "worker",
    [shortModel(job.model), job.effort].filter(Boolean).join(" ")
  ]
    .filter(Boolean)
    .join(" · ");

  const workerHeadHtml = `
    <header class="worker-head anim-item ${isRunning ? "is-running" : ""}" data-stagger="0">
      <div class="eyebrow" data-state="${eyebrowState}">
        <i class="dot"></i>
        <span>${esc(statusWord(job.status))}</span>
        ${eyebrowDetail ? `<span class="sep">/</span><b>${esc(eyebrowDetail)}</b>` : ""}
      </div>
      <h1 class="worker-name">${esc(job.workerName)}</h1>
      <div class="figs">
        ${tokCompact ? `<span class="fig"><b>${esc(tokCompact)}</b> tok</span>` : ""}
        ${elapsed ? `<span class="fig"><b id="liveElapsed">${esc(elapsed)}</b></span>` : ""}
        ${job.sandbox ? `<span class="fig">${esc(job.sandbox)}</span>` : ""}
        ${job.turnCount && job.turnCount > 1 ? `<span class="fig"><b>${job.turnCount}</b> turns</span>` : ""}
      </div>
      ${promptText ? `
        <details class="brief" data-fold="${esc(assignKey)}" ${openFolds.has(assignKey) ? "open" : ""}>
          <summary><span class="brief-label">Brief</span><span class="brief-peek">${esc(promptFirstLine)}</span></summary>
          <div class="prose-block">${esc(promptText)}</div>
        </details>
      ` : ""}
    </header>
  `;

  const nodes = projectJobTimeline(job);
  const turns: Array<{ turnNumber: number; ts?: string; nodes: ProjectedNode[] }> = [
    { turnNumber: 1, ts: job.startedAt, nodes: [] }
  ];
  for (const node of nodes) {
    if (node.kind === "turn") {
      turns.push({ turnNumber: node.turnNumber, ts: node.ts, nodes: [] });
      if (node.prompt) {
        turns[turns.length - 1].nodes.push({ kind: "turn", turnNumber: node.turnNumber, prompt: node.prompt });
      }
    } else {
      turns[turns.length - 1].nodes.push(node);
    }
  }

  const renderNode = (node: ProjectedNode): string => {
    switch (node.kind) {
      case "turn":
        return node.prompt ? `<div class="bubble" data-label="follow-up">${esc(node.prompt)}</div>` : "";
      case "explore": {
        const isOpen = openFolds.has(node.key) ? "open" : "";
        return `
          <details class="explore" data-fold="${esc(node.key)}" ${isOpen}>
            <summary>Explored <b>${node.items.length}</b> commands${node.totalMs ? ` · ${esc(formatDurationMs(node.totalMs))}` : ""}</summary>
            <div class="explore-body">
              ${node.items.map((item, idx) => renderCommandRow(item, `${node.key}-${idx}`, false, job.cwd)).join("")}
            </div>
          </details>
        `;
      }
      case "command":
        return renderCommandRow(node.entry, node.key, node.running, job.cwd);
      case "file": {
        const filePath = node.entry.path || "";
        const { name, dir } = splitPath(filePath, job.cwd);
        const added = node.entry.added ?? 0;
        const removed = node.entry.removed ?? 0;
        const hasDiff = Boolean(node.entry.diffSnippet);
        const rowHtml = `
          <div class="file-row">
            <span class="file-path" title="${esc(filePath)}">${dir ? `<span class="path-dir">${esc(dir)}</span>` : ""}<span class="path-base">${esc(name)}</span></span>
            <span class="file-diff">
              ${added > 0 ? `<span class="add">+${added}</span>` : ""}
              ${removed > 0 ? `<span class="del">−${removed}</span>` : ""}
            </span>
            <button class="link-btn" type="button" data-open-file="${esc(filePath)}">Open</button>
          </div>
        `;
        if (!hasDiff) return rowHtml;
        const isOpen = openFolds.has(node.key) ? "open" : "";
        return `
          <details class="file-fold" data-fold="${esc(node.key)}" ${isOpen}>
            <summary>${rowHtml}</summary>
            <div class="diff-box">${renderDiffHtml(node.entry.diffSnippet!)}</div>
          </details>
        `;
      }
      case "steer":
        return `<div class="bubble is-steer" data-label="steer">${esc(node.text)}</div>`;
      case "qa_resolved": {
        const optsHtml =
          Array.isArray(node.options) && node.options.length > 0
            ? `<div class="qa-opts">${node.options
                .map((opt, idx) => {
                  const chosen = opt.trim() === node.answer.trim();
                  return `<div class="qa-opt-btn ${chosen ? "is-chosen" : "is-dim"}"><span class="qa-opt-n">${idx + 1}</span><span>${esc(opt)}</span></div>`;
                })
                .join("")}</div>`
            : "";
        return `
          <div class="qa-block resolved">
            <div class="qa-head">
              <span class="qa-label">ask_parent · answered</span>
              ${node.questionId ? `<span class="qa-id">${esc(node.questionId)}</span>` : ""}
            </div>
            <p class="qa-q">${esc(node.question)}</p>
            ${optsHtml}
            <p class="qa-ans">Reply — ${esc(node.answer)}</p>
          </div>
        `;
      }
      case "qa_pending": {
        const pq = node.q;
        const opts =
          Array.isArray(pq.options) && pq.options.length > 0
            ? `
              <div class="qa-opts">
                ${pq.options
                  .map(
                    (opt, idx) => `
                      <button class="qa-opt-btn" type="button" data-answer-opt="${esc(opt)}" ${busyAction ? "disabled" : ""}>
                        <span class="qa-opt-n">${idx + 1}</span>
                        <span>${esc(opt)}</span>
                      </button>
                    `
                  )
                  .join("")}
              </div>
            `
            : "";
        return `
          <div class="qa-block">
            <div class="qa-head">
              <span class="qa-label">ask_parent · ${esc(pq.kind || "question")}</span>
              <span class="qa-id">${esc(pq.id)}</span>
            </div>
            <p class="qa-q">${esc(pq.question)}</p>
            ${pq.context ? `<p class="qa-ctx">${esc(pq.context)}</p>` : ""}
            ${opts}
          </div>
        `;
      }
      case "tool":
        return `
          <div class="act-row">
            <span class="act-verb" data-verb="${node.running ? "run" : "read"}">${node.running ? "live" : "tool"}</span>
            <span class="act-main"><span class="act-args">${esc(node.label)}</span></span>
          </div>
        `;
      case "error":
        return `<div class="error-banner"><span class="eb-label">error</span><pre>${esc(node.text)}</pre></div>`;
      case "prose":
        return `<div class="prose-block">${renderMarkdown(node.text)}</div>`;
    }
  };

  const turnsHtml = turns
    .map((t, idx) => {
      const showTurnHead = turns.length > 1;
      return `
        <section class="turn anim-item" data-stagger="${Math.min(idx + 1, 8)}">
          ${showTurnHead ? `<div class="turn-head"><span class="turn-n">turn ${t.turnNumber}</span>${t.ts ? `<span class="turn-age">${esc(formatRelativeAge(t.ts))}</span>` : ""}</div>` : ""}
          ${t.nodes.map(renderNode).join("")}
        </section>
      `;
    })
    .join("");

  const cmdCount = (job.commandsRan || []).length;
  const cmdFailed = (job.commandsRan || []).filter(c => c.exitCode != null && c.exitCode !== 0).length;
  const fileCount = (job.touchedFiles || []).length;

  const factsHtml = `
    <div class="facts-row">
      <span>cmds <b>${cmdCount}</b>${cmdFailed > 0 ? ` (${cmdFailed} fail)` : ""}</span>
      <span>files <b>${fileCount}</b></span>
      ${tokCompact ? `<span>tokens <b>${esc(tokCompact)}</b></span>` : ""}
      ${elapsed ? `<span>elapsed <b>${esc(elapsed)}</b></span>` : ""}
      ${job.summary ? `<button class="link-btn facts-copy" type="button" data-copy-summary="true">Copy</button>` : ""}
    </div>
  `;

  return `${backBarHtml}${workerHeadHtml}${turnsHtml}${factsHtml}`;
}

function renderJournalView(): string {
  if (!state.journal.length) {
    return `
      <div class="empty">
        <p class="empty-title">The journal is blank.</p>
        <p class="empty-hint">Goals, acceptance verdicts, and decisions recorded via codex_journal persist here.</p>
      </div>
    `;
  }

  const today = new Date().toISOString().slice(0, 10);
  const byDay = new Map<string, JournalEntry[]>();
  for (const e of state.journal) {
    const day = (e.createdAt || "").slice(0, 10) || "Recent";
    const label = day === today ? "Today" : day;
    const list = byDay.get(label) || [];
    list.push(e);
    byDay.set(label, list);
  }

  const out: string[] = [];
  for (const [dayLabel, entries] of byDay.entries()) {
    out.push(`<div class="journal-day">${esc(dayLabel)}</div>`);
    for (const e of entries) {
      const hhmm = e.createdAt ? new Date(e.createdAt).toTimeString().slice(0, 5) : "";
      const meta = [e.type, e.verdict].filter(Boolean).join(" · ");
      out.push(`
        <article class="journal-item" data-kind="${esc(e.type)}" data-verdict="${esc(e.verdict || "")}">
          <span class="journal-time">${esc(hhmm)}</span>
          <div class="journal-main">
            <div class="journal-title">${esc(e.title || e.type)}</div>
            ${e.body ? `<div class="journal-sub">${esc(e.body)}</div>` : ""}
            ${meta ? `<div class="journal-meta">${esc(meta)}</div>` : ""}
          </div>
        </article>
      `);
    }
  }
  return out.join("");
}

function hydrateStreamMotion() {
  streamEl.querySelectorAll<HTMLElement>("[data-stagger]").forEach(el => {
    if (el.dataset.stagger) el.style.setProperty("--i", el.dataset.stagger);
  });
  if (pendingViewEnter) {
    pendingViewEnter = false;
    streamEl.classList.remove("is-entering");
    void streamEl.offsetWidth;
    streamEl.classList.add("is-entering");
    if (enterTimer) clearTimeout(enterTimer);
    enterTimer = setTimeout(() => {
      streamEl.classList.remove("is-entering");
    }, 520);
  }
}

function renderStream(force = false) {
  const nextKey = computeStreamKey();
  if (!force && nextKey === lastStreamKey) {
    if (viewMode === "worker") {
      const elNode = document.getElementById("liveElapsed");
      const job = getSelectedJob();
      if (elNode && job) elNode.textContent = formatElapsed(job.startedAt, job.completedAt);
    }
    return;
  }
  lastStreamKey = nextKey;

  const prevScrollTop = streamEl.scrollTop;

  if (viewMode === "journal") {
    streamEl.innerHTML = renderJournalView();
    hydrateStreamMotion();
    jumpLatestBtn.classList.remove("is-on");
    return;
  }

  if (viewMode === "roundtable") {
    const room = getSelectedRoom();
    if (!room) {
      streamEl.innerHTML = `
        <div class="empty">
          <p class="empty-title">Nothing on the score yet.</p>
          <p class="empty-hint">Voices enter when a roundtable opens or a Codex worker starts.</p>
        </div>
      `;
      jumpLatestBtn.classList.remove("is-on");
      return;
    }
    streamEl.innerHTML = renderRoomView(room);
    hydrateStreamMotion();
    streamEl.scrollTop = prevScrollTop;
    updateJumpButton();
    return;
  }

  const job = getSelectedJob();
  if (!job) {
    streamEl.innerHTML = `
      <div class="empty">
        <p class="empty-title">Nothing on the score yet.</p>
        <p class="empty-hint">Voices enter when a roundtable opens or a Codex worker starts.</p>
      </div>
    `;
    jumpLatestBtn.classList.remove("is-on");
    return;
  }

  streamEl.innerHTML = renderWorkerView(job);
  hydrateStreamMotion();
  if (following) {
    streamEl.scrollTop = streamEl.scrollHeight;
  } else {
    streamEl.scrollTop = prevScrollTop;
  }
  updateJumpButton();
}

function updateJumpButton() {
  const nearBottom = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 64;
  const show = viewMode !== "journal" && !nearBottom && !following;
  jumpLatestBtn.classList.toggle("is-on", show);
}

// ---------------------------------------------------------------------------
// Selection Helpers
// ---------------------------------------------------------------------------
function pickRoom(roomId: string) {
  selectedRoomId = roomId;
  backToRoomId = null;
  confirmCloseRoomId = null;
  rtReplyTo = null;
  roomFilter = "all";
  viewMode = "roundtable";
  menuOpen = false;
  following = false;
  pendingViewEnter = true;
  lastStreamKey = "";
  renderHeader();
  renderRoster();
  renderStream(true);
  streamEl.scrollTop = 0;
  updateComposer();
}

function pickWorker(jobId: string, fromRoomId: string | null = null) {
  selectedJobId = jobId;
  backToRoomId = fromRoomId;
  confirmCloseRoomId = null;
  viewMode = "worker";
  menuOpen = false;
  following = true;
  pendingViewEnter = true;
  lastStreamKey = "";
  renderHeader();
  renderRoster();
  renderStream(true);
  updateComposer();
}

// ---------------------------------------------------------------------------
// State Sync & Polling
// ---------------------------------------------------------------------------
function applyIncomingState(next: LiveState | undefined | null) {
  if (!next || !Array.isArray(next.jobs)) return;
  const rooms = Array.isArray(next.rooms) ? next.rooms : [];
  state = {
    updatedAt: next.updatedAt,
    counts: next.counts || {
      running: next.jobs.filter(j => j.status === "running" || j.status === "queued").length,
      needsAnswer: next.jobs.filter(j => j.status === "needs_answer").length,
      openRooms: rooms.filter(r => r.status === "open").length,
      total: next.jobs.length
    },
    jobs: next.jobs,
    rooms,
    journal: Array.isArray(next.journal) ? next.journal : []
  };

  if (next.focusRoomId && rooms.some(r => r.roomId === next.focusRoomId)) {
    selectedRoomId = next.focusRoomId;
    viewMode = "roundtable";
    hasInitializedSelection = true;
  } else if (next.focusJobId && state.jobs.some(j => j.id === next.focusJobId)) {
    selectedJobId = next.focusJobId;
    viewMode = "worker";
    hasInitializedSelection = true;
  } else if (!hasInitializedSelection) {
    const waitingJob = state.jobs.find(j => j.status === "needs_answer");
    const openRoom = rooms.find(r => r.status === "open");
    const runningJob = state.jobs.find(j => j.status === "running" || j.status === "queued");
    if (waitingJob) {
      selectedJobId = waitingJob.id;
      viewMode = "worker";
    } else if (openRoom) {
      selectedRoomId = openRoom.roomId;
      viewMode = "roundtable";
    } else if (runningJob) {
      selectedJobId = runningJob.id;
      viewMode = "worker";
    } else if (rooms.length > 0) {
      selectedRoomId = rooms[0].roomId;
      viewMode = "roundtable";
    } else if (state.jobs.length > 0) {
      selectedJobId = state.jobs[0].id;
      viewMode = "worker";
    }
    hasInitializedSelection = state.jobs.length > 0 || rooms.length > 0;
  } else {
    if (selectedJobId && !state.jobs.some(j => j.id === selectedJobId)) {
      selectedJobId = state.jobs[0]?.id ?? null;
    }
    if (selectedRoomId && !rooms.some(r => r.roomId === selectedRoomId)) {
      selectedRoomId = rooms[0]?.roomId ?? null;
    }
  }

  renderHeader();
  renderRoster();
  renderStream();
  updateComposer();
}

async function pollOnce(forceRender = false) {
  if (pollingInFlight) return;
  pollingInFlight = true;
  try {
    const res = await app.callServerTool({ name: "app_poll_state", arguments: {} });
    const sc = (res as { structuredContent?: LiveState })?.structuredContent;
    if (sc) {
      if (forceRender) lastStreamKey = "";
      applyIncomingState(sc);
    }
  } catch {
    // quiet retry
  } finally {
    pollingInFlight = false;
    scheduleNextPoll();
  }
}

function scheduleNextPoll() {
  if (pollTimer) clearTimeout(pollTimer);
  const active =
    (state.counts?.running ?? 0) > 0 ||
    (state.counts?.needsAnswer ?? 0) > 0 ||
    (state.counts?.openRooms ?? 0) > 0;
  pollTimer = setTimeout(() => void pollOnce(), active ? 1600 : 4000);
}

// ---------------------------------------------------------------------------
// Event Delegation (Bound Once)
// ---------------------------------------------------------------------------
switcherBtn.addEventListener("click", e => {
  e.stopPropagation();
  menuOpen = !menuOpen;
  renderHeader();
});

document.addEventListener("click", e => {
  if (menuOpen && !workerMenu.contains(e.target as Node) && !switcherBtn.contains(e.target as Node)) {
    menuOpen = false;
    renderHeader();
  }
});

document.addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    menuOpen = !menuOpen;
    renderHeader();
  } else if (e.key === "Escape" && menuOpen) {
    menuOpen = false;
    renderHeader();
  }
});

function toggleRoster() {
  rosterCollapsed = !rosterCollapsed;
  renderHeader();
  renderRoster();
}

rosterToggle.addEventListener("click", toggleRoster);
rosterPinBtn.addEventListener("click", toggleRoster);

workerMenu.addEventListener("click", e => {
  const el = e.target as HTMLElement;
  const roomBtn = el.closest<HTMLElement>("[data-pick-room]");
  if (roomBtn?.dataset.pickRoom) {
    pickRoom(roomBtn.dataset.pickRoom);
    return;
  }
  const jobBtn = el.closest<HTMLElement>("[data-pick-job]");
  if (jobBtn?.dataset.pickJob) {
    pickWorker(jobBtn.dataset.pickJob);
  }
});

rosterList.addEventListener("click", e => {
  const el = e.target as HTMLElement;
  const roomBtn = el.closest<HTMLElement>("[data-pick-room]");
  if (roomBtn?.dataset.pickRoom) {
    pickRoom(roomBtn.dataset.pickRoom);
    return;
  }
  const jobBtn = el.closest<HTMLElement>("[data-pick-job]");
  if (jobBtn?.dataset.pickJob) {
    pickWorker(jobBtn.dataset.pickJob);
  }
});

journalToggle.addEventListener("click", () => {
  if (viewMode === "journal") {
    viewMode = selectedRoomId && getRooms().some(r => r.roomId === selectedRoomId) ? "roundtable" : "worker";
  } else {
    viewMode = "journal";
  }
  menuOpen = false;
  pendingViewEnter = true;
  lastStreamKey = "";
  renderHeader();
  renderRoster();
  renderStream(true);
  updateComposer();
});

refreshBtn.addEventListener("click", () => {
  refreshBtn.classList.remove("is-spinning");
  void refreshBtn.offsetWidth;
  refreshBtn.classList.add("is-spinning");
  setTimeout(() => refreshBtn.classList.remove("is-spinning"), 620);
  void pollOnce(true);
});

// Obsidian pointer-tracking specular sheen on Score rows & Seat measure grid
function trackPointerGlow(container: HTMLElement, selector: string) {
  container.addEventListener(
    "pointermove",
    e => {
      const target = (e.target as HTMLElement).closest<HTMLElement>(selector);
      if (!target) return;
      const rect = target.getBoundingClientRect();
      target.style.setProperty("--mx", `${(e.clientX - rect.left).toFixed(1)}px`);
      target.style.setProperty("--my", `${(e.clientY - rect.top).toFixed(1)}px`);
    },
    { passive: true }
  );
}
trackPointerGlow(rosterList, ".roster-row");
trackPointerGlow(streamEl, ".seat");

streamEl.addEventListener(
  "scroll",
  () => {
    const nearBottom = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 64;
    following = nearBottom;
    updateJumpButton();
  },
  { passive: true }
);

jumpLatestBtn.addEventListener("click", () => {
  following = true;
  streamEl.scrollTop = streamEl.scrollHeight;
  updateJumpButton();
});

// Persist <details> open/closed state across polls
streamEl.addEventListener(
  "toggle",
  e => {
    const target = e.target as HTMLDetailsElement;
    const key = target?.dataset?.fold;
    if (!key) return;
    if (target.open) openFolds.add(key);
    else openFolds.delete(key);
  },
  true
);

streamEl.addEventListener("click", e => {
  const el = e.target as HTMLElement;

  const backRoomBtn = el.closest<HTMLElement>("[data-pick-room]");
  if (backRoomBtn?.dataset.pickRoom) {
    pickRoom(backRoomBtn.dataset.pickRoom);
    return;
  }

  const seatBtn = el.closest<HTMLElement>("[data-seat-job]");
  if (seatBtn?.dataset.seatJob) {
    pickWorker(seatBtn.dataset.seatJob, seatBtn.dataset.seatRoom || null);
    return;
  }

  const filterBtn = el.closest<HTMLButtonElement>("[data-rt-filter]");
  if (filterBtn?.dataset.rtFilter) {
    roomFilter = filterBtn.dataset.rtFilter;
    pendingViewEnter = true;
    lastStreamKey = "";
    renderStream(true);
    return;
  }

  const toggleAllBtn = el.closest<HTMLButtonElement>("[data-rt-toggle-all]");
  if (toggleAllBtn?.dataset.rtToggleAll) {
    const room = getSelectedRoom();
    if (room) {
      const expand = toggleAllBtn.dataset.rtToggleAll === "expand";
      for (const p of room.posts) {
        const key = `rt-${room.roomId}-${p.seq}`;
        if (expand) openFolds.add(key);
        else openFolds.delete(key);
      }
      lastStreamKey = "";
      renderStream(true);
    }
    return;
  }

  const closeBtn = el.closest<HTMLButtonElement>("[data-rt-close]");
  if (closeBtn?.dataset.rtClose) {
    const roomId = closeBtn.dataset.rtClose;
    if (confirmCloseRoomId !== roomId) {
      confirmCloseRoomId = roomId;
      lastStreamKey = "";
      renderStream(true);
      setTimeout(() => {
        if (confirmCloseRoomId === roomId) {
          confirmCloseRoomId = null;
          lastStreamKey = "";
          renderStream(true);
        }
      }, 4500);
      return;
    }
    confirmCloseRoomId = null;
    void runAction("Closing roundtable…", async () => {
      await app.callServerTool({
        name: "app_forum_close",
        arguments: { roomId }
      });
      setNotice("Roundtable closed", "idle");
    });
    return;
  }

  const replyBtn = el.closest<HTMLButtonElement>("[data-reply-seq]");
  if (replyBtn?.dataset.replySeq) {
    const seq = Number(replyBtn.dataset.replySeq);
    if (Number.isFinite(seq) && seq > 0) {
      rtReplyTo = seq;
      updateComposer();
      composerInput.focus();
    }
    return;
  }

  const refBtn = el.closest<HTMLElement>("[data-open-ref]");
  if (refBtn?.dataset.openRef) {
    e.preventDefault();
    e.stopPropagation();
    const room = getSelectedRoom();
    void openFileInSidePane(room?.cwd, refBtn.dataset.openRef);
    return;
  }

  const openBtn = el.closest<HTMLElement>("[data-open-file]");
  if (openBtn?.dataset.openFile) {
    e.preventDefault();
    e.stopPropagation();
    const job = getSelectedJob();
    void openFileInSidePane(job?.cwd, openBtn.dataset.openFile);
    return;
  }

  const optBtn = el.closest<HTMLButtonElement>("[data-answer-opt]");
  if (optBtn?.dataset.answerOpt) {
    const job = getSelectedJob();
    const qid = job?.pendingQuestion?.id;
    const answer = optBtn.dataset.answerOpt;
    if (job && qid) {
      void runAction("Sending answer…", async () => {
        await app.callServerTool({
          name: "app_answer_question",
          arguments: { jobId: job.id, questionId: qid, answer }
        });
        setNotice("Answer delivered · Codex resumed", "running");
      });
    }
    return;
  }

  const copyBtn = el.closest<HTMLButtonElement>("[data-copy-summary]");
  if (copyBtn) {
    const job = getSelectedJob();
    if (job?.summary && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(job.summary).then(
        () => setNotice("Report copied", "idle"),
        () => setNotice("Copy unavailable", "error")
      );
    }
  }
});

rtKindSeg.addEventListener("click", e => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-kind]");
  const kind = btn?.dataset.kind as typeof rtPostKind | undefined;
  if (kind) {
    rtPostKind = kind;
    updateComposer();
  }
});

rtReplyClear.addEventListener("click", () => {
  rtReplyTo = null;
  updateComposer();
});

async function handleComposerSubmit() {
  const text = composerInput.value.trim();
  if (!text || busyAction) return;

  if (viewMode === "roundtable") {
    const room = getSelectedRoom();
    if (!room || room.status !== "open") return;
    const title = rtTitleInput.value.trim();
    const kind = rtPostKind;
    const replyTo = rtReplyTo;

    composerInput.value = "";
    composerInput.style.height = "auto";
    rtTitleInput.value = "";
    rtReplyTo = null;

    await runAction(`Posting ${kind}…`, async () => {
      const args: Record<string, unknown> = {
        roomId: room.roomId,
        kind,
        body: text
      };
      if (title) args.title = title;
      if (replyTo) args.replyTo = replyTo;
      await app.callServerTool({ name: "app_forum_post", arguments: args });
      setNotice(`Posted ${kind} as Chair`, "resolve");
    });
    return;
  }

  const job = getSelectedJob();
  if (!job) return;

  composerInput.value = "";
  composerInput.style.height = "auto";
  following = true;

  if (job.status === "needs_answer" && job.pendingQuestion) {
    const qid = job.pendingQuestion.id;
    await runAction("Sending answer…", async () => {
      await app.callServerTool({
        name: "app_answer_question",
        arguments: { jobId: job.id, questionId: qid, answer: text }
      });
      setNotice("Answer delivered · Codex resumed", "running");
    });
  } else if (job.status === "running" || job.status === "queued") {
    await runAction("Sending steer…", async () => {
      await app.callServerTool({
        name: "app_steer_worker",
        arguments: { jobId: job.id, message: text }
      });
      setNotice("Mid-turn steer sent", "running");
    });
  } else {
    await runAction("Continuing Codex thread…", async () => {
      await app.callServerTool({
        name: "app_continue_worker",
        arguments: { jobId: job.id, prompt: text }
      });
      setNotice("Follow-up dispatched", "running");
    });
  }
}

composerSend.addEventListener("click", () => void handleComposerSubmit());
composerInput.addEventListener("input", () => {
  composerInput.style.height = "auto";
  composerInput.style.height = `${Math.min(172, composerInput.scrollHeight)}px`;
});
composerInput.addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void handleComposerSubmit();
  }
});

composerStop.addEventListener("click", () => {
  const job = getSelectedJob();
  if (!job) return;
  void runAction("Stopping Codex…", async () => {
    await app.callServerTool({
      name: "app_cancel_worker",
      arguments: { jobId: job.id }
    });
    setNotice("Worker stopped", "idle");
  });
});

// ---------------------------------------------------------------------------
// Theme Sync (Night Score dark / Paper Score light — preserve bespoke palette)
// ---------------------------------------------------------------------------
function applyTheme(theme?: string) {
  if (theme === "light" || theme === "dark") {
    document.documentElement.dataset.theme = theme;
    applyDocumentTheme(theme);
  }
}

window.addEventListener("error", ev => {
  setNotice(`UI error: ${ev.message || "unknown"}`, "error");
});

app.ontoolresult = result => {
  const sc = (result as { structuredContent?: LiveState })?.structuredContent;
  if (sc) applyIncomingState(sc);
};

app.onhostcontextchanged = ctx => {
  applyTheme(ctx.theme);
};

async function boot() {
  if (window.matchMedia?.("(prefers-color-scheme: light)").matches) {
    document.documentElement.dataset.theme = "light";
  }

  elapsedTimer = setInterval(() => {
    const job = getSelectedJob();
    if (viewMode === "worker" && job && (job.status === "running" || job.status === "queued")) {
      const elNode = document.getElementById("liveElapsed");
      if (elNode) elNode.textContent = formatElapsed(job.startedAt, job.completedAt);
    }
    if (!rosterCollapsed && ((state.counts?.running ?? 0) > 0 || (state.counts?.openRooms ?? 0) > 0)) {
      renderRoster();
    }
  }, 1000);

  try {
    await app.connect();
    const ctx = app.getHostContext();
    applyTheme(ctx?.theme);
    await pollOnce(true);
  } catch (err) {
    setNotice(`Connect failed: ${(err as Error).message}`, "error");
  }
}

void boot();
