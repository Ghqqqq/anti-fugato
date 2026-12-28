// Overview: every worker and roundtable, ordered by what needs attention.
import { Fragment } from "preact";
import { useState } from "preact/hooks";
import { providerLabel, compactNumber, elapsed, jobHeadline, jobSortKey, plural, relativeAge, roomHeadline, seatName, statusLabel } from "./format";
import type { LiveScope, ScopeMode } from "./scope";
import type { LiveJob, LiveRoom, LiveState, Selection } from "./types";
import { Animal } from "./animal";
import { Empty, RoomSeal } from "./ui";

const RECENT_LIMIT = 8;

type ScopeProps = { scope: LiveScope; onScope: (mode: ScopeMode) => void };

function ScopeSwitch({ scope, onScope }: ScopeProps) {
  if (!scope.available) return null;
  const { mode, counts, elsewhereWaiting } = scope;
  return (
    <>
      <div class="scope-bar">
        <div class="scope-switch" role="group" aria-label="Show workers from">
          <button type="button" aria-pressed={mode === "conversation"} onClick={() => onScope("conversation")}>
            <span class="scope-label">This conversation</span>
            <span class="scope-count">{counts.here}</span>
          </button>
          <button type="button" aria-pressed={mode === "all"} onClick={() => onScope("all")}>
            <span class="scope-label">All</span>
            <span class="scope-count">{counts.all}</span>
          </button>
        </div>
      </div>
      {mode === "conversation" && elsewhereWaiting > 0 ? (
        <button type="button" class="scope-hint" onClick={() => onScope("all")}>
          <span class="hint-dot" aria-hidden="true" />
          <span class="scope-hint-text">
            {plural(elsewhereWaiting, "worker")} in other conversations {elsewhereWaiting === 1 ? "needs" : "need"} an answer
          </span>
          <span class="scope-hint-link">Show</span>
        </button>
      ) : null}
    </>
  );
}

function JobRow({ job, selected, other, now, onPick }: { job: LiveJob; selected: boolean; other: boolean; now: number; onPick: () => void }) {
  const headline = jobHeadline(job);
  const running = job.status === "running" || job.status === "queued";
  const waiting = job.status === "needs_answer";
  const aside = running ? elapsed(job.startedAt, null, now) : waiting ? relativeAge(job.updatedAt, now) : relativeAge(job.completedAt || job.updatedAt, now);
  const seat = seatName(job);
  const tag = seat || job.role || job.kind || "";
  return (
    <button type="button" class="row" aria-current={selected ? "true" : undefined} data-scope={other ? "other" : undefined} data-tone={waiting ? "waiting" : undefined} onClick={onPick}>
      <Animal backend={job.backend} status={job.status} />
      <span class="row-main">
        <span class="row-title">
          <span class="row-name">{job.workerName}</span>
          <span class="sr-only">, {statusLabel(job.status)}</span>
          <span class="row-tag provider" title={job.model || undefined}>{providerLabel(job.backend)}</span>
          {tag ? <span class="row-tag">{seat ? `${seat} seat` : tag}</span> : null}
          {other ? <span class="row-tag scope-tag">other chat</span> : null}
          <span class="row-aside">{aside}</span>
        </span>
        {headline.text ? (
          <span class={`row-sub ${headline.mono ? "is-mono" : ""}`}>
            {waiting ? <span class="row-lead">Asks:</span> : null}
            {headline.text}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function RoomRow({ room, selected, other, onPick }: { room: LiveRoom; selected: boolean; other: boolean; onPick: () => void }) {
  const head = roomHeadline(room);
  return (
    <button type="button" class="row" aria-current={selected ? "true" : undefined} data-scope={other ? "other" : undefined} onClick={onPick}>
      <RoomSeal open={room.status === "open"} />
      <span class="row-main">
        <span class="row-title">
          <span class="row-name">{room.title || room.roomId}</span>
          {other ? <span class="row-tag scope-tag">other chat</span> : null}
          <span class="row-aside">{room.status === "open" ? plural(room.postCount, "post") : "Closed"}</span>
        </span>
        {head.text ? (
          <span class="row-sub">
            {head.label ? <span class={`row-lead ${head.label === "Decision" ? "is-decision" : ""}`}>{head.label}:</span> : null}
            {head.text}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function Group({ label, count, children }: { label: string; count: number; children: preact.ComponentChildren }) {
  if (count === 0) return null;
  return (
    <section class="group" aria-label={label}>
      <h2 class="group-label">
        {label}
        <span class="group-count">{count}</span>
      </h2>
      <div class="group-rows">{children}</div>
    </section>
  );
}

type OverviewProps = ScopeProps & { selection: Selection; now: number; onSelect: (selection: Selection) => void };

export function Overview({ scope, onScope, selection, now, onSelect }: OverviewProps) {
  const [showAll, setShowAll] = useState(false);
  const live = scope.view;
  const rooms = live.rooms || [];
  const jobs = [...live.jobs].sort((a, b) => jobSortKey(b) - jobSortKey(a));
  const waiting = jobs.filter(j => j.status === "needs_answer");
  const running = jobs.filter(j => j.status === "running" || j.status === "queued");
  const finished = jobs.filter(j => !waiting.includes(j) && !running.includes(j));
  const sortedRooms = [...rooms].sort((a, b) => (a.status === b.status ? Date.parse(b.updatedAt) - Date.parse(a.updatedAt) : a.status === "open" ? -1 : 1));
  const recent = showAll ? finished : finished.slice(0, RECENT_LIMIT);

  const renderJob = (job: LiveJob) => (
    <JobRow
      key={job.id}
      job={job}
      now={now}
      selected={selection.kind === "job" && selection.id === job.id}
      other={!scope.isHere(job)}
      onPick={() => onSelect({ kind: "job", id: job.id })}
    />
  );

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = Array.from((e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(".row"));
    const idx = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (idx < 0) return;
    e.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };

  if (scope.counts.all === 0) {
    return (
      <Empty
        title="No workers yet"
        art={
          <div class="herd" aria-hidden="true">
            <Animal backend="claude" tone="done" size="lg" />
            <Animal backend="codex" tone="done" size="lg" />
            <Animal backend="antigravity" tone="done" size="lg" />
          </div>
        }
      >
        <p>Ask the agent to start a worker, run a review, or open a roundtable. Everything they do shows up here as it happens.</p>
        <ul class="hints">
          <li>“Have Claude review my uncommitted changes”</li>
          <li>“Pair with Claude to fix the failing tests”</li>
          <li>“Start a roundtable with Claude, Codex and Gemini on this design”</li>
        </ul>
      </Empty>
    );
  }

  return (
    <nav class="list" aria-label="Workers and roundtables" onKeyDown={onKeyDown}>
      <ScopeSwitch scope={scope} onScope={onScope} />
      {scope.mode === "conversation" && scope.counts.here === 0 ? (
        <Empty title="Nothing in this conversation yet">
          <p>Workers and roundtables started here show up as they run.</p>
          <button type="button" class="link-btn" onClick={() => onScope("all")}>Show all {scope.counts.all}</button>
        </Empty>
      ) : null}
      <Group label="Needs you" count={waiting.length}>
        {waiting.map(renderJob)}
      </Group>
      <Group label="Running" count={running.length}>
        {running.map(renderJob)}
      </Group>
      <Group label="Roundtables" count={sortedRooms.length}>
        {sortedRooms.map(room => (
          <RoomRow
            key={room.roomId}
            room={room}
            selected={selection.kind === "room" && selection.id === room.roomId}
            other={!scope.isHere(room)}
            onPick={() => onSelect({ kind: "room", id: room.roomId })}
          />
        ))}
      </Group>
      <Group label="Recent" count={finished.length}>
        {recent.map(renderJob)}
        {finished.length > RECENT_LIMIT ? (
          <button type="button" class="more" onClick={() => setShowAll(!showAll)}>
            {showAll ? "Show fewer" : `Show all ${finished.length}`}
          </button>
        ) : null}
      </Group>
    </nav>
  );
}

function summaryParts(live: LiveState | null, elsewhere = 0): Array<{ text: string; tone?: "waiting" | "running" }> {
  if (!live) return [];
  const running = live.jobs.filter(j => j.status === "running" || j.status === "queued").length;
  const waiting = live.jobs.filter(j => j.status === "needs_answer").length;
  const rooms = (live.rooms || []).filter(r => r.status === "open").length;
  const parts: Array<{ text: string; tone?: "waiting" | "running" }> = [];
  if (waiting) parts.push({ text: `${waiting} waiting`, tone: "waiting" });
  if (elsewhere) parts.push({ text: `${elsewhere} waiting elsewhere`, tone: "waiting" });
  if (running) parts.push({ text: `${running} running`, tone: "running" });
  if (rooms) parts.push({ text: plural(rooms, "roundtable") });
  if (!parts.length) {
    const tokens = live.jobs.reduce((sum, j) => sum + (j.usage?.totalTokens || 0), 0);
    parts.push({ text: live.jobs.length ? `${plural(live.jobs.length, "worker")}${tokens ? `, ${compactNumber(tokens)} tokens` : ""}` : "Idle" });
  }
  return parts;
}

/**
 * Topbar summary: what is running and what waits for you, in words. `elsewhere`
 * counts workers in other conversations that wait for an answer (scoped view only).
 */
export function Summary({ live, elsewhere = 0 }: { live: LiveState | null; elsewhere?: number }) {
  const parts = summaryParts(live, elsewhere);
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={p.text}>
          <span class="sum-part" data-tone={p.tone}>
            {p.text}
          </span>
          {i < parts.length - 1 ? ", " : ""}
        </Fragment>
      ))}
    </>
  );
}
