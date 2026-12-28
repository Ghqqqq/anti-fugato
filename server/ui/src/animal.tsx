// Every assistant is an animal, the same as in Herdr Link and in fugato-live: the dog is Claude,
// the sheep Codex, the owl Gemini. How it stands is the state of the worker.
import type { JobTone } from "./format";
import { jobTone } from "./format";
import { ANIMALS, INKS } from "./sprites";
import { Icon } from "./ui";

type Kind = keyof typeof ANIMALS;
type Pose = "look" | "a" | "b" | "rest";

export function animalOf(backend?: string | null): Kind {
  return backend === "claude" ? "claude" : backend === "antigravity" || backend === "gemini" || backend === "agy" ? "agy" : "codex";
}

/** One path for each ink. Runs of a row are joined, so no seams show between the pixels. */
function paths(kind: Kind, pose: Pose): Array<[string, string]> {
  const found = new Map<string, string>();
  ANIMALS[kind][pose].forEach((row, y) => {
    for (const run of row.matchAll(/([a-z])\1*/g)) {
      found.set(run[1], `${found.get(run[1]) || ""}M${run.index} ${y}h${run[0].length}v1h-${run[0].length}z`);
    }
  });
  return [...found];
}

const drawn = new Map<string, Array<[string, string]>>();

function Drawing({ kind, pose, class: cls }: { kind: Kind; pose: Pose; class?: string }) {
  const key = `${kind} ${pose}`;
  if (!drawn.has(key)) drawn.set(key, paths(kind, pose));
  return (
    <g class={cls}>
      {drawn.get(key)!.map(([ink, d]) => (
        <path key={ink} d={d} style={{ "--on-light": INKS[ink][0], "--on-dark": INKS[ink][1] }} />
      ))}
    </g>
  );
}

export function Animal({ backend, status, tone: forced, size = "md" }: { backend?: string | null; status?: string; tone?: JobTone | "idle" | "queued"; size?: "sm" | "md" | "lg" }) {
  const kind = animalOf(backend);
  const tone = forced || (status === "queued" ? "queued" : jobTone(status));
  return (
    <span class="animal" data-kind={kind} data-tone={tone} data-size={size} aria-hidden="true">
      <svg viewBox="0 0 12 10" shape-rendering="crispEdges">
        {tone === "running" ? (
          <>
            <Drawing kind={kind} pose="a" class="step-a" />
            <Drawing kind={kind} pose="b" class="step-b" />
          </>
        ) : (
          <Drawing kind={kind} pose={tone === "waiting" ? "look" : "rest"} />
        )}
      </svg>
      {tone === "waiting" ? <span class="animal-call">!</span> : null}
      {tone === "failed" || tone === "stopped" ? (
        <span class="animal-badge">
          <Icon name={tone === "failed" ? "x" : "minus"} size={8} />
        </span>
      ) : null}
    </span>
  );
}
