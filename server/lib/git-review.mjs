import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MAX_GIT_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_UNTRACKED_FILE_BYTES = 24 * 1024;
const MAX_UNTRACKED_TOTAL_BYTES = 128 * 1024;
const MAX_UNTRACKED_FILES = 24;

function runGit(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    stdio: ["ignore", "pipe", "pipe"]
  });
}

export function resolveGitRepoRoot(cwd) {
  try {
    return runGit(cwd, ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    return null;
  }
}

export function detectDefaultBaseBranch(repoRoot) {
  try {
    const sym = runGit(repoRoot, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).trim();
    if (sym) {
      const local = sym.replace(/^origin\//, "");
      try {
        runGit(repoRoot, ["rev-parse", "--verify", local]);
        return local;
      } catch {
        return sym;
      }
    }
  } catch {
    // fallback below
  }

  for (const candidate of ["main", "master", "trunk", "origin/main", "origin/master"]) {
    try {
      runGit(repoRoot, ["rev-parse", "--verify", candidate]);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

export function isWorkingTreeDirty(repoRoot) {
  try {
    const status = runGit(repoRoot, ["status", "--porcelain"]);
    return status.trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Determine ReviewTarget for native Codex `review/start` or adversarial review.
 */
export function resolveReviewTarget(cwd, { scope = "auto", base = null, commit = null } = {}) {
  const repoRoot = resolveGitRepoRoot(cwd);
  if (!repoRoot) {
    throw new Error(`Not inside a Git repository: ${cwd}`);
  }

  if (commit) {
    runGit(repoRoot, ["rev-parse", "--verify", `${commit}^{commit}`]);
    return {
      repoRoot,
      scope: "commit",
      codexTarget: { type: "commit", sha: commit, title: null }
    };
  }

  if (scope === "branch" || (scope === "auto" && base)) {
    const resolvedBase = base || detectDefaultBaseBranch(repoRoot);
    if (!resolvedBase) {
      throw new Error("Could not detect default base branch; pass `base` explicitly.");
    }
    runGit(repoRoot, ["rev-parse", "--verify", `${resolvedBase}^{commit}`]);
    return {
      repoRoot,
      scope: "branch",
      base: resolvedBase,
      codexTarget: { type: "baseBranch", branch: resolvedBase }
    };
  }

  if (scope === "working-tree" || (scope === "auto" && isWorkingTreeDirty(repoRoot))) {
    return {
      repoRoot,
      scope: "working-tree",
      codexTarget: { type: "uncommittedChanges" }
    };
  }

  // Auto fallback: clean tree -> compare against base branch
  const resolvedBase = detectDefaultBaseBranch(repoRoot);
  if (!resolvedBase) {
    throw new Error("Working tree is clean and no base branch (main/master/trunk) was found.");
  }
  return {
    repoRoot,
    scope: "branch",
    base: resolvedBase,
    codexTarget: { type: "baseBranch", branch: resolvedBase }
  };
}

/**
 * Build a bounded adversarial review prompt with git diff summary and safe untracked context.
 */
export function buildAdversarialReviewPrompt(targetInfo, focus = "") {
  const { repoRoot, scope, base, codexTarget } = targetInfo;
  let diffStat = "";
  let scopeDescription = "";

  if (scope === "working-tree") {
    scopeDescription = "uncommitted working-tree changes (staged, unstaged, and untracked files)";
    try {
      diffStat = runGit(repoRoot, ["status", "--short"]);
    } catch {
      diffStat = "(unable to run git status)";
    }
  } else if (scope === "branch") {
    scopeDescription = `branch changes relative to \`${base}\``;
    try {
      diffStat = runGit(repoRoot, ["diff", "--stat", `${base}...HEAD`]);
    } catch {
      diffStat = "(unable to run git diff --stat)";
    }
  } else if (scope === "commit") {
    scopeDescription = `commit \`${codexTarget.sha}\``;
    try {
      diffStat = runGit(repoRoot, ["show", "--stat", "--oneline", codexTarget.sha]);
    } catch {
      diffStat = "(unable to run git show --stat)";
    }
  }

  // Safely list untracked files in working-tree mode (no symlink dereferencing)
  const untrackedLines = [];
  if (scope === "working-tree") {
    try {
      const raw = runGit(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"]);
      const paths = raw.split("\0").filter(Boolean);
      let totalBytes = 0;
      let count = 0;
      for (const rel of paths) {
        if (count >= MAX_UNTRACKED_FILES) {
          untrackedLines.push(`- ... (${paths.length - count} additional untracked files omitted; inspect directly if relevant)`);
          break;
        }
        const abs = path.join(repoRoot, rel);
        try {
          const st = fs.lstatSync(abs);
          if (st.isSymbolicLink()) {
            untrackedLines.push(`- \`${rel}\` (symlink, not inlined)`);
          } else if (st.isFile()) {
            totalBytes += st.size;
            const flag = st.size > MAX_UNTRACKED_FILE_BYTES || totalBytes > MAX_UNTRACKED_TOTAL_BYTES ? " (large; inspect directly)" : "";
            untrackedLines.push(`- \`${rel}\` (${st.size} bytes)${flag}`);
          }
          count++;
        } catch {
          // ignore disappeared file
        }
      }
    } catch {
      // ignore
    }
  }

  const lines = [
    `Perform an **adversarial read-only code review** of ${scopeDescription} in \`${repoRoot}\`.`,
    "",
    "Do not rubber-stamp the changes. Actively challenge:",
    "1. Hidden assumptions, edge cases, race conditions, and failure modes.",
    "2. Security, boundary, permission, or data-corruption risks.",
    "3. Architectural/design tradeoffs and whether a simpler or safer alternative exists.",
    "4. Missing tests, untested error paths, or regressions against existing behavior.",
    "",
    "Inspect the actual diff and surrounding code directly (read-only). For every concrete finding, cite exact `file:line`, explain the failure scenario, severity (`high` / `medium` / `low`), and suggest a concrete fix.",
    "Separate confirmed bugs/risks from design tradeoffs. If the changes are genuinely solid after thorough verification, say so explicitly and list what you checked."
  ];

  if (focus && focus.trim()) {
    lines.push("", `**User Review Focus:** ${focus.trim()}`);
  }

  if (diffStat.trim()) {
    lines.push("", "### Scope Summary", "```text", diffStat.trim().slice(0, 6000), "```");
  }

  if (untrackedLines.length > 0) {
    lines.push("", "### Untracked Files", ...untrackedLines);
  }

  return lines.join("\n");
}
