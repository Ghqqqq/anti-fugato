import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { BUILTIN_ROLES, resolveDispatchProfile } from "./roles.mjs";
import { ANTIGRAVITY_DEFAULT_MODEL, ANTIGRAVITY_DEFAULT_EFFORT, listAntigravityModels } from "../fugato/antigravity.mjs";

export const BACKENDS = ["codex", "claude", "antigravity"];
export const providerName = backend => ({ claude: "Claude", antigravity: "Gemini", codex: "Codex" })[backend] || "Codex";
const efforts = ["low", "medium", "high", "xhigh", "max"];
export function executable(backend, override) {
  const name = backend === "claude" ? "claude" : "agy";
  const configured = override || process.env[`FUGATO_${backend.toUpperCase()}_BIN`] ||
    process.env[`ANTI_FUGATO_${backend.toUpperCase()}_BIN`];
  if (configured && path.isAbsolute(configured)) return configured;
  const dirs = [...(process.env.PATH || "").split(path.delimiter), path.join(os.homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  for (const dir of dirs.filter(path.isAbsolute)) {
    const bin = path.join(dir, configured || name);
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      if (fs.statSync(bin).isFile()) return bin;
    } catch {}
  }
  throw new Error(`Cannot find ${configured || name}. Install ${name} or set FUGATO_${backend.toUpperCase()}_BIN to an absolute executable path.`);
}

export function profileFor({ backend, model, effort, role, sandbox }) {
  if (!BACKENDS.includes(backend)) throw new Error(`Unknown backend: ${backend}`);
  for (const value of [model, effort]) {
    if (value != null && !/^[a-zA-Z0-9][a-zA-Z0-9_.:@/+[\]-]{0,199}$/.test(value)) throw new Error("Invalid model or effort.");
  }
  const base = resolveDispatchProfile({ role, model, effort, sandbox });
  if (backend === "codex") {
    if (/^(?:gemini-|claude-|opus$|sonnet$|haiku$)/i.test(model || "")) throw new Error("Choose the matching backend for this model.");
    return { ...base, backend };
  }
  if (backend === "antigravity") {
    if (sandbox !== "danger-full-access") throw new Error("Gemini ACP cannot enforce a Codex sandbox. Only use it with explicit sandbox: danger-full-access. Native approval rules still apply.");
    if (model && !model.startsWith("gemini-")) throw new Error("Antigravity requires a Gemini model.");
    return { ...base, backend, model: model || ANTIGRAVITY_DEFAULT_MODEL, effort: effort || ANTIGRAVITY_DEFAULT_EFFORT,
      modelDefault: !model, effortDefault: !effort };
  }
  if (sandbox === "danger-full-access") throw new Error("Claude supports read-only or workspace-write tool profiles. Permission bypass is disabled.");
  const selected = model || process.env.FUGATO_CLAUDE_MODEL || (["architect","debug","judge","verify","high-stakes"].includes(role) ? "opus" : "sonnet");
  const level = effort || process.env.FUGATO_CLAUDE_EFFORT || BUILTIN_ROLES[role]?.effort || "high";
  if (!efforts.includes(level)) throw new Error(`Invalid Claude effort. Choose ${efforts.join(", ")}.`);
  if (/^(?:gpt-|gemini-|-)/i.test(selected)) throw new Error("Choose a Claude model or alias.");
  return { ...base, backend, model: selected, effort: level };
}

export async function externalModels(backend, bin, cwd = process.cwd()) {
  const roles = Object.values(BUILTIN_ROLES).map(role => {
    const profile = profileFor({ backend, role: role.id, sandbox: backend === "antigravity" ? "danger-full-access" : undefined });
    return { ...role, model: profile.model, effort: profile.effort, defaultSandbox: profile.sandbox };
  });
  if (backend === "claude") {
    const { stdout } = await promisify(execFile)(bin, ["--version"], { timeout: 10000, maxBuffer: 16384 });
    const aliases = [...new Set(["sonnet", "opus", "haiku", process.env.FUGATO_CLAUDE_MODEL].filter(Boolean))];
    return { backend, cli: stdout.trim(), source: "CLI aliases. Availability and effort support depend on the account and selected model.",
      models: aliases.map(id => ({ id, displayName: id, efforts: [], isDefault: id === profileFor({backend}).model })), roles };
  }
  const { data } = await listAntigravityModels(cwd, { executable: bin });
  return { backend, roles, models: data.map(m => ({ id: m.id, displayName: m.displayName, isDefault: m.isDefault,
    efforts: m.supportedReasoningEfforts.map(e => e.reasoningEffort) })) };
}
