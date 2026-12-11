// Registry of live Anti-Fugato server processes sharing one data directory.
//
// Antigravity starts one MCP server per client (the app, an IDE window, the agy CLI),
// and they all share PLUGIN_DATA. Each job records the process that owns its Codex
// thread, so a process can tell "running elsewhere" apart from "orphaned by a crash".
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";

import { atomicWriteJson, ensureDir, safeReadJson } from "./state-store.mjs";

export const HEARTBEAT_MS = 20_000;
export const OWNER_STALE_MS = 90_000;
const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;
const VALID_ID = /^[a-f0-9]{8,32}$/;

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export class InstanceRegistry {
  constructor(
    dataDir,
    { heartbeatMs = HEARTBEAT_MS, staleMs = OWNER_STALE_MS, staleConfirmMs = 2 * HEARTBEAT_MS } = {}
  ) {
    this.dir = path.join(path.resolve(dataDir), "instances");
    this.heartbeatMs = heartbeatMs;
    this.staleMs = staleMs;
    this.staleConfirmMs = staleConfirmMs;
    /** instanceId -> monotonic time we first saw its heartbeat stale while its pid existed */
    this.staleSince = new Map();
    this.self = {
      instanceId: crypto.randomBytes(6).toString("hex"),
      pid: process.pid,
      startedAt: new Date().toISOString()
    };
    this.timer = null;
  }

  file(instanceId) {
    if (!VALID_ID.test(String(instanceId))) return null;
    return path.join(this.dir, `${instanceId}.json`);
  }

  start() {
    ensureDir(this.dir);
    this.beat();
    this.prune();
    this.timer = setInterval(() => this.beat(), this.heartbeatMs);
    this.timer.unref?.();
  }

  beat() {
    try {
      atomicWriteJson(this.file(this.self.instanceId), { ...this.self, heartbeatAt: new Date().toISOString() });
    } catch {
      // best effort: other processes wait out a stale heartbeat before acting on it
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      fs.rmSync(this.file(this.self.instanceId), { force: true });
    } catch {
      // ignore
    }
  }

  /**
   * True when `owner` names this process or another process that is still running.
   *
   * A dead pid means dead. A live pid with a fresh heartbeat means alive. A live pid
   * with a stale heartbeat is ambiguous: after the Mac sleeps, the wall clock jumps
   * while the owner's heartbeat timer (monotonic) has not fired yet; or the pid was
   * reused after a crash. So a stale heartbeat only counts once this process has seen
   * it stay stale for `staleConfirmMs` of monotonic time, longer than a heartbeat period.
   */
  isAlive(owner) {
    if (!owner?.instanceId) return false;
    const id = owner.instanceId;
    if (id === this.self.instanceId) return true;
    const file = this.file(id);
    if (!file) return false;
    const rec = safeReadJson(file, null);
    if (!rec || !pidAlive(rec.pid)) return false;
    const beatAt = Date.parse(rec.heartbeatAt || "");
    if (Number.isFinite(beatAt) && Date.now() - beatAt <= this.staleMs) {
      this.staleSince.delete(id);
      return true;
    }
    const now = performance.now();
    if (!this.staleSince.has(id)) this.staleSince.set(id, now);
    return now - this.staleSince.get(id) < this.staleConfirmMs;
  }

  /** Drop heartbeat files of processes that are long gone. */
  prune() {
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(this.dir, name);
      const rec = safeReadJson(file, null);
      const beatAt = Date.parse(rec?.heartbeatAt || "");
      const dead = !rec || !Number.isFinite(beatAt) || Date.now() - beatAt > PRUNE_AFTER_MS || !pidAlive(rec.pid);
      if (dead && rec?.instanceId !== this.self.instanceId) {
        try {
          fs.rmSync(file, { force: true });
        } catch {
          // ignore
        }
      }
    }
  }
}
