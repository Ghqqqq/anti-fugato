// Records what the host actually sends (MCP client info, tool-call metadata, hook
// payload fields, MCP App host context) so features such as per-conversation scoping
// can be built on observed behaviour instead of guesses.
//
// Privacy: only keys, identifiers and short scalar values are kept. Tool arguments,
// prompts and the hook's `lastUserInput` are never recorded.
import path from "node:path";

import { atomicWriteJson, safeReadJson, withFileLock } from "./state-store.mjs";

const MAX_ENTRIES = 40;
const MAX_STRING = 200;
const MAX_DEPTH = 3;

export function diagnosticsPath(dataDir) {
  return path.join(path.resolve(dataDir), "diagnostics", "host-metadata.json");
}

/** Shape-preserving summary: short scalars verbatim, long strings as lengths, nested keys to a small depth. */
export function describe(value, depth = 0) {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") return value.length <= MAX_STRING ? value : `<string ${value.length} chars>`;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return `<array ${value.length}>`;
    return value.slice(0, 5).map(v => describe(v, depth + 1));
  }
  if (typeof value === "object") {
    if (depth >= MAX_DEPTH) return `<object keys: ${Object.keys(value).slice(0, 20).join(", ")}>`;
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 40)) {
      if (typeof v === "function") continue;
      out[k] = describe(v, depth + 1);
    }
    return out;
  }
  return `<${typeof value}>`;
}

/**
 * Append `entry` to `section` unless an entry with the same `signature` is already
 * among the most recent ones. Never throws.
 */
export function recordHostDiagnostic(dataDir, section, signature, entry) {
  try {
    const file = diagnosticsPath(dataDir);
    withFileLock(`${file}.lock`, () => {
      const data = safeReadJson(file, null) || { version: 1 };
      const list = Array.isArray(data[section]) ? data[section] : [];
      if (signature && list.some(e => e?.signature === signature)) return;
      list.unshift({ at: new Date().toISOString(), signature: signature || null, ...entry });
      data[section] = list.slice(0, MAX_ENTRIES);
      data.updatedAt = new Date().toISOString();
      atomicWriteJson(file, data);
    });
  } catch {
    // diagnostics must never affect the tool call or hook
  }
}

/** Hook payloads: everything except the user's text, which is reduced to its length. */
export function describeHookPayload(payload) {
  const { lastUserInput, ...rest } = payload && typeof payload === "object" ? payload : {};
  return {
    keys: Object.keys(payload || {}).sort(),
    lastUserInputLength: typeof lastUserInput === "string" ? lastUserInput.length : null,
    fields: describe(rest)
  };
}

/** MCP request handler `extra`: metadata and ids only. */
export function describeToolExtra(extra) {
  const e = extra && typeof extra === "object" ? extra : {};
  return {
    extraKeys: Object.keys(e).sort(),
    meta: describe(e._meta ?? null),
    sessionId: e.sessionId ?? null,
    // Header names only: an HTTP transport could carry credentials in the values.
    requestHeaderNames: e.requestInfo?.headers ? Object.keys(e.requestInfo.headers).sort() : null,
    hasAuthInfo: Boolean(e.authInfo)
  };
}
