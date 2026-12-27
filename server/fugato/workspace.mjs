// Adapted for the MCP runtime from Fugato 1.13.0 (d6ca855). See NOTICE.
import fs from "node:fs";
import path from "node:path";

// The nearest directory at or above `dir` holding a `.git` entry (repository,
// worktree or submodule marker), or null. Pure filesystem; never spawns Git.
export function nearestGitBoundary(dir) {
  for (let current = dir; ; current = path.dirname(current)) {
    if (fs.existsSync(path.join(current, ".git"))) return current;
    if (path.dirname(current) === current) return null;
  }
}
