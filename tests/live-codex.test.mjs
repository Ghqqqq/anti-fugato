import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CodexRuntime } from "../server/lib/codex-runtime.mjs";

test("Live E2E against local Codex CLI app-server: models, read-only task, and thread continue", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-live-data-"));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "af-live-work-"));
  fs.writeFileSync(path.join(workDir, "hello.txt"), "ANTI_FUGATO_LIVE_TOKEN_42\n", "utf8");

  const runtime = new CodexRuntime({ dataDir });
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  // 1. Live model catalog
  const catalog = await runtime.listModels();
  assert.ok(catalog.models.length > 0, "Expected at least one advertised Codex model");

  // 2. Read-only live task on fast low-effort model
  const started = await runtime.startTask({
    prompt: "Run `cat hello.txt` in this directory and reply with ONLY the exact token inside hello.txt.",
    cwd: workDir,
    role: "scan",
    sandbox: "read-only",
    name: "LiveProbe"
  });
  assert.ok(started.threadId);

  const report1 = await runtime.waitJob({ jobId: started.jobId, timeoutSec: 90, includeDetails: true });
  assert.equal(report1.status, "completed", `Expected completed, got ${report1.status}: ${report1.error}`);
  assert.match(report1.summary || "", /ANTI_FUGATO_LIVE_TOKEN_42/);
  assert.ok(report1.evidence.commandsRan.length >= 1, "Expected observed command execution evidence");

  // 3. Continue the exact same live thread
  const cont = await runtime.continueTask({
    jobId: started.jobId,
    prompt: "What number appeared at the end of that token? Reply with ONLY the digits."
  });
  assert.equal(cont.threadId, started.threadId);
  const report2 = await runtime.waitJob({ jobId: cont.jobId, timeoutSec: 90 });
  assert.equal(report2.status, "completed", `Expected completed, got ${report2.status}: ${report2.error}`);
  assert.match(report2.summary || "", /42/);
});
