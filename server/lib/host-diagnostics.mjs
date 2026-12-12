// Records what the host actually sends (MCP client info, tool-call metadata, hook
// payload fields, MCP App host context) so features such as per-conversation scoping
// can be built on observed behaviour instead of guesses.
//
// Privacy: keep strings only at known metadata paths. Other text is reduced to its
// length, credential-like keys are redacted and user-input subtrees are omitted.
import path from "node:path";

import { atomicWriteJson, safeReadJson, withFileLock } from "./state-store.mjs";

const MAX_ENTRIES = 40;
const MAX_DEPTH = 3;
const SENSITIVE_KEY = /token|secret|passw|cookie|auth|credential|api[-_]?key|private|signature/i;
const OMITTED_KEY = /(?:^|[./])(?:arguments|prompt|input|text|content|messages|last[_-]?user[_-]?input)$/i;
const VALID_HOOK_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SIGNATURE_FIELDS = ["hookEventName", "conversationId", "rootConversationId"];
const HOOK_IDS = new Set([...SIGNATURE_FIELDS, "parentConversationId"]);
const HOOK_FIELDS = new Set(["modelName", "cwd", "workspacePaths", "transcriptPath", "artifactDirectoryPath"]);
const HOST_FIELDS = new Set(["theme", "displayMode", "availableDisplayModes", "locale", "timeZone", "platform"]);
const HOST_VARIABLE_NAME = /^--[a-z0-9-]{1,64}$/;
const HOST_VARIABLE_VALUE = /^[a-zA-Z0-9\s#(),.%"'/+-]{1,200}$/;

export function diagnosticsPath(dataDir) {
  return path.join(path.resolve(dataDir), "diagnostics", "host-metadata.json");
}

function inHostVariables(source, keys) {
  return source === "hostContext" && keys[0] === "styles" && keys[1] === "variables";
}

function allowString(source, keys, value) {
  if (keys.length === 0) return source === "sessionId" || source === "toolName";
  if (keys.length === 1) {
    const [key] = keys;
    if (source === "hook") return HOOK_IDS.has(key) ? VALID_HOOK_ID.test(value) : HOOK_FIELDS.has(key);
    if (source === "_meta") return key.startsWith("antigravity.google/") || key.startsWith("com.google.antigravity/");
    if (source === "clientInfo") return key === "name" || key === "version";
    if (source === "hostContext") return HOST_FIELDS.has(key);
  }
  if (keys.length === 3 && inHostVariables(source, keys)) {
    return HOST_VARIABLE_NAME.test(keys[2]) && HOST_VARIABLE_VALUE.test(value) && !/url\s*\(/i.test(value);
  }
  return source === "hostContext" && keys.length === 3 && keys[0] === "toolInfo" && keys[1] === "tool" && keys[2] === "name";
}

/** Shape-preserving summary, scoped to the source and full path of each field. */
export function describe(value, source = "hook", keys = [], depth = 0) {
  const key = keys.at(-1) || "";
  if (OMITTED_KEY.test(key)) return "<omitted>";
  if (value === null || value === undefined) return value ?? null;
  if (key && SENSITIVE_KEY.test(key) && typeof value !== "boolean") {
    return `<redacted ${typeof value === "string" ? `${value.length} chars` : typeof value}>`;
  }
  if (typeof value === "string") return allowString(source, keys, value) ? value : `<text ${value.length} chars>`;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return `<array ${value.length}>`;
    return value.slice(0, 5).map(item => describe(item, source, keys, depth + 1));
  }
  if (typeof value === "object") {
    if (depth >= MAX_DEPTH) return `<object keys: ${Object.keys(value).slice(0, 20).join(", ")}>`;
    const limit = keys.length === 2 && inHostVariables(source, keys) ? 120 : 40;
    return Object.fromEntries(Object.entries(value).slice(0, limit)
      .filter(([, item]) => typeof item !== "function")
      .map(([field, item]) => [field, describe(item, source, [...keys, field], depth + 1)]));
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
    }, { waitMs: 100, onTimeout: "skip" });
  } catch {
    // diagnostics must never affect the tool call or hook
  }
}

export function hookDiagnosticSignature(payload) {
  const values = SIGNATURE_FIELDS.map(key => {
    const value = payload?.[key];
    return typeof value === "string" ? describe(value, "hook", [key]) : null;
  });
  return JSON.stringify([...values, Object.keys(payload || {}).sort()]);
}

/** Keep the host's key list and the input length, never the user input itself. */
export function describeHookPayload(payload) {
  const fields = payload && typeof payload === "object" ? payload : {};
  return {
    keys: Object.keys(fields).sort(),
    lastUserInputLength: typeof fields.lastUserInput === "string" ? fields.lastUserInput.length : null,
    fields: describe(fields)
  };
}

/** MCP request handler `extra`: metadata and ids only. */
export function describeToolExtra(extra) {
  const e = extra && typeof extra === "object" ? extra : {};
  return {
    extraKeys: Object.keys(e).sort(),
    meta: describe(e._meta ?? null, "_meta"),
    sessionId: describe(e.sessionId ?? null, "sessionId"),
    // Header names only: an HTTP transport could carry credentials in the values.
    requestHeaderNames: e.requestInfo?.headers ? Object.keys(e.requestInfo.headers).sort() : null,
    hasAuthInfo: Boolean(e.authInfo)
  };
}
