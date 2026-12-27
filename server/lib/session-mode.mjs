import path from "node:path";
import { createHash } from "node:crypto";
import { atomicWriteJson, safeReadJson, withFileLock } from "./state-store.mjs";

export const MODES = ["pair", "duel", "ultra", "roundtable"];

export function sessionMode(dataDir, conversation, { action = "status", mode, depth, maxWorkers, rounds } = {}) {
  const id = conversation?.rootId;
  if (!id) {
    if (action === "status") return { mode: null, scoped: false };
    throw new Error("No confirmed parent session. Use a one-shot skill instead.");
  }
  const file = path.join(dataDir,"modes",createHash("sha256").update(id).digest("hex")+".json");
  if (action === "status") {
    const current = safeReadJson(file, {});
    return current.version === 1 && current.rootId === id && MODES.includes(current.mode)
      ? current : { mode: null, scoped: true };
  }
  if (action === "on" && !MODES.includes(mode)) throw new Error("Choose pair, duel, ultra or roundtable.");
  if ((maxWorkers || depth) && mode !== "ultra") throw new Error("depth and maxWorkers apply only to Ultra.");
  if (rounds && mode !== "duel") throw new Error("rounds applies only to Duel.");
  if (action === "off" && mode) throw new Error("Omit mode when turning the session preference off.");
  const record = { version: 1, rootId:id, mode: action === "off" ? null : mode, depth, maxWorkers, rounds };
  return withFileLock(file+".lock", () => { atomicWriteJson(file, record); return record; }, {onTimeout:"throw"});
}

export function modeReminder(dataDir, conversation) {
  const current = sessionMode(dataDir,conversation);
  if (!current.mode) return "";
  const { mode, depth, maxWorkers, rounds } = current;
  const options = [depth, maxWorkers && `max workers ${maxWorkers}`, rounds && `${rounds} rounds`].filter(Boolean);
  return `Fugato session mode: ${mode}${options.length ? " ("+options.join(", ")+")" : ""}. Apply its skill to substantive tasks. Keep the current host as chair.`;
}
