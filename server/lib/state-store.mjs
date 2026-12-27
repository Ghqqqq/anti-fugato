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
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Preserve the original write error.
    }
    throw err;
  }
}

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 2_000;
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
const ACTIVE_STATUSES = new Set(["queued", "running", "needs_answer"]);
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

/** Thrown by `withFileLock(..., { onTimeout: "throw" })` when the lock stays held past `waitMs`. */
export class LockBusyError extends Error {
  constructor(lockPath) {
    super("Anti-Fugato state is busy in another process; try again in a moment.");
    this.name = "LockBusyError";
    this.code = "ELOCKBUSY";
    this.lockPath = lockPath;
  }
}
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

/** A dead pid is definitive; age alone can be a wall-clock jump after sleep. */
function lockAbandoned(lockPath, stat, confirmed) {
  let holder = NaN;
  try {
    holder = Number.parseInt(fs.readFileSync(lockPath, "utf8"), 10);
  } catch {
    // unreadable: fall back to age
  }
  const known = Number.isInteger(holder) && holder > 0;
  if (known && !pidAlive(holder)) return true;
  return confirmed && Date.now() - stat.mtimeMs > LOCK_STALE_MS * (known ? 6 : 1);
}

function reapLock(lockPath, ino) {
  const tombstone = `${lockPath}.reap.${process.pid}.${crypto.randomBytes(8).toString("hex")}`;
  fs.renameSync(lockPath, tombstone);
  try {
    let moved;
    try {
      moved = fs.statSync(tombstone);
    } catch {
      // Restore a lock we cannot verify, just as for an inode mismatch.
    }
    if (moved?.ino !== ino) {
      // Another reaper won. A third contender can still acquire in the window
      // between rename and restore; link never overwrites that newer lock.
      try {
        fs.linkSync(tombstone, lockPath);
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
      }
    }
  } finally {
    fs.rmSync(tombstone, { force: true });
  }
}

/**
 * Run `fn` while holding an exclusive lock file. Several server processes (one per
 * Antigravity client) and the hook share one data directory, so read-modify-write
 * updates of shared files go through this.
 *
 * - Reentrant within a process (critical sections are synchronous).
 * - The lock file holds the holder's pid, so a crashed holder's lock is reclaimed at once.
 * - Waits at most `waitMs`. Then `onTimeout` decides: "run" runs `fn` unlocked (for
 *   writes that must not be lost and are safe to repeat), "throw" throws LockBusyError
 *   (claims and other decisions that must be exclusive), "skip" returns undefined
 *   without running `fn` (optional bookkeeping such as diagnostics).
 * - Releases only the lock it created (checked by inode).
 */
export function withFileLock(lockPath, fn, { waitMs = LOCK_WAIT_MS, onTimeout = "run" } = {}) {
  if (heldLocks.has(lockPath)) return fn();
  ensureDir(path.dirname(lockPath));
  const deadline = performance.now() + waitMs;
  const confirmMs = Math.max(1000, waitMs / 2);
  let observed = null;
  let fd = null;
  do {
    try {
      fd = fs.openSync(lockPath, "wx", 0o600);
      fs.writeSync(fd, `${process.pid}\n`);
      break;
    } catch (err) {
      if (fd !== null) break;
      if (err?.code === "EEXIST") {
        try {
          const stat = fs.statSync(lockPath);
          const now = performance.now();
          if (observed?.ino !== stat.ino) observed = { ino: stat.ino, since: now };
          if (lockAbandoned(lockPath, stat, now - observed.since >= confirmMs)) {
            reapLock(lockPath, stat.ino);
            observed = null;
          }
        } catch {
          observed = null;
        }
      } else {
        observed = null;
      }
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    sleepSync(Math.min(remaining, 5 + Math.floor(Math.random() * 21)));
  } while (performance.now() < deadline);
  if (fd === null && onTimeout === "throw") throw new LockBusyError(lockPath);
  if (fd === null && onTimeout === "skip") return undefined;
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
    host: job.host ?? "antigravity",
    backend: job.backend ?? "codex",
    title: job.title ?? null,
    model: job.actualModel || job.model || null,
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

  _trimmed(job) {
    return {
      ...job,
      activity: Array.isArray(job.activity) ? job.activity.slice(-MAX_ACTIVITY_ENTRIES) : []
    };
  }

  /**
   * Write the job file and its index entry. The job lock is held through the index
   * update (lock order: job, then index), so two saves of one job publish their index
   * entries in the same order as their files.
   */
  saveJob(job) {
    const trimmed = this._trimmed(job);
    withFileLock(this.jobLockPath(job.id), () => {
      atomicWriteJson(this.jobPath(job.id), trimmed);
      this._updateIndexWith(trimmed);
    });
    return trimmed;
  }

  /**
   * Conditional save for state computed before an await: under the job lock, `guard`
   * sees the current file (or null) and returns false to refuse the write, for example
   * because another process or a newer turn owns the job now. Returns the saved job, or
   * null when refused. A busy lock refuses too (`onBusy: "skip"`) unless `onBusy` is
   * "throw".
   */
  saveJobIf(job, guard, { onBusy = "skip" } = {}) {
    try {
      return withFileLock(
        this.jobLockPath(job.id),
        () => {
          if (guard(this.loadJob(job.id)) === false) return null;
          const trimmed = this._trimmed(job);
          atomicWriteJson(this.jobPath(job.id), trimmed);
          this._updateIndexWith(trimmed);
          return trimmed;
        },
        { onTimeout: "throw" }
      );
    } catch (err) {
      if (err instanceof LockBusyError && onBusy === "skip") return null;
      throw err;
    }
  }

  /**
   * Read-modify-write of one job against its current file, under the job's lock.
   * `mutate(job)` changes the fresh copy in place, or returns false to leave it alone.
   * Returns the saved job, the unchanged fresh job, or null when it does not exist.
   * Exclusive: when the lock stays busy it throws LockBusyError (`onBusy: "throw"`,
   * the default) or returns null without mutating (`onBusy: "skip"`).
   */
  updateJob(jobId, mutate, { onBusy = "throw" } = {}) {
    try {
      return withFileLock(
        this.jobLockPath(jobId),
        () => {
          const fresh = this.loadJob(jobId);
          if (!fresh) return null;
          if (mutate(fresh) === false) return fresh;
          return this.saveJob(fresh);
        },
        { onTimeout: "throw" }
      );
    } catch (err) {
      if (err instanceof LockBusyError && onBusy === "skip") return null;
      throw err;
    }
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

  /**
   * Mark a finished turn's report as delivered (or its ending as noticed). Only while
   * the job is still finished, the mark is unset and, when `turnCount` is given, the job
   * is still on that turn: a newer turn may have started since the caller read it.
   * Returns `{ marked, job }`: `marked` is true only when this call set the mark.
   */
  markDelivered(jobId, { turnCount = null, timestamp = new Date().toISOString() } = {}) {
    return this._markTurn(jobId, "reportDeliveredAt", turnCount, timestamp);
  }

  markEndingNoticed(jobId, { turnCount = null, timestamp = new Date().toISOString() } = {}) {
    return this._markTurn(jobId, "endingNoticedAt", turnCount, timestamp);
  }

  _markTurn(jobId, field, turnCount, timestamp) {
    let marked = false;
    const job = this.updateJob(
      jobId,
      fresh => {
        if (!TERMINAL_STATUSES.has(fresh.status) || fresh[field]) return false;
        if (turnCount !== null && (fresh.turnCount ?? 1) !== turnCount) return false;
        fresh[field] = timestamp;
        marked = true;
      },
      { onBusy: "skip" }
    );
    return { marked, job };
  }

  /**
   * Repair the index from the job files, which are authoritative: entries whose file
   * changed after a crash or an out-of-order write are rewritten, entries without a file
   * are dropped, and active job files missing from the index are added. Returns the number of
   * entries changed.
   */
  reconcileIndex() {
    let names = [];
    try {
      names = fs.readdirSync(this.jobsDir).filter(name => name.endsWith(".json"));
    } catch {
      return 0;
    }
    const files = new Map();
    for (const name of names) {
      const job = safeReadJson(path.join(this.jobsDir, name), null);
      if (job?.id && `${job.id}.json` === name) files.set(job.id, job);
    }
    const same = (entry, job) =>
      entry.status === job.status &&
      (entry.turnCount ?? 1) === (job.turnCount ?? 1) &&
      String(entry.updatedAt ?? "") === String(job.updatedAt ?? "") &&
      (entry.owner?.instanceId ?? null) === (job.owner?.instanceId ?? null);
    const stale = [];
    const indexed = new Set();
    for (const entry of this.listIndex()) {
      indexed.add(entry.id);
      const job = files.get(entry.id);
      if (!job || !same(entry, job)) stale.push(entry.id);
    }
    // Old finished jobs fall out of the capped index on purpose; only active ones return.
    for (const [id, job] of files) if (!indexed.has(id) && ACTIVE_STATUSES.has(job.status)) stale.push(id);
    if (stale.length === 0) return 0;
    let changed = 0;
    for (const id of stale) {
      // Under the job lock so a concurrent save cannot interleave with the repair.
      withFileLock(
        this.jobLockPath(id),
        () => {
          const job = this.loadJob(id);
          if (job) {
            this._updateIndexWith(this._trimmed(job));
          } else {
            withFileLock(this.indexLockPath, () => {
              const kept = this.listIndex().filter(entry => entry.id !== id);
              atomicWriteJson(this.indexPath, { version: 1, updatedAt: new Date().toISOString(), jobs: kept });
            });
          }
          changed += 1;
        },
        { onTimeout: "skip" }
      );
    }
    return changed;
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
      mode: entry.mode ?? null,
      criteria: entry.criteria ?? null,
      closed: entry.closed ?? null,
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
