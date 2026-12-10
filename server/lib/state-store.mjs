import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const MAX_INDEX_JOBS = 200;
const MAX_ACTIVITY_ENTRIES = 500;
const MAX_JOURNAL_ENTRIES = 100;

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function atomicWriteJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

export function safeReadJson(filePath, fallback = null) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function summarizeJobForIndex(job) {
  return {
    id: job.id,
    workerName: job.workerName,
    kind: job.kind ?? "task",
    status: job.status,
    role: job.role ?? null,
    model: job.model ?? null,
    effort: job.effort ?? null,
    sandbox: job.sandbox ?? null,
    cwd: job.cwd ?? null,
    threadId: job.threadId ?? null,
    turnId: job.turnId ?? null,
    turnCount: job.turnCount ?? 1,
    summary: job.summary ?? null,
    error: job.error ?? null,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt ?? null,
    reportDeliveredAt: job.reportDeliveredAt ?? null,
    endingNoticedAt: job.endingNoticedAt ?? null,
    hasPendingQuestion: Boolean(job.pendingQuestion),
    pendingQuestion: job.pendingQuestion
      ? {
          id: job.pendingQuestion.id,
          kind: job.pendingQuestion.kind,
          question: job.pendingQuestion.question,
          options: job.pendingQuestion.options ?? null,
          createdAt: job.pendingQuestion.createdAt,
          expiresAt: job.pendingQuestion.expiresAt
        }
      : null,
    commandCount: Array.isArray(job.commandsRan) ? job.commandsRan.length : 0,
    touchedFileCount: Array.isArray(job.touchedFiles) ? job.touchedFiles.length : 0,
    usage: job.usage ?? null
  };
}

export class StateStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.jobsDir = path.join(this.dataDir, "jobs");
    this.indexPath = path.join(this.dataDir, "index.json");
    this.journalPath = path.join(this.dataDir, "journal.json");
    ensureDir(this.jobsDir);
  }

  jobPath(jobId) {
    const safeId = String(jobId).replace(/[^A-Za-z0-9._-]/g, "");
    if (!safeId || safeId !== jobId) {
      throw new Error(`Invalid jobId: ${jobId}`);
    }
    return path.join(this.jobsDir, `${safeId}.json`);
  }

  saveJob(job) {
    const trimmed = {
      ...job,
      activity: Array.isArray(job.activity) ? job.activity.slice(-MAX_ACTIVITY_ENTRIES) : []
    };
    atomicWriteJson(this.jobPath(job.id), trimmed);
    this._updateIndexWith(trimmed);
    return trimmed;
  }

  loadJob(jobId) {
    try {
      return safeReadJson(this.jobPath(jobId), null);
    } catch {
      return null;
    }
  }

  listIndex() {
    const data = safeReadJson(this.indexPath, { version: 1, jobs: [] });
    return Array.isArray(data?.jobs) ? data.jobs : [];
  }

  markDelivered(jobId, timestamp = new Date().toISOString()) {
    const job = this.loadJob(jobId);
    if (!job || job.reportDeliveredAt) return job;
    job.reportDeliveredAt = timestamp;
    return this.saveJob(job);
  }

  markEndingNoticed(jobId, timestamp = new Date().toISOString()) {
    const job = this.loadJob(jobId);
    if (!job) return null;
    job.endingNoticedAt = timestamp;
    return this.saveJob(job);
  }

  _updateIndexWith(job) {
    const existing = this.listIndex();
    const summary = summarizeJobForIndex(job);
    const filtered = existing.filter(entry => entry && entry.id !== job.id);
    filtered.unshift(summary);

    // Keep active/needs_answer jobs + newest finished jobs within cap
    const active = filtered.filter(j => j.status === "running" || j.status === "queued" || j.status === "needs_answer");
    const inactive = filtered
      .filter(j => j.status !== "running" && j.status !== "queued" && j.status !== "needs_answer")
      .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));

    const kept = [...active, ...inactive].slice(0, MAX_INDEX_JOBS);
    atomicWriteJson(this.indexPath, {
      version: 1,
      updatedAt: new Date().toISOString(),
      jobs: kept
    });
  }

  // Lightweight Run Journal (survives conversation compaction)
  getJournal(cwd = null) {
    const data = safeReadJson(this.journalPath, { version: 1, entries: [] });
    const entries = Array.isArray(data?.entries) ? data.entries : [];
    if (!cwd) return entries;
    const norm = path.resolve(cwd);
    return entries.filter(e => !e.cwd || path.resolve(e.cwd) === norm);
  }

  appendJournalEntry(entry) {
    const data = safeReadJson(this.journalPath, { version: 1, entries: [] });
    const entries = Array.isArray(data?.entries) ? data.entries : [];
    const record = {
      id: entry.id || `jr_${crypto.randomBytes(4).toString("hex")}`,
      createdAt: new Date().toISOString(),
      cwd: entry.cwd ? path.resolve(entry.cwd) : null,
      type: entry.type || "note", // goal | verdict | decision | note
      title: String(entry.title || "").slice(0, 200),
      body: String(entry.body || "").slice(0, 8000),
      jobIds: Array.isArray(entry.jobIds) ? entry.jobIds.slice(0, 20) : [],
      verdict: entry.verdict ?? null // accepted | reworked | rejected | pending
    };
    entries.unshift(record);
    atomicWriteJson(this.journalPath, {
      version: 1,
      updatedAt: new Date().toISOString(),
      entries: entries.slice(0, MAX_JOURNAL_ENTRIES)
    });
    return record;
  }
}
