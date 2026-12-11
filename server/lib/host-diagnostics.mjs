// Records what the host actually sends (MCP client info, tool-call metadata, hook
// payload fields, MCP App host context) so features such as per-conversation scoping
// can be built on observed behaviour instead of guesses.
//
// Privacy: only keys, identifier-like strings (no spaces: ids, enum names, paths,
// versions) and numbers/booleans are kept. Any other text is reduced to its length,
// values under credential-like keys are redacted, and tool arguments, prompts and the
// hook's `lastUserInput` are never recorded.
import path from "node:path";

import { atomicWriteJson, safeReadJson, withFileLock } from "./state-store.mjs";

const MAX_ENTRIES = 40;
const MAX_DEPTH = 3;
const IDENTIFIER = /^[A-Za-z0-9._:/@+#=-]{1,160}$/;
const SENSITIVE_KEY = /token|secret|passw|cookie|auth|credential|api[-_]?key|private|signature/i;

export function diagnosticsPath(dataDir) {
  return path.join(path.resolve(dataDir), "diagnostics", "host-metadata.json");
}

/**
 * Shape-preserving summary: identifier-like strings and numbers verbatim, other text as
 * its length, credential-like keys redacted, nested keys to a small depth.
 */
export function describe(value, depth = 0, key = "") {
  if (value === null || value === undefined) return value ?? null;
  if (key && SENSITIVE_KEY.test(key) && typeof value !== "boolean") {
    return `<redacted ${typeof value === "string" ? `${value.length} chars` : typeof value}>`;
  }
  if (typeof value === "string") return IDENTIFIER.test(value) ? value : `<text ${value.length} chars>`;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return `<array ${value.length}>`;
    return value.slice(0, 5).map(v => describe(v, depth + 1, key));
  }
  if (typeof value === "object") {
    if (depth >= MAX_DEPTH) return `<object keys: ${Object.keys(value).slice(0, 20).join(", ")}>`;
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 40)) {
      if (typeof v === "function") continue;
      out[k] = describe(v, depth + 1, k);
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
    const has = data => Boolean(signature) && Array.isArray(data?.[section]) && data[section].some(e => e?.signature === signature);
    if (has(safeReadJson(file, null))) return; // common case: nothing new, no lock
    withFileLock(`${file}.lock`, () => {
      const data = safeReadJson(file, null) || { version: 1 };
      const list = Array.isArray(data[section]) ? data[section] : [];
      if (signature && list.some(e => e?.signature === signature)) return;
      list.unshift({ at: new Date().toISOString(), signature: signature || null, ...entry });
      data[section] = list.slice(0, MAX_ENTRIES);
      data.updatedAt = new Date().toISOString();
      atomicWriteJson(file, data);
    }, { waitMs: 100 });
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
    sessionId: describe(e.sessionId ?? null, 0, "sessionId"),
    // Header names only: an HTTP transport could carry credentials in the values.
    requestHeaderNames: e.requestInfo?.headers ? Object.keys(e.requestInfo.headers).sort() : null,
    hasAuthInfo: Boolean(e.authInfo)
  };
}
