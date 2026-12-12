import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import process from "node:process";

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

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 2_000;
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
const sleepCell = new Int32Array(new SharedArrayBuffer(4));
const heldLocks = new Set();

function sleepSync(ms) {
  Atomics.wait(sleepCell, 0, 0, ms);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/** A lock is abandoned when its holder process is gone, or (holder unknown) it is old. */
function lockAbandoned(lockPath, stat) {
  let holder = NaN;
  try {
    holder = Number.parseInt(fs.readFileSync(lockPath, "utf8"), 10);
  } catch {
    // unreadable: fall back to age
  }
  if (Number.isInteger(holder) && holder > 0) return !pidAlive(holder) || Date.now() - stat.mtimeMs > LOCK_STALE_MS * 6;
  return Date.now() - stat.mtimeMs > LOCK_STALE_MS;
}

/**
 * Run `fn` while holding an exclusive lock file. Several server processes (one per
 * Antigravity client) and the hook share one data directory, so read-modify-write
 * updates of shared files go through this.
 *
 * - Reentrant within a process (critical sections are synchronous).
 * - The lock file holds the holder's pid, so a crashed holder's lock is reclaimed at once.
 * - Waits at most `waitMs`, then runs unlocked rather than stalling a tool call.
 * - Releases only the lock it created (checked by inode).
 */
export function withFileLock(lockPath, fn, { waitMs = LOCK_WAIT_MS } = {}) {
  if (heldLocks.has(lockPath)) return fn();
  ensureDir(path.dirname(lockPath));
  const deadline = performance.now() + waitMs;
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, "wx", 0o600);
      fs.writeSync(fd, `${process.pid}\n`);
    } catch (err) {
      if (fd !== null || err?.code !== "EEXIST") break;
      let stat = null;
      try {
        stat = fs.statSync(lockPath);
      } catch {
        continue; // released between open and stat
      }
      if (lockAbandoned(lockPath, stat)) {
        try {
          // Only reap the file we judged abandoned, not a fresh lock that replaced it.
          if (fs.statSync(lockPath).ino === stat.ino) fs.rmSync(lockPath, { force: true });
        } catch {
          // gone already
        }
        continue;
      }
      if (performance.now() >= deadline) break;
      sleepSync(5 + Math.floor(Math.random() * 20));
    }
  }
  if (fd !== null) heldLocks.add(lockPath);
  try {
    return fn();
  } finally {
    if (fd !== null) {
      heldLocks.delete(lockPath);
      try {
        const mine = fs.fstatSync(fd).ino;
        fs.closeSync(fd);
        if (fs.statSync(lockPath).ino === mine) fs.rmSync(lockPath, { force: true });
      } catch {
        // already reaped or released
      }
    }
  }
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
    conversation: job.conversation ?? null,
    conversationRoots: job.conversationRoots ?? [],
    owner: job.owner ? { instanceId: job.owner.instanceId, pid: job.owner.pid } : null,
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
    this.indexLockPath = path.join(this.dataDir, "index.lock");
    this.journalLockPath = path.join(this.dataDir, "journal.lock");
    ensureDir(this.jobsDir);
  }

  jobPath(jobId) {
    const safeId = String(jobId).replace(/[^A-Za-z0-9._-]/g, "");
    if (!safeId || safeId !== jobId) {
      throw new Error(`Invalid jobId: ${jobId}`);
    }
    return path.join(this.jobsDir, `${safeId}.json`);
  }

  jobLockPath(jobId) {
    return `${this.jobPath(jobId)}.lock`;
  }

  saveJob(job) {
    const trimmed = {
      ...job,
      activity: Array.isArray(job.activity) ? job.activity.slice(-MAX_ACTIVITY_ENTRIES) : []
    };
    withFileLock(this.jobLockPath(job.id), () => atomicWriteJson(this.jobPath(job.id), trimmed));
    this._updateIndexWith(trimmed);
    return trimmed;
  }

  /**
   * Read-modify-write of one job against its current file, under the job's lock.
   * `mutate(job)` changes the fresh copy in place, or returns false to leave it alone.
   * Returns the saved job, the unchanged fresh job, or null when it does not exist.
   */
  updateJob(jobId, mutate) {
    return withFileLock(this.jobLockPath(jobId), () => {
      const fresh = this.loadJob(jobId);
      if (!fresh) return null;
      if (mutate(fresh) === false) return fresh;
      return this.saveJob(fresh);
    });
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
    const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
    return jobs.map(job => ({ conversation: null, conversationRoots: [], ...job }));
  }

  /** Only while the job is still finished: a newer turn may have started since it was read. */
  markDelivered(jobId, timestamp = new Date().toISOString()) {
    return this.updateJob(jobId, job => {
      if (!TERMINAL_STATUSES.has(job.status) || job.reportDeliveredAt) return false;
      job.reportDeliveredAt = timestamp;
    });
  }

  markEndingNoticed(jobId, timestamp = new Date().toISOString()) {
    return this.updateJob(jobId, job => {
      if (!TERMINAL_STATUSES.has(job.status) || job.endingNoticedAt) return false;
      job.endingNoticedAt = timestamp;
    });
  }

  _updateIndexWith(job) {
    withFileLock(this.indexLockPath, () => this._updateIndexUnlocked(job));
  }

  _updateIndexUnlocked(job) {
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
    const entries = Array.isArray(data?.entries) ? data.entries.map(entry => ({ conversation: null, ...entry })) : [];
    if (!cwd) return entries;
    const norm = path.resolve(cwd);
    return entries.filter(e => !e.cwd || path.resolve(e.cwd) === norm);
  }

  appendJournalEntry(entry) {
    return withFileLock(this.journalLockPath, () => this._appendJournalUnlocked(entry));
  }

  _appendJournalUnlocked(entry) {
    const data = safeReadJson(this.journalPath, { version: 1, entries: [] });
    const entries = Array.isArray(data?.entries) ? data.entries : [];
    const record = {
      id: entry.id || `jr_${crypto.randomBytes(4).toString("hex")}`,
      createdAt: new Date().toISOString(),
      cwd: entry.cwd ? path.resolve(entry.cwd) : null,
      conversation: entry.conversation ?? null,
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
