// Adapted for the MCP runtime from Fugato 1.13.0 (d6ca855). See NOTICE.
import { redactActivity } from "./activity.mjs";
const URL_USERINFO = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s/?#'"`]+)@([^\s/?#'"`,;<>|&()@]+)/gi;
const PREFIXED_VALUE = /(?<![\w$<]|\$\{|process\.env\.)(?:npm_(?!config_|package_|lifecycle_|execpath\b|node_execpath\b)|gh[pousr]_|github_pat_|sk-|xox(?=[\w-]{2})|AKIA|eyJ)[\w+/=-]+(?:\.[\w+/=-]+)*/g;
const AUTH_CREDENTIAL = /\bauthorization(?:\\?["'])?\s*[:=]\s*|\b(?:bearer|basic)\s+/;
const SECRET_ASSIGNMENT = /(?<![a-z0-9])(?:token|(?:api|access)[-_]?key|(?:access|refresh)[-_]?token|password|passwd|(?:client[-_]?)?secret)(?:\\?["'])?\s*[:=]\s*/;
const NPM_CREDENTIAL = /(?<![a-z0-9])_(?:auth(?:token)?|password)(?:\\?["'])?(?:\s*[:=]\s*|\s+)/;
const SECRET_FLAG = /--(?:token|(?:access|refresh)[-_]?token|(?:api|access)[-_]?key|password|secret)(?:=|\s+)/;
const CREDENTIALS = new RegExp([AUTH_CREDENTIAL, SECRET_ASSIGNMENT, NPM_CREDENTIAL, SECRET_FLAG].map(re => re.source).join("|"), "gi");
const AUTH_SCHEME = /([a-z][a-z-]{1,31})[ \t]+/iy;
const PLACEHOLDER = /^(?:\[REDACTED\]|\$\w+|\$\{\w+\}|<[\w.-]+>|process\.env\.\w+)$/;
const BARE_VALUE = /(?:[^\s'"`\\,;|&()]|\\[^\r\n"'])+/y;

// Read once from the end of a matched key. Preserve both JSON delimiters
// and shell quotes, including JSON embedded in another string (\"...\").
function credentialValue(text, index, command) {
  const escaped = text[index] === "\\";
  const quote = text[index + Number(escaped)];
  if (quote === '"' || quote === "'") {
    const start = index + (escaped ? 2 : 1);
    let end = start;
    while (end < text.length && text[end] !== "\n") {
      if (escaped ? text[end] === "\\" && text[end + 1] === quote : text[end] === quote) {
        return { start, end, next: end + (escaped ? 2 : 1), quoted: true };
      }
      if (escaped && text.startsWith("\\\\\\", end)) end += 4; // Embedded escaped quote or backslash
      else end += text[end] === "\\" && end + 1 < text.length ? 2 : 1;
    }
    return { start, end, next: end, quoted: true };
  }
  BARE_VALUE.lastIndex = index;
  const next = BARE_VALUE.exec(text) ? BARE_VALUE.lastIndex : index;
  let end = next;
  if (!command) {
    const variable = text.slice(index, end).includes("${");
    while (end > index && /[.!?:}\]]/.test(text[end - 1])) {
      if (text.endsWith("[REDACTED]", end) || (variable && text[end - 1] === "}")) break;
      end--;
    }
  }
  return { start: index, end, next, quoted: false };
}

// -u belongs to curl only until the next unquoted shell separator. Scan
// forwards even when thousands of curl mentions have no user argument.
const CURL_TOKEN = /(?<![^\s/\\('"|;&`])curl(?:\.exe)?(?=\s)|(?<=\s)(?:-u[ \t]*|--user(?:=|[ \t]+))|\\.|["';|&\n]/g;
function redactCurlUsers(text, mode) {
  if (!text.includes("curl")) return text;
  let active = false, quote = "", from = 0, result = "";
  CURL_TOKEN.lastIndex = 0;
  for (let match; (match = CURL_TOKEN.exec(text));) {
    const token = match[0];
    if (token.startsWith("curl")) { active = true; quote = ""; continue; }
    if (!active) continue;
    if (token === '"' || token === "'") {
      if (!quote || quote === token) quote = quote ? "" : token;
    } else if (!quote && /[;|&\n]/.test(token)) active = false;
    else if (!quote && token.startsWith("-")) {
      if (mode === "target") return text.slice(0, CURL_TOKEN.lastIndex) + "[REDACTED]";
      let { start, end, next, quoted } = credentialValue(text, CURL_TOKEN.lastIndex, mode === "command");
      CURL_TOKEN.lastIndex = next;
      const colon = text.slice(start, next).indexOf(":");
      if (colon < 0) continue;
      start += colon + 1;
      // Both -u "user:pass word" and -u user:"pass word" are valid.
      if (!quoted && start === next) {
        ({ start, end, next } = credentialValue(text, next, mode === "command"));
        CURL_TOKEN.lastIndex = next;
      }
      if (start >= end || PLACEHOLDER.test(text.slice(start, end))) continue;
      result += text.slice(from, start) + "[REDACTED]";
      from = end;
    }
  }
  return result + text.slice(from);
}

function looksLikeCredential(value) {
  return value.length >= 12 && /[a-z]/i.test(value) && (/[0-9+/=]/.test(value)
    || (/^[a-z]+$/i.test(value) && /[a-z]/.test(value) && /[A-Z]/.test(value) && value.length % 4 === 0));
}

// Denial targets are short diagnostic excerpts. Elsewhere preserve the
// surrounding text. Explicit command arguments may contain short secrets,
// while prose frequently describes a flag or type without supplying a value.
function redactCredentials(value, mode) {
  const target = mode === "target";
  const text = redactCurlUsers(redactActivity(value).replace(URL_USERINFO, "$1[REDACTED]@$3"), mode);
  let result = "", from = 0;
  CREDENTIALS.lastIndex = 0;
  for (let match; (match = CREDENTIALS.exec(text));) {
    const header = /^authorization/i.test(match[0]);
    AUTH_SCHEME.lastIndex = CREDENTIALS.lastIndex;
    const scheme = header && !target && AUTH_SCHEME.exec(text);
    if (scheme && !looksLikeCredential(scheme[1])) CREDENTIALS.lastIndex = AUTH_SCHEME.lastIndex;
    if (!target && /\s$/.test(match[0]) && text.startsWith("--", CREDENTIALS.lastIndex)) continue;
    const { start, end, next, quoted } = credentialValue(text, CREDENTIALS.lastIndex, mode === "command");
    let first = start;
    AUTH_SCHEME.lastIndex = start;
    if (header && quoted && AUTH_SCHEME.exec(text)) first = AUTH_SCHEME.lastIndex;
    const token = text.slice(first, end);
    // A bare Basic scheme needs a token-like value to distinguish "basic checks".
    if (/^basic/i.test(match[0]) && !quoted && !/[0-9_+/=-]|[a-z][A-Z]|[A-Z][a-z]/.test(token)) continue;
    if (target) {
      result = text.slice(0, CREDENTIALS.lastIndex) + "[REDACTED]";
      from = text.length;
      break;
    }
    CREDENTIALS.lastIndex = next;
    if (!token || PLACEHOLDER.test(token) || (mode === "prose" && !quoted && !looksLikeCredential(token))) continue;
    result += text.slice(from, first) + "[REDACTED]";
    from = end;
  }
  return (result + text.slice(from)).replace(PREFIXED_VALUE, "[REDACTED]");
}

export const redactDenialCredentials = text => redactCredentials(text, "target");
export const redactReportText = text => redactCredentials(text, "prose");
export const redactCommandCredentials = text => redactCredentials(text, "command");
const reportFence = /^[ \t]*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*\r?$/gm;
export const WORKER_REPORT_STATUSES = ["completed", "needs_input", "blocked"];
const isReportObject = value => value && typeof value === "object" && !Array.isArray(value)
  && WORKER_REPORT_STATUSES.includes(value.status) && typeof value.summary === "string";
const stringList = (value, max) => Array.isArray(value) ? value.filter(v => typeof v === "string" && v.trim()).map(v => v.trim()).slice(0, max) : [];
const stringOrNull = value => typeof value === "string" && value.trim() ? value.trim() : null;
// The worker-report schema (schemas/worker-report.schema.json) makes the final
// message a JSON object. A trailing ```json block is accepted too, so a turn
// that ran without the schema (interrupted, resumed elsewhere) still parses.
// Returns null when the text is not a report; callers then fall back to the
// heuristics above.
export function parseStructuredReport(rawOutput) {
  const text = String(rawOutput ?? "").trim();
  if (!text) return null;
  let value;
  try { value = JSON.parse(text); }
  catch {
    const last = [...text.matchAll(reportFence)].at(-1);
    if (!last || last.index + last[0].length !== text.length) return null;
    try { value = JSON.parse(last[1]); } catch { return null; }
  }
  if (!isReportObject(value)) return null;
  const verification = stringList(value.verification, Infinity);
  const keyFindings = stringList(value.key_findings, Infinity);
  const assumptions = stringList(value.assumptions, Infinity);
  return {
    status: value.status,
    summary: value.summary.trim(),
    keyFindings: keyFindings.slice(0, 500),
    ...(keyFindings.length > 500 ? { keyFindingsOmitted: keyFindings.length - 500 } : {}),
    assumptions: assumptions.slice(0, 500),
    ...(assumptions.length > 500 ? { assumptionsOmitted: assumptions.length - 500 } : {}),
    verification: verification.slice(0, 500),
    ...(verification.length > 500 ? { verificationOmitted: verification.length - 500 } : {}),
    // Persist every declared blocker; only display projections are budgeted.
    blockers: (Array.isArray(value.blockers) ? value.blockers : []).filter(b => b && typeof b === "object" && typeof b.code === "string" && b.code.trim())
      .map(b => ({ code: b.code.trim().slice(0, 64), message: stringOrNull(b.message), app: stringOrNull(b.app), tabId: stringOrNull(b.tab_id ?? b.tabId), sessionId: stringOrNull(b.session_id ?? b.sessionId) })),
    question: stringOrNull(value.question)
  };
}
