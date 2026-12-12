import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { runPreInvocationHook } from "../hooks/pre-invocation.mjs";
import { createAntiFugatoServer } from "../server/index.mjs";
import {
  describe, describeToolExtra, diagnosticsPath, hookDiagnosticSignature, recordHostDiagnostic
} from "../server/lib/host-diagnostics.mjs";
import { InstanceRegistry } from "../server/lib/instances.mjs";
import { atomicWriteJson, LockBusyError, withFileLock } from "../server/lib/state-store.mjs";

const DEAD_PID = 2 ** 22 + 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function tempDir(context) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-state-safety-"));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function oldFile(file, content, ageMs) {
  fs.writeFileSync(file, content);
  const past = new Date(Date.now() - ageMs);
  fs.utimesSync(file, past, past);
}

function monotonicClock(context) {
  const clock = { now: 0 };
  context.mock.method(performance, "now", () => clock.now);
  context.mock.method(Math, "random", () => 0.25);
  context.mock.method(Atomics, "wait", (_cell, _index, _expected, delay) => {
    assert.ok(delay > 0 && delay <= 25);
    clock.now += delay;
    return "timed-out";
  });
  return clock;
}

for (const thirdContender of [false, true]) {
  test(`racing reapers preserve the ${thirdContender ? "third contender's" : "replacement"} lock`, context => {
    const dir = tempDir(context);
    const lock = path.join(dir, "job.lock");
    const replacement = path.join(dir, "replacement");
    fs.writeFileSync(lock, `${DEAD_PID}\n`);
    fs.writeFileSync(replacement, `${process.pid}\n`);
    const rename = fs.renameSync;
    let expectedInode;
    context.mock.method(fs, "renameSync", (from, to) => {
      if (from !== lock) return rename(from, to);
      rename(replacement, lock);
      expectedInode = fs.statSync(lock).ino;
      rename(lock, to);
      if (thirdContender) {
        fs.writeFileSync(lock, `${process.pid}\n`);
        expectedInode = fs.statSync(lock).ino;
      }
    });
    assert.throws(() => withFileLock(lock, assert.fail, { waitMs: 40, onTimeout: "throw" }), LockBusyError);
    assert.equal(fs.statSync(lock).ino, expectedInode);
    assert.deepEqual(fs.readdirSync(dir), ["job.lock"]);
  });
}

for (const holder of ["live", "unknown"]) {
  test(`${holder} holders need wall-clock age and continuous monotonic confirmation`, context => {
    const dir = tempDir(context);
    const lock = path.join(dir, "job.lock");
    const clock = monotonicClock(context);
    const content = holder === "live" ? `${process.pid}\n` : "";
    const waitMs = holder === "live" ? 3000 : 1500;
    const confirmMs = Math.max(1000, waitMs / 2);
    oldFile(lock, content, holder === "live" ? 61_000 : 11_000);
    const rename = fs.renameSync;
    const reapedAt = [];
    context.mock.method(fs, "renameSync", (from, to) => {
      if (from === lock) reapedAt.push(clock.now);
      return rename(from, to);
    });
    withFileLock(lock, assert.fail, { waitMs: 100, onTimeout: "skip" });
    assert.deepEqual(reapedAt, []);
    const start = clock.now;
    assert.equal(withFileLock(lock, () => "held", { waitMs, onTimeout: "throw" }), "held");
    assert.deepEqual(reapedAt, [start + confirmMs]);
    assert.deepEqual(fs.readdirSync(dir), []);

    oldFile(lock, content, holder === "live" ? 30_000 : 1000);
    withFileLock(lock, assert.fail, { waitMs, onTimeout: "skip" });
    assert.equal(reapedAt.length, 1);
    assert.equal(fs.readFileSync(lock, "utf8"), content);
  });
}

test("replacing a stale live lock restarts confirmation for the new inode", context => {
  const dir = tempDir(context);
  const lock = path.join(dir, "job.lock");
  const replacement = path.join(dir, "replacement");
  const clock = monotonicClock(context);
  for (const file of [lock, replacement]) oldFile(file, `${process.pid}\n`, DAY_MS);
  const stat = fs.statSync;
  context.mock.method(fs, "statSync", file => {
    if (file === lock && clock.now === 900) fs.renameSync(replacement, lock);
    return stat(file);
  });
  withFileLock(lock, assert.fail, { waitMs: 1600, onTimeout: "skip" });
  assert.ok(fs.existsSync(lock));
  assert.ok(!fs.existsSync(replacement));
});

for (const operation of ["statSync", "renameSync"]) {
  test(`persistent ${operation} failures back off and respect the lock deadline`, context => {
    const lock = path.join(tempDir(context), "job.lock");
    fs.writeFileSync(lock, `${DEAD_PID}\n`);
    const original = fs[operation];
    let attempts = 0;
    context.mock.method(fs, operation, (file, ...args) => {
      if (file !== lock) return original(file, ...args);
      if (++attempts > 100) fs.unlinkSync(lock);
      throw Object.assign(new Error("I/O error"), { code: "EIO" });
    });
    const start = performance.now();
    assert.throws(() => withFileLock(lock, assert.fail, { waitMs: 80, onTimeout: "throw" }), LockBusyError);
    const elapsed = performance.now() - start;
    assert.ok(elapsed >= 75 && elapsed < 500, `elapsed: ${elapsed} ms`);
    assert.ok(attempts >= 2 && attempts <= 18, `attempts: ${attempts}`);
  });
}

test("a lock released between exclusive open and stat is retried", context => {
  const lock = path.join(tempDir(context), "job.lock");
  fs.writeFileSync(lock, `${process.pid}\n`);
  const stat = fs.statSync;
  context.mock.method(fs, "statSync", file => {
    fs.unlinkSync(file);
    return stat(file);
  }, { times: 1 });
  assert.equal(withFileLock(lock, () => "held", { waitMs: 200, onTimeout: "throw" }), "held");
  assert.ok(!fs.existsSync(lock));
});

for (const operation of ["writeFileSync", "renameSync"]) {
  test(`atomic JSON cleans up after ${operation} fails and preserves the original error`, context => {
    const dir = tempDir(context);
    const file = path.join(dir, "job.json");
    fs.writeFileSync(file, "original");
    const failure = new Error("disk full");
    const write = fs.writeFileSync;
    context.mock.method(fs, operation, temp => {
      if (operation === "writeFileSync") write(temp, "partial");
      throw failure;
    });
    assert.throws(() => atomicWriteJson(file, { status: "updated" }), err => err === failure);
    assert.equal(fs.readFileSync(file, "utf8"), "original");
    assert.deepEqual(fs.readdirSync(dir), ["job.json"]);
  });
}

test("busy diagnostics are skipped rather than written unlocked", context => {
  const dir = tempDir(context);
  const file = diagnosticsPath(dir);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(`${file}.lock`, `${process.pid}\n`);
  recordHostDiagnostic(dir, "hooks", "first", {});
  assert.ok(!fs.existsSync(file));
  fs.unlinkSync(`${file}.lock`);
  recordHostDiagnostic(dir, "hooks", "second", {});
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).hooks.map(entry => entry.signature), ["second"]);
});

test("prune keeps sleeping live owners and only ages out unreadable records", context => {
  const registry = new InstanceRegistry(tempDir(context));
  fs.mkdirSync(registry.dir);
  const age = DAY_MS + 3600_000;
  const heartbeatAt = new Date(Date.now() - age).toISOString();
  oldFile(registry.file("aaaaaaaa"), JSON.stringify({ pid: process.pid, heartbeatAt }), age);
  oldFile(registry.file("bbbbbbbb"), JSON.stringify({ pid: DEAD_PID }), 1000);
  oldFile(registry.file("cccccccc"), "{", age);
  oldFile(registry.file("dddddddd"), "{", 1000);
  registry.prune();
  assert.deepEqual(fs.readdirSync(registry.dir).sort(), ["aaaaaaaa.json", "dddddddd.json"]);
  assert.ok(registry.isAlive({ instanceId: "aaaaaaaa" }));
});

test("missing heartbeats are dead; parse and read errors get a confirmation interval", context => {
  const registry = new InstanceRegistry(tempDir(context), { staleConfirmMs: 100 });
  const clock = monotonicClock(context);
  const owner = { instanceId: "aaaaaaaa" };
  const file = registry.file(owner.instanceId);
  assert.equal(registry.isAlive(owner), false);
  fs.mkdirSync(registry.dir);
  fs.writeFileSync(file, "{");
  assert.equal(registry.isAlive(owner), true);
  clock.now = 100;
  assert.equal(registry.isAlive(owner), false);
  atomicWriteJson(file, { pid: process.pid, heartbeatAt: new Date().toISOString() });
  assert.equal(registry.isAlive(owner), true);
  const read = fs.readFileSync;
  context.mock.method(fs, "readFileSync", (name, ...args) => {
    if (name !== file) return read(name, ...args);
    throw Object.assign(new Error("transient error"), { code: "EIO" });
  });
  assert.equal(registry.isAlive(owner), true);
  clock.now += 100;
  assert.equal(registry.isAlive(owner), false);
});

test("a changed heartbeat restarts confirmation even if it is still stale", context => {
  const registry = new InstanceRegistry(tempDir(context), { staleConfirmMs: 100 });
  const clock = monotonicClock(context);
  const owner = { instanceId: "aaaaaaaa", pid: process.pid };
  const beat = age => atomicWriteJson(registry.file(owner.instanceId), {
    ...owner, heartbeatAt: new Date(Date.now() - age).toISOString()
  });
  beat(DAY_MS);
  assert.equal(registry.isAlive(owner), true);
  clock.now = 90;
  beat(DAY_MS / 2);
  assert.equal(registry.isAlive(owner), true);
  clock.now = 100;
  assert.equal(registry.isAlive(owner), true);
  clock.now = 190;
  assert.equal(registry.isAlive(owner), false);
});

test("hook diagnostics omit user subtrees and retain only known metadata strings", async context => {
  const dir = tempDir(context);
  const payload = {
    conversationId: "conv-42", rootConversationId: "conv-42", parentConversationId: "conv-41",
    hookEventName: "PreInvocation", workspacePaths: ["/some work"], modelName: "auto",
    lastUserInput: "TopSecretWord", prompt: "PromptWord", note: "SingleWord", accessToken: "TokenWord",
    nested: { lastUserInput: "NestedWord", arguments: { text: "ArgumentWord", conversationId: "DecoyId" }, name: "Alias" }
  };
  await runPreInvocationHook(JSON.stringify(payload), { PLUGIN_DATA: dir });
  const raw = fs.readFileSync(diagnosticsPath(dir), "utf8");
  assert.doesNotMatch(raw, /TopSecretWord|PromptWord|SingleWord|TokenWord|NestedWord|ArgumentWord|DecoyId|Alias/);
  const { fields } = JSON.parse(raw).hooks[0];
  for (const key of ["conversationId", "rootConversationId", "parentConversationId", "hookEventName", "workspacePaths", "modelName"]) {
    assert.deepEqual(fields[key], payload[key]);
  }
  assert.equal(fields.prompt, "<omitted>");
  assert.equal(fields.lastUserInput, "<omitted>");
  assert.equal(fields.note, "<text 10 chars>");
  assert.match(fields.accessToken, /^<redacted/);
  assert.deepEqual(fields.nested, { lastUserInput: "<omitted>", arguments: "<omitted>", name: "<text 5 chars>" });
  for (const key of ["input", "text", "content", "messages"]) {
    assert.equal(describe({ [key]: [{ conversationId: "DecoyId" }] })[key], "<omitted>");
  }
  assert.equal(describe("SingleWord"), "<text 10 chars>");
});

test("hook signatures distinguish same-length ids and summarize malformed ids without payload text", () => {
  const payload = { rootConversationId: "root-A", prompt: "PrivateWord", conversationId: "conv-A", hookEventName: "PreInvocation" };
  const signature = hookDiagnosticSignature(payload);
  assert.deepEqual(JSON.parse(signature), ["PreInvocation", "conv-A", "root-A", Object.keys(payload).sort()]);
  assert.equal(hookDiagnosticSignature({ ...payload, prompt: "OtherWord" }), signature);
  assert.notEqual(hookDiagnosticSignature({ ...payload, conversationId: "conv-B" }), signature);
  assert.notEqual(hookDiagnosticSignature({ ...payload, rootConversationId: "root-B" }), signature);
  assert.doesNotMatch(hookDiagnosticSignature({ ...payload, conversationId: "not an id", hookEventName: ["PrivateWord"] }),
    /not an id|PrivateWord/);
});

test("MCP diagnostics and signatures keep vendor ids and scoped names, not arbitrary strings", async context => {
  const dataDir = tempDir(context);
  const { server, runtime } = createAntiFugatoServer({ dataDir });
  const client = new Client({ name: "metadata-test", version: "1.2.3" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({
      name: "app_report_host_context",
      _meta: {
        "antigravity.google/conversation_id": "conv-7", "com.google.antigravity/root": "root-8",
        "antigravity.google/access_token": "SecretWord", label: "PrivateWord", name: "OtherName"
      },
      arguments: { context: {
        theme: "dark", availableDisplayModes: ["inline"], platform: "desktop", name: "HostName",
        toolInfo: { tool: { name: "codex_start", arguments: { text: "PromptWord" } }, id: 3 },
        nested: { name: "AnotherName", theme: "OtherTheme", enabled: false }
      } }
    });
    assert.ok(!result.isError);
    const raw = fs.readFileSync(diagnosticsPath(dataDir), "utf8");
    assert.doesNotMatch(raw, /SecretWord|PrivateWord|OtherName|HostName|PromptWord|AnotherName|OtherTheme/);
    const diagnostics = JSON.parse(raw);
    assert.equal(diagnostics.clients[0].clientInfo.name, "metadata-test");
    assert.equal(diagnostics.clients[0].clientInfo.version, "1.2.3");
    const { meta, signature } = diagnostics.toolCalls[0];
    assert.equal(meta["antigravity.google/conversation_id"], "conv-7");
    assert.equal(meta["com.google.antigravity/root"], "root-8");
    assert.match(meta["antigravity.google/access_token"], /^<redacted/);
    assert.match(signature, /conv-7/);
    const host = diagnostics.hostContexts[0].context;
    assert.equal(host.theme, "dark");
    assert.deepEqual(host.availableDisplayModes, ["inline"]);
    assert.equal(host.platform, "desktop");
    assert.deepEqual(host.toolInfo, { tool: { name: "codex_start", arguments: "<omitted>" }, id: 3 });
    assert.deepEqual(host.nested, { name: "<text 11 chars>", theme: "<text 10 chars>", enabled: false });
    assert.equal(describeToolExtra({ sessionId: "session-9" }).sessionId, "session-9");
  } finally {
    await client.close();
    await runtime.shutdown();
  }
});
