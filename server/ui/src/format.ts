import type { LiveJob, LiveRoom, RoundtablePost } from "./types";

export type JobTone = "running" | "waiting" | "done" | "failed" | "stopped";

export function jobTone(status?: string): JobTone {
  switch (status) {
    case "running":
    case "queued":
      return "running";
    case "needs_answer":
      return "waiting";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    default:
      return "done";
  }
}

export function statusLabel(status?: string): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "needs_answer":
      return "Needs answer";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "cancelled":
    case "interrupted":
      return "Stopped";
    default:
      return status ? status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ") : "Unknown";
  }
}

export function seatName(job: LiveJob): string {
  return job.roundtable?.memberName || job.roundtable?.member || "";
}

export function isActive(job: LiveJob): boolean {
  return job.status === "running" || job.status === "queued" || job.status === "needs_answer";
}

export function providerLabel(backend?: string): string {
  return backend === "claude" ? "Claude" : backend === "antigravity" ? "Gemini" : "Codex";
}

export function shortModel(model?: string | null): string {
  if (!model) return "";
  return model.replace(/^gpt-[\d.]+-/, "").replace(/^gemini-[\d.]+-/, "");
}

export function formatDuration(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

export function elapsed(startedAt?: string | null, completedAt?: string | null, now = Date.now()): string {
  if (!startedAt) return "";
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return "";
  const end = completedAt ? Date.parse(completedAt) : now;
  return formatDuration(Math.max(0, end - start));
}

export function relativeAge(iso?: string | null, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 10) return "just now";
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const d = Math.floor(hr / 24);
  return `${d}d ago`;
}

export function untilLabel(iso?: string | null, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const sec = Math.round((t - now) / 1000);
  if (sec <= 0) return "expired";
  if (sec < 60) return `expires in ${sec}s`;
  return `expires in ${Math.ceil(sec / 60)}m`;
}

export function compactNumber(n?: number | null): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function firstLine(text?: string | null, max = 160): string {
  const line = String(text || "")
    .split(/\r?\n/)
    .map(l => l.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "").replace(/^\d+[.)]\s+/, "").trim())
    .find(Boolean);
  if (!line) return "";
  const plain = line.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

/** A multi-line Chair post sends its first line as the title. */
export function splitChairPost(text: string): { title?: string; body: string } {
  const lines = text.trim().split(/\r?\n/);
  const first = lines[0].replace(/^#+\s*/, "").trim();
  const rest = lines.slice(1).join("\n").trim();
  return rest && first && first.length <= 160 ? { title: first, body: rest } : { body: text.trim() };
}

export function postHeadline(post: RoundtablePost): string {
  return (post.title && post.title.trim()) || firstLine(post.body) || "(empty post)";
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export function unwrapShell(raw: string): string {
  const s = String(raw || "").trim();
  const m = s.match(/^(?:\/(?:usr\/local\/|opt\/homebrew\/)?bin\/)?(?:zsh|bash|sh)\s+-[a-z]*c\s+([\s\S]+)$/);
  if (!m) return s;
  let inner = m[1].trim();
  if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
    inner = inner.slice(1, -1).replace(/\\"/g, '"');
  }
  return inner.trim();
}

export function displayCommand(raw: string, cwd?: string | null): string {
  let clean = unwrapShell(raw);
  const base = (cwd || "").replace(/\/+$/, "");
  if (base) clean = clean.split(`${base}/`).join("");
  return clean;
}

const READ_PROGRAMS = new Set(["rg", "grep", "cat", "head", "tail", "ls", "find", "fd", "tree", "wc", "stat", "file"]);
const READ_GIT = new Set(["status", "diff", "log", "show", "rev-parse", "ls-files", "blame"]);

/** True for read-only exploration commands that can be folded into one row. */
export function isExploration(raw: string): boolean {
  const cmd = unwrapShell(raw);
  if (!cmd || cmd.includes("\n") || /[><`]|\$\(/.test(cmd) || cmd.length > 200) return false;
  const firstPart = cmd.split(/&&|\|\||[;|]/)[0]?.trim() || "";
  const tokens = firstPart.match(/(?:[^\s'"]+|'[^']*'|"[^"]*")+/g) || [];
  const prog = (tokens[0] || "").split("/").pop() || "";
  if (READ_PROGRAMS.has(prog)) return true;
  if (prog === "sed" && tokens[1] === "-n") return true;
  return prog === "git" && READ_GIT.has(tokens[1] || "");
}

const TEST_COMMAND = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|node\s+--test\b|npx\s+(?:vitest|jest|mocha|playwright\s+test)\b|(?:vitest|jest|mocha|pytest|tox)\b|python3?\s+-m\s+(?:pytest|unittest)\b|(?:cargo|go|dotnet|mvn|gradle|\.\/gradlew)\s+test\b|make\s+(?:test|check)\b)/;

export function isTestCommand(raw: string): boolean {
  return unwrapShell(raw)
    .split(/&&|\|\||;/)
    .some(part => TEST_COMMAND.test(part.trim().replace(/^(?:[A-Z_][A-Z0-9_]*=\S+\s+)+/, "")));
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export function relPath(filePath: string, cwd?: string | null): string {
  const prefix = (cwd || "").replace(/\/+$/, "");
  if (prefix && filePath.startsWith(`${prefix}/`)) return filePath.slice(prefix.length + 1);
  return filePath;
}

export function splitPath(filePath: string, cwd?: string | null): { dir: string; name: string } {
  const rel = relPath(filePath, cwd);
  const slash = rel.lastIndexOf("/");
  if (slash < 0) return { dir: "", name: rel };
  return { dir: rel.slice(0, slash + 1), name: rel.slice(slash + 1) };
}

export function toFileUri(cwd: string | null | undefined, filePath: string): string | null {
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

// ---------------------------------------------------------------------------
// Overview helpers
// ---------------------------------------------------------------------------

/** One-line description of what a job is doing or did, for list rows. */
export function jobHeadline(job: LiveJob): { text: string; mono: boolean } {
  if (job.status === "needs_answer" && job.pendingQuestion) {
    return { text: job.pendingQuestion.question, mono: false };
  }
  if (job.status === "failed" && job.error) return { text: job.error, mono: false };
  const activity = job.activity || [];
  if (job.status === "running" || job.status === "queued") {
    const done = new Set(activity.filter(a => (a.type === "command" || a.type === "denied") && a.itemId).map(a => a.itemId));
    for (let i = activity.length - 1; i >= 0; i--) {
      const a = activity[i];
      if (a.type === "command_start" && !(a.itemId && done.has(a.itemId))) {
        return { text: displayCommand(a.command || a.summary, job.cwd), mono: true };
      }
      if (a.type === "message" || a.type === "review") return { text: firstLine(a.text || a.summary), mono: false };
      if (a.type === "command") return { text: displayCommand(a.command || a.summary, job.cwd), mono: true };
      if (a.type === "file_change") return { text: `Edited ${relPath(a.path || "", job.cwd)}`, mono: false };
    }
    return { text: firstLine(job.title || job.prompt) || "Starting…", mono: false };
  }
  if (job.summary) return { text: firstLine(job.summary), mono: false };
  return { text: firstLine(job.title || job.prompt), mono: false };
}

export function roomHeadline(room: LiveRoom): { label: string; text: string } {
  const decision = [...room.posts].reverse().find(p => p.kind === "decision");
  if (decision) return { label: "Decision", text: postHeadline(decision) };
  const last = room.posts[room.posts.length - 1];
  if (last) return { label: last.author.kind === "chair" ? "Chair" : last.author.name, text: postHeadline(last) };
  return { label: "", text: firstLine(room.goal) };
}

export function jobSortKey(job: LiveJob): number {
  return Date.parse(job.updatedAt || job.startedAt || "") || 0;
}
