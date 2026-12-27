import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createJsonLineReader } from "./app-server-client.mjs";
import { spawnOwned, stopOwnedProcessGroup } from "../fugato/process.mjs";
import { evaluateCommand } from "../fugato/acp-policy.mjs";
import { redactCommandCredentials, redactReportText } from "../fugato/worker-report.mjs";
import { truncateText } from "./report.mjs";

const user = (content, session_id, uuid = randomUUID()) =>
  ({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id, uuid });

export function claudeUsage(u) {
  if (!u || !Number.isSafeInteger(u.input_tokens) || !Number.isSafeInteger(u.output_tokens)) return null;
  const cachedInputTokens = u.cache_read_input_tokens ?? 0;
  const inputTokens = u.input_tokens + cachedInputTokens + (u.cache_creation_input_tokens ?? 0);
  return { inputTokens, cachedInputTokens, outputTokens: u.output_tokens, totalTokens: inputTokens + u.output_tokens,
    ...(u.output_tokens_details?.thinking_tokens != null ? { reasoningOutputTokens: u.output_tokens_details.thinking_tokens } : {}) };
}

// Permission requests and ordinary ask_parent calls use the same pinned question UI.
// No permanent permission update is ever sent to Claude.
async function permission(req, ctx) {
  const deny = message => ({ behavior: "deny", message });
  if (req?.subtype !== "can_use_tool") return deny("Unsupported control request.");
  if (ctx.allowed.has(req.tool_name)) return { behavior: "allow", updatedInput: req.input };
  if (ctx.job.sandbox !== "workspace-write" || req.tool_name !== "Bash" || req.input?.run_in_background)
    return deny("Outside the worker tool profile. Use the bound workspace tools.");
  const command = req.input.command;
  const policy = () => evaluateCommand(command, { executionCwd: ctx.job.cwd });
  const boundary = policy();
  if (!boundary.allowed) return deny(boundary.reason || "Outside workspace policy.");
  if (command.length > 12000 || redactCommandCredentials(command) !== command || /[\p{Cf}\x00-\x08\x0b-\x1f\x7f]/u.test(command))
    return deny("Cannot show this command safely. Use a smaller command without credentials.");
  const answer = await ctx.approve({ question: `Allow Claude to run in ${ctx.job.cwd}?\n${JSON.stringify(command)}`,
    options: ["Allow once", "Deny"], signal: ctx.signal });
  if (answer.decision !== "once" || !policy().allowed) return deny(answer.guidance || "Parent declined.");
  return { behavior: "allow", updatedInput: req.input };
}

function onToolResult(block, frame, ctx, calls) {
  const call = calls.get(block.tool_use_id);
  if (!call) return;
  calls.delete(call.id);
  const data = frame.tool_use_result;
  if (call.name !== "Bash") {
    ctx.item("completed", { type: "mcpToolCall", server: "claude", tool: call.name, id: call.id,
      status: block.is_error ? "failed" : "completed" });
    return;
  }
  const meta = frame.tool_result_meta?.find(m => m.id === call.id);
  const output = typeof block.content === "string" ? block.content : data?.stdout || data?.stderr || "";
  const denied = ["deny", "reject"].includes(meta?.permission_decision?.decision) ||
    /^(?:Permission to use|This command requires approval|The user doesn't want to proceed)/i.test(output);
  // The print stream often omits the exit code. A success flag is not a numeric exit.
  if (denied || ctx.denied.has(call.id) || (block.is_error && !data)) {
    ctx.activity("denied", "Command unconfirmed or denied", { itemId: call.id });
    return;
  }
  const code = data?.exitCode ?? data?.exit_code;
  ctx.item("completed", { type: "commandExecution", id: call.id, command: call.command,
    exitCode: Number.isInteger(code) ? code : null,
    status: data?.interrupted ? "interrupted" : block.is_error ? "failed" : "completed",
    aggregatedOutput: redactReportText(truncateText(output, 1200)), durationMs: Date.now() - call.at });
}

export async function runClaude(ctx) {
  const { job, bridge, signal, bin, prompt } = ctx;
  const id = job.threadId || randomUUID();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fugato-print-"));
  const config = path.join(dir, "bridge.json");
  const allowed = new Set(bridge.tools.map(name => `mcp__${bridge.name}__${name}`));
  const denied = new Set();
  const args = ["-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json",
    "--replay-user-messages", job.threadId ? "--resume" : "--session-id", id,
    "--model", job.model, "--effort", job.effort, "--restricted", "--strict-mcp-config",
    "--mcp-config", config, "--permission-mode", "manual", "--permission-prompt-tool", "stdio",
    "--disable-slash-commands", "--tools", job.sandbox === "read-only" ? "Read,Glob,Grep" : "Read,Glob,Grep,Bash",
    "--allowedTools", [...allowed].join(","), "--append-system-prompt", job.instructions +
      "\nUse workspace_git_read for git inspection. For permitted edits use workspace_edit or workspace_write. Never run background commands."];
  const env = { ...process.env, ENABLE_TOOL_SEARCH: "false" };
  delete env.CLAUDECODE;
  const calls = new Map(), pending = new Map();
  let child, failure, result, closing, stop, stderr = "", grace, finished, startup;
  const interrupt = () => {
    if (child && !stop) stop = stopOwnedProcessGroup(child, 300).catch(e => { failure ||= e; });
  };
  const fail = err => { failure ||= err; interrupt(); };
  try {
    fs.writeFileSync(config, JSON.stringify({ mcpServers: { [bridge.name]: bridge.server } }), { mode: 0o600 });
    signal.throwIfAborted();
    child = spawnOwned(bin, args, { cwd: job.cwd, env, detached: true, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    startup = setTimeout(() => fail(new Error("Claude did not initialize in 45 seconds. Check claude auth status.")), 45000);
    const exit = new Promise(resolve => {
      child.once("error", err => { failure = err; resolve(null); });
      child.once("close", resolve);
    });
    const send = msg => {
      if (closing || signal.aborted || !child.stdin.writable) throw new Error("Claude input is closed.");
      child.stdin.write(JSON.stringify(msg) + "\n");
    };
    child.stdin.on("error", err => { if (!closing && !signal.aborted) fail(err); });
    child.stderr.setEncoding("utf8").on("data", text => { stderr = (stderr + text).slice(-4096); });
    const closeInput = () => {
      if (closing) return;
      closing = true;
      child.stdin.end();
      finished = setTimeout(interrupt, 5000);
    };
    const handle = frame => {
      if (signal.aborted || failure) return;
      if (frame.session_id && frame.session_id !== id) throw new Error("Claude returned an unexpected session ID.");
      if (frame.type === "system" && frame.subtype === "init") {
        clearTimeout(startup);
        ctx.session({ threadId: id, turnId: job.turnId, actualModel: frame.model });
        const missing = frame.mcp_servers?.find(m => m.name === bridge.name && m.status === "failed");
        if (missing) throw new Error("Claude failed to connect to the Fugato bridge.");
      }
      if (frame.type === "control_request") {
        void permission(frame.request, { ...ctx, allowed }).catch(() => ({ behavior: "deny", message: "Approval unavailable" }))
          .then(response => {
            if (response.behavior === "deny") denied.add(frame.request?.tool_use_id);
            if (!closing && !signal.aborted) send({ type: "control_response", response: {
              subtype: "success", request_id: frame.request_id, response } });
          }).catch(fail);
      }
      if (frame.type === "assistant") {
        if (frame.error) throw new Error(frame.message?.content?.[0]?.text || frame.error);
        for (const block of frame.message?.content || []) {
          if (block.type === "text" && block.text) ctx.item("completed", { type: "agentMessage", text: redactReportText(block.text), id: frame.uuid });
          if (block.type !== "tool_use" || !block.id || calls.has(block.id)) continue;
          const command = redactCommandCredentials(block.input?.command || "");
          calls.set(block.id, { id: block.id, name: block.name, at: Date.now(), command });
          ctx.item("started", block.name === "Bash" ? { type: "commandExecution", command, id: block.id } :
            { type: "mcpToolCall", server: "claude", tool: block.name, id: block.id });
        }
      }
      if (frame.type === "user" && Array.isArray(frame.message?.content)) {
        for (const block of frame.message.content) if (block.type === "tool_result") onToolResult(block, frame, { ...ctx, denied }, calls);
      }
      if (frame.type === "user" || (frame.type === "command_lifecycle" && frame.state === "started")) {
        const key = frame.command_uuid || frame.uuid;
        if (pending.delete(key)) { clearTimeout(grace); ctx.delivered(key); }
      }
      if (frame.type === "result") {
        result = frame;
        if (frame.is_error || frame.subtype !== "success") {
          fail(new Error(frame.result || frame.errors?.join("\n") || `Claude ended with ${frame.subtype}.`));
        } else if (!pending.size) closeInput();
        else grace = setTimeout(closeInput, 2500);
      }
    };
    const reader = createJsonLineReader(line => {
      try { handle(JSON.parse(line)); } catch (e) { fail(e); }
    }, fail);
    child.stdout.setEncoding("utf8").on("data", reader);
    signal.addEventListener("abort", interrupt, { once: true });
    ctx.session({ threadId: id, turnId: randomUUID() });
    ctx.steer = (text, key) => {
      send(user(text, id, key));
      pending.set(key, text);
    };
    send(user(prompt, id, job.turnId));
    const code = await exit;
    signal.throwIfAborted();
    if (failure) throw failure;
    if (code !== 0 || !result) throw new Error(`Claude exited (${code}) without successful completion. ${stderr}`);
    if (result.stop_reason && ["max_tokens", "refusal"].includes(result.stop_reason))
      throw new Error(`Claude stopped early (${result.stop_reason}).`);
    return { text: result.result || job.summary, usage: claudeUsage(result.usage) };
  } finally {
    clearTimeout(startup);
    clearTimeout(grace);
    clearTimeout(finished);
    signal.removeEventListener("abort", interrupt);
    if (child && child.exitCode === null && child.signalCode === null) interrupt();
    await stop;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
