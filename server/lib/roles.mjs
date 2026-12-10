export const DEFAULT_SOL_MODEL = "gpt-6.2-sol";
export const DEFAULT_ASTRA_MODEL = "gpt-6.2-astra";
export const DEFAULT_TERRA_MODEL = "gpt-6.1-terra";

export const VALID_SANDBOXES = Object.freeze([
  "read-only",
  "workspace-write",
  "danger-full-access"
]);

export const BUILTIN_ROLES = Object.freeze({
  scan: Object.freeze({
    id: "scan",
    description: "Fast read-only repository scan, inventory, or quick lookup",
    model: DEFAULT_SOL_MODEL,
    effort: "low",
    defaultSandbox: "read-only"
  }),
  implement: Object.freeze({
    id: "implement",
    description: "Routine feature implementation, refactoring, and writing tests",
    model: DEFAULT_SOL_MODEL,
    effort: "high",
    defaultSandbox: "workspace-write"
  }),
  investigate: Object.freeze({
    id: "investigate",
    description: "Read-only deep codebase investigation or root-cause analysis",
    model: DEFAULT_SOL_MODEL,
    effort: "high",
    defaultSandbox: "read-only"
  }),
  review: Object.freeze({
    id: "review",
    description: "Read-only code review or adversarial design challenge",
    model: DEFAULT_SOL_MODEL,
    effort: "medium",
    defaultSandbox: "read-only"
  }),
  debug: Object.freeze({
    id: "debug",
    description: "Hard bug diagnosis and surgical fixes on tricky concurrency/state issues",
    model: DEFAULT_ASTRA_MODEL,
    effort: "xhigh",
    defaultSandbox: "workspace-write"
  }),
  architect: Object.freeze({
    id: "architect",
    description: "High-stakes system design, tradeoffs, and interface specifications",
    model: DEFAULT_ASTRA_MODEL,
    effort: "xhigh",
    defaultSandbox: "read-only"
  }),
  verify: Object.freeze({
    id: "verify",
    description: "Adversarial verification, security/correctness audit, and edge-case hunting",
    model: DEFAULT_ASTRA_MODEL,
    effort: "xhigh",
    defaultSandbox: "read-only"
  }),
  judge: Object.freeze({
    id: "judge",
    description: "Impartial evaluation comparing competing designs or implementations",
    model: DEFAULT_ASTRA_MODEL,
    effort: "xhigh",
    defaultSandbox: "read-only"
  }),
  visual: Object.freeze({
    id: "visual",
    description: "UI, visual, or multimodal inspection tasks",
    model: DEFAULT_TERRA_MODEL,
    effort: "medium",
    defaultSandbox: "read-only"
  }),
  "high-stakes": Object.freeze({
    id: "high-stakes",
    description: "Maximum-rigor Codex model and effort for critical changes",
    model: DEFAULT_ASTRA_MODEL,
    effort: "xhigh",
    defaultSandbox: "workspace-write"
  })
});

export const ROLE_IDS = Object.freeze(Object.keys(BUILTIN_ROLES));

/**
 * Resolve effective model, effort, and sandbox for a Codex worker dispatch.
 */
export function resolveDispatchProfile({ role, model, effort, sandbox, env = process.env } = {}) {
  let preset = null;
  if (role != null && role !== "") {
    if (!Object.prototype.hasOwnProperty.call(BUILTIN_ROLES, role)) {
      throw new Error(`Unknown role "${role}". Valid roles: ${ROLE_IDS.join(", ")}.`);
    }
    preset = BUILTIN_ROLES[role];
  }

  const resolvedSandbox = sandbox ?? preset?.defaultSandbox ?? "workspace-write";
  if (!VALID_SANDBOXES.includes(resolvedSandbox)) {
    throw new Error(`Invalid sandbox "${resolvedSandbox}". Use one of: ${VALID_SANDBOXES.join(", ")}.`);
  }

  const envModel = env.ANTI_FUGATO_DEFAULT_MODEL?.trim() || null;
  const envEffort = env.ANTI_FUGATO_DEFAULT_EFFORT?.trim() || null;

  const resolvedModel = model?.trim() || preset?.model || envModel || DEFAULT_SOL_MODEL;
  const resolvedEffort = effort?.trim() || preset?.effort || envEffort || "high";

  return {
    role: preset?.id ?? null,
    model: resolvedModel,
    effort: resolvedEffort,
    sandbox: resolvedSandbox
  };
}
