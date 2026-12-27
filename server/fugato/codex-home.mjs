// Adapted for the MCP runtime from Fugato 1.13.0 (d6ca855). See NOTICE.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Resolve existing ancestors too, so a not-yet-created child of a symlink is checked.
function canonicalPath(value) {
  const absolute = path.resolve(value);
  try { return fs.realpathSync.native(absolute); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    const parent = path.dirname(absolute);
    if (parent === absolute) throw error;
    return path.join(canonicalPath(parent), path.basename(absolute));
  }
}
function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

// realpath may retain a volume's preferred spelling, and cannot resolve
// missing suffixes. Compare existing ancestors by identity. For missing
// components, reject ambiguous case and Unicode-normalization aliases.
function mayContain(parent, child) {
  if (contains(parent, child)) return true;
  const fold = part => part.normalize("NFD").toUpperCase().toLowerCase().normalize("NFD");
  const a = parent.split(path.sep), b = child.split(path.sep);
  if (a.length > b.length || !a.every((part, i) => fold(part) === fold(b[i]))) return false;
  let left = parent, right = b.slice(0, a.length).join(path.sep) || path.sep;
  while (left !== right) {
    const l = fs.statSync(left, { throwIfNoEntry: false }), r = fs.statSync(right, { throwIfNoEntry: false });
    if (l || r) return Boolean(l && r && l.dev === r.dev && l.ino === r.ino);
    left = path.dirname(left);
    right = path.dirname(right);
    if (left === path.dirname(left) && right === path.dirname(right)) break;
  }
  return true;
}

export function resolveIsolatedCodexHome(env = process.env) {
  const userHome = env.HOME || env.USERPROFILE || os.homedir();
  const requested = env.CODEX_COMPANION_HOME || path.join(userHome, ".claude", "codex-isolated");
  if (!path.isAbsolute(requested)) throw new Error("CODEX_COMPANION_HOME must be an absolute isolated directory.");
  const isolated = canonicalPath(requested);
  if (env.CODEX_COMPANION_TEST_MODE === "1") {
    const root = env.CODEX_COMPANION_TEST_ROOT;
    if (!root || !contains(canonicalPath(root), isolated)) throw new Error("Test-home guard: isolated home must stay inside this test's temporary root; real Codex homes are forbidden.");
    for (const value of [env.CODEX_HOME, env.CODEX_SQLITE_HOME, env.CLAUDE_PLUGIN_DATA]) {
      if (value && !contains(canonicalPath(root), canonicalPath(value))) throw new Error("Test-home guard: Codex homes and plugin data must be temporary.");
    }
  }
  const normalHomes = [
    path.join(userHome, ".codex"),
    env.CODEX_COMPANION_NORMAL_HOME || env.CODEX_HOME,
    env.CODEX_COMPANION_NORMAL_SQLITE_HOME || env.CODEX_SQLITE_HOME
  ].filter(Boolean);
  for (const normalHome of normalHomes) {
    const normal = canonicalPath(normalHome);
    if (mayContain(normal, isolated) || mayContain(isolated, normal)) {
      throw new Error("Isolated Codex home must not overlap the normal Codex home or SQLite storage (including symlinks).");
    }
  }
  return isolated;
}
