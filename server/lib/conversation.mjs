// Which Antigravity conversation a request, hook run, job, roundtable or journal entry
// belongs to.
//
// Antigravity puts the calling conversation in the `_meta` of every `tools/call`
// ("antigravity.google/conversation_id"; resource reads carry none). Calls the model
// makes from a subagent also carry `root_conversation_id` and `parent_conversation_id`.
// Calls from an MCP App pane carry only the conversation that owns the pane, and an
// empty id from the global (conversation-less) view, which therefore stays unscoped.
// Hook payloads carry `conversationId` and `rootConversationId`.
//
// Subagents (such as the codex-worker subagent that usually calls codex_start) run in
// their own conversation, so ownership is keyed by the ROOT conversation. When a request
// names only a subagent conversation, the PreInvocation hook's child -> root links (it
// runs before every model invocation, subagents included) fill in the root.
//
// Anything without a conversation (older records, hosts that send no metadata) is
// "unknown": it is never hidden from reminders and only appears under "All" in the pane.
import path from "node:path";

import { atomicWriteJson, safeReadJson, withFileLock } from "./state-store.mjs";

export const META_KEYS = Object.freeze({
  conversation: "antigravity.google/conversation_id",
  root: "antigravity.google/root_conversation_id",
  parent: "antigravity.google/parent_conversation_id",
  agentName: "antigravity.google/agent_name"
});

const VALID_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_LINKS = 500;
const MAX_ROOTS = 8;

function cleanId(value) {
  return typeof value === "string" && VALID_ID.test(value) ? value : null;
}

function cleanName(value) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : null;
}

export function linksPath(dataDir) {
  return path.join(path.resolve(dataDir), "conversations.json");
}

/** Root conversation recorded by the hook for a subagent conversation, or null. */
export function lookupRoot(dataDir, conversationId) {
  if (!dataDir || !cleanId(conversationId)) return null;
  const data = safeReadJson(linksPath(dataDir), null);
  const links = data?.links && typeof data.links === "object" ? data.links : {};
  return Object.prototype.hasOwnProperty.call(links, conversationId) ? cleanId(links[conversationId]?.rootId) : null;
}

/**
 * Conversation of an MCP request, from the handler's `extra._meta`.
 * Returns `{ id, rootId, parentId, agentName }`, or null when the host sent none.
 */
export function conversationFromMeta(meta, dataDir = null) {
  const m = meta && typeof meta === "object" ? meta : {};
  const turn = m["x-codex-turn-metadata"];
  const thread = cleanId(turn?.thread_id) || cleanId(m.threadId);
  if (thread && !m[META_KEYS.conversation]) return { id: thread, rootId: thread, parentId: null, agentName: null };
  const id = cleanId(m[META_KEYS.conversation]);
  if (!id) return null;
  const rootId = cleanId(m[META_KEYS.root]) || lookupRoot(dataDir, id) || id;
  return { id, rootId, parentId: cleanId(m[META_KEYS.parent]), agentName: cleanName(m[META_KEYS.agentName]) };
}

/** Conversation of a hook payload (`conversationId`, `rootConversationId`). */
export function conversationFromHook(payload, dataDir = null) {
  const p = payload && typeof payload === "object" ? payload : {};
  const id = cleanId(p.conversationId);
  if (!id) return null;
  const rootId = cleanId(p.rootConversationId) || lookupRoot(dataDir, id) || id;
  return { id, rootId, parentId: cleanId(p.parentConversationId), agentName: null };
}

/** The form stored on jobs, rooms and journal entries. */
export function storedConversation(conv) {
  return conv?.id && conv?.rootId ? { id: conv.id, rootId: conv.rootId } : null;
}

/** Put `rootId` first in a list of root conversations (deduplicated, at most 8). */
export function withRoot(roots, rootId) {
  const all = [cleanId(rootId), ...(Array.isArray(roots) ? roots : []).map(cleanId)].filter(Boolean);
  return [...new Set(all)].slice(0, MAX_ROOTS);
}

/**
 * Whether a hook running in conversation `current` should remind about a job last
 * driven from conversation `driver` (both `{ id, rootId }`).
 *
 * Unknown on either side keeps the old behaviour (remind). Otherwise only the exact
 * conversation that drove the job, or the top level of the same root conversation:
 * never a different root conversation and never a sibling subagent.
 */
export function remindsConversation(driver, current) {
  if (!driver?.id || !current?.id) return true;
  if (driver.id === current.id) return true;
  return Boolean(driver.rootId) && driver.rootId === current.rootId && current.id === current.rootId;
}

/**
 * Remember subagent conversation -> root conversation (written by the hook, read by the
 * server when a request carries only the subagent id). Never throws.
 */
export function recordConversationLink(dataDir, conv) {
  try {
    if (!dataDir || !conv?.id || !conv.rootId || conv.id === conv.rootId) return;
    const file = linksPath(dataDir);
    if (lookupRoot(dataDir, conv.id) === conv.rootId) return; // common case: known, no lock
    withFileLock(
      `${file}.lock`,
      () => {
        const data = safeReadJson(file, null);
        const links = data?.links && typeof data.links === "object" ? { ...data.links } : {};
        links[conv.id] = { rootId: conv.rootId, parentId: conv.parentId ?? null, at: new Date().toISOString() };
        const kept = Object.entries(links)
          .filter(([id, rec]) => cleanId(id) && cleanId(rec?.rootId))
          .sort((a, b) => String(b[1].at || "").localeCompare(String(a[1].at || "")))
          .slice(0, MAX_LINKS);
        atomicWriteJson(file, { version: 1, links: Object.fromEntries(kept) });
      },
      { waitMs: 200 }
    );
  } catch {
    // links only improve scoping; never affect the hook
  }
}
