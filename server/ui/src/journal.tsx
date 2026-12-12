// Run journal: goals, acceptance criteria and verdicts recorded with codex_journal.
import { relativeAge } from "./format";
import type { JournalEntry, LiveJob } from "./types";
import { Empty, Icon, Markdown } from "./ui";

const TYPE_LABEL: Record<string, string> = {
  goal: "Goal",
  criteria: "Acceptance",
  acceptance: "Acceptance",
  verdict: "Verdict",
  decision: "Decision",
  note: "Note"
};

function dayLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Earlier";
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export function Journal({ entries, jobs, now, onBack, onOpenWorker }: { entries: JournalEntry[]; jobs: LiveJob[]; now: number; onBack?: () => void; onOpenWorker: (id: string) => void }) {
  const names = new Map(jobs.map(j => [j.id, j.workerName]));
  const groups = new Map<string, JournalEntry[]>();
  for (const e of entries) {
    const label = dayLabel(e.createdAt);
    groups.set(label, [...(groups.get(label) || []), e]);
  }
  return (
    <div class="detail-view">
      <header class="detail-head">
        <div class="detail-title-row">
          {onBack ? (
            <button type="button" class="icon-btn back" onClick={onBack} aria-label="Back to all workers" title="Back (Esc)">
              <Icon name="back" />
            </button>
          ) : null}
          <h1 class="detail-title">Journal</h1>
        </div>
        <p class="detail-sub">Goals, acceptance criteria and verdicts. They survive context compaction.</p>
      </header>
      <div class="detail-scroll">
        {entries.length === 0 ? (
          <Empty title="Nothing recorded yet">
            <p>The agent writes here with codex_journal when it sets a goal, fixes acceptance criteria or accepts a worker's result.</p>
          </Empty>
        ) : (
          [...groups.entries()].map(([label, list]) => (
            <section key={label} class="journal-day">
              <h2 class="group-label">{label}</h2>
              {list.map(e => (
                <article key={e.id} class="journal-entry" data-type={e.type}>
                  <header class="journal-head">
                    <span class="kind" data-kind={e.type}>
                      {TYPE_LABEL[e.type] || e.type}
                    </span>
                    {e.verdict ? (
                      <span class="verdict" data-verdict={e.verdict}>
                        {e.verdict}
                      </span>
                    ) : null}
                    <span class="post-aside">{relativeAge(e.createdAt, now)}</span>
                  </header>
                  <h3 class="post-title">{e.title || TYPE_LABEL[e.type] || e.type}</h3>
                  {e.body ? <Markdown text={e.body} class="journal-body" /> : null}
                  {e.jobIds?.length ? (
                    <div class="post-foot">
                      {e.jobIds.map(id => (
                        names.has(id) ? (
                          <button key={id} type="button" class="ref" onClick={() => onOpenWorker(id)}>
                            <span class="ref-text">{names.get(id)}</span>
                          </button>
                        ) : (
                          <span key={id} class="ref is-static">
                            <span class="ref-text">{id}</span>
                          </span>
                        )
                      ))}
                    </div>
                  ) : null}
                </article>
              ))}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
