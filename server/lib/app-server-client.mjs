import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { VERSION } from "./version.mjs";

const MAX_INBOUND_FRAME_BYTES = 64 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;

function resolveCodexBinary(configured) {
  if (configured && configured !== "codex") return configured;
  // Check common user/Homebrew install locations if GUI host PATH is minimal
  const candidates = [
    path.join(os.homedir(), ".local", "bin", "codex"),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex"
  ];
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const p = path.join(dir, "codex");
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      // continue
    }
  }
  for (const p of candidates) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      // continue
    }
  }
  return configured || "codex";
}

export function createJsonLineReader(onLine, onError) {
  let fragments = [];
  let bytes = 0;
  let stopped = false;

  const fail = (message, code) => {
    if (stopped) return;
    stopped = true;
    fragments = [];
    const err = Object.assign(new Error(message), { code });
    onError?.(err);
  };

  const read = chunk => {
    const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    for (let start = 0; !stopped && start < str.length;) {
      const end = str.indexOf("\n", start);
      const part = str.slice(start, end < 0 ? str.length : end);
      bytes += Buffer.byteLength(part, "utf8");
      if (bytes > MAX_INBOUND_FRAME_BYTES) {
        fail("Codex JSONL frame exceeded inbound byte limit.", "CODEX_FRAME_TOO_LARGE");
        return;
      }
      if (end < 0) {
        fragments.push(part);
        return;
      }
      const line = fragments.length ? `${fragments.join("")}${part}` : part;
      fragments = [];
      bytes = 0;
      if (line.trim().length > 0) {
        onLine(line);
      }
      start = end + 1;
    }
  };

  read.stop = () => {
    stopped = true;
    fragments = [];
  };

  return read;
}

export class CodexAppServerClient {
  constructor(options = {}) {
    this.codexBin = resolveCodexBinary(options.codexBin || process.env.ANTI_FUGATO_CODEX_BIN || "codex");
    this.codexArgs = options.codexArgs || ["app-server"];
    this.codexHome = options.codexHome || process.env.ANTI_FUGATO_CODEX_HOME || null;
    this.cwd = options.cwd || process.cwd();
    this.clientInfo = options.clientInfo || {
      name: "anti-fugato",
      title: "Anti-Fugato (Antigravity Codex Plugin)",
      version: VERSION
    };
    this.onNotification = options.onNotification || null;
    this.onServerRequest = options.onServerRequest || null;
    this.onClose = options.onClose || null;

    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";
    this.closed = false;
    this.initialized = false;
    this.exitError = null;
  }

  async connect(timeoutMs = 30000) {
    if (this.initialized && !this.closed) return;

    const env = { ...process.env };
    if (this.codexHome) {
      env.CODEX_HOME = this.codexHome;
    }

    this.closed = false;
    this.exitError = null;

    const child = spawn(this.codexBin, this.codexArgs, {
      cwd: this.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.child = child;

    const reader = createJsonLineReader(
      line => this._handleLine(line),
      err => this._handleClose(err)
    );

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => reader(chunk));

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => {
      this.stderr = `${this.stderr}${chunk}`;
      if (this.stderr.length > MAX_STDERR_BYTES) {
        this.stderr = `[earlier stderr truncated]\n${this.stderr.slice(-MAX_STDERR_BYTES)}`;
      }
    });

    child.once("error", err => {
      this._handleClose(Object.assign(new Error(`Failed to start codex app-server (${this.codexBin}): ${err.message}`), {
        code: err.code || "CODEX_SPAWN_ERROR",
        cause: err
      }));
    });

    child.once("close", (code, signal) => {
      const detail = signal ? `signal ${signal}` : `code ${code}`;
      const tail = this.stderr.trim().split("\n").slice(-5).join(" | ");
      this._handleClose(Object.assign(
        new Error(`codex app-server exited (${detail})${tail ? `: ${tail}` : ""}`),
        { code: "CODEX_PROCESS_EXITED", exitCode: code, signal }
      ));
    });

    const initRes = await this.request(
      "initialize",
      {
        clientInfo: this.clientInfo,
        capabilities: {
          experimentalApi: true,
          optOutNotificationMethods: [
            "item/agentMessage/delta",
            "item/reasoning/summaryTextDelta",
            "item/reasoning/summaryPartAdded",
            "item/reasoning/textDelta"
          ]
        }
      },
      { timeoutMs }
    );

    this.notify("initialized", {});
    this.initialized = true;
    return initRes;
  }

  request(method, params = {}, { timeoutMs = 60000 } = {}) {
    if (this.closed || !this.child || !this.child.stdin.writable) {
      return Promise.reject(this.exitError || new Error("codex app-server client is not connected."));
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(Object.assign(new Error(`Codex RPC "${method}" timed out after ${timeoutMs}ms`), { code: "ETIMEDOUT" }));
          }, timeoutMs)
        : null;
      timer?.unref?.();

      const cleanup = fn => value => {
        if (timer) clearTimeout(timer);
        fn(value);
      };

      this.pending.set(id, { resolve: cleanup(resolve), reject: cleanup(reject), method });
      try {
        this._send({ id, method, params });
      } catch (err) {
        this.pending.delete(id);
        cleanup(reject)(err);
      }
    });
  }

  notify(method, params = {}) {
    if (this.closed || !this.child || !this.child.stdin.writable) return;
    this._send({ method, params });
  }

  _send(message) {
    if (!this.child?.stdin?.writable) {
      throw new Error("codex app-server stdin is not writable.");
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`, "utf8");
  }

  _handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }

    // Response to our outbound request
    if (message.id !== undefined && message.method === undefined) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) {
        const err = Object.assign(
          new Error(message.error.message || `Codex RPC error (${entry.method})`),
          { rpcCode: message.error.code, data: message.error.data }
        );
        entry.reject(err);
      } else {
        entry.resolve(message.result);
      }
      return;
    }

    // Server-initiated request (e.g., approval or elicitation)
    if (message.id !== undefined && typeof message.method === "string") {
      Promise.resolve()
        .then(() => this.onServerRequest?.(message))
        .then(result => {
          if (this.closed) return;
          if (result && typeof result === "object" && "error" in result) {
            this._send({ id: message.id, error: result.error });
          } else {
            this._send({ id: message.id, result: result ?? { decision: "decline" } });
          }
        })
        .catch(err => {
          if (this.closed) return;
          this._send({
            id: message.id,
            error: { code: -32603, message: err?.message || "Server request handler failed" }
          });
        });
      return;
    }

    // Server notification
    if (typeof message.method === "string") {
      try {
        this.onNotification?.(message);
      } catch {
        // Notification consumer errors must not crash transport
      }
    }
  }

  _handleClose(err) {
    if (this.closed) return;
    this.closed = true;
    this.initialized = false;
    this.exitError = err;
    for (const [, entry] of this.pending) {
      entry.reject(err);
    }
    this.pending.clear();
    try {
      this.onClose?.(err);
    } catch {
      // ignore
    }
  }

  async close() {
    if (this.closed) return;
    const child = this.child;
    this._handleClose(new Error("codex app-server client closed."));
    if (child && !child.killed) {
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      await new Promise(resolve => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolve();
        }, 1500);
        timer.unref?.();
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}
