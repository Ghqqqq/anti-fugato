// Overview: every worker and roundtable, ordered by what needs attention.
import { useState } from "preact/hooks";
import { compactNumber, elapsed, jobHeadline, jobSortKey, plural, relativeAge, roomHeadline, seatName, statusLabel } from "./format";
import type { LiveJob, LiveRoom, LiveState, Selection } from "./types";
import { Empty, Icon, StatusMark } from "./ui";

const RECENT_LIMIT = 8;

function JobRow({ job, selected, now, onPick }: { job: LiveJob; selected: boolean; now: number; onPick: () => void }) {
  const headline = jobHeadline(job);
  const running = job.status === "running" || job.status === "queued";
  const waiting = job.status === "needs_answer";
  const aside = running ? elapsed(job.startedAt, null, now) : waiting ? relativeAge(job.updatedAt, now) : relativeAge(job.completedAt || job.updatedAt, now);
  const seat = seatName(job);
  const tag = seat || job.role || job.kind || "";
  return (
    <button type="button" class="row" aria-current={selected ? "true" : undefined} data-tone={waiting ? "waiting" : undefined} onClick={onPick}>
      <StatusMark status={job.status} />
      <span class="row-main">
        <span class="row-title">
          <span class="row-name">{job.workerName}</span>
          <span class="sr-only">, {statusLabel(job.status)}</span>
          {tag ? <span class="row-tag">{seat ? `seat · ${seat}` : tag}</span> : null}
          <span class="row-aside">{aside}</span>
        </span>
        {headline.text ? (
          <span class={`row-sub ${headline.mono ? "is-mono" : ""}`}>
            {waiting ? <span class="row-lead">Asks</span> : null}
            {headline.text}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function RoomRow({ room, selected, onPick }: { room: LiveRoom; selected: boolean; onPick: () => void }) {
  const head = roomHeadline(room);
  return (
    <button type="button" class="row" aria-current={selected ? "true" : undefined} onClick={onPick}>
      <span class="mark" data-tone={room.status === "open" ? "room" : "room-closed"} aria-hidden="true">
        <Icon name="room" size={14} />
      </span>
      <span class="row-main">
        <span class="row-title">
          <span class="row-name">{room.title || room.roomId}</span>
          <span class="row-aside">{room.status === "open" ? plural(room.postCount, "post") : "Closed"}</span>
        </span>
        {head.text ? (
          <span class="row-sub">
            {head.label ? <span class={`row-lead ${head.label === "Decision" ? "is-decision" : ""}`}>{head.label}</span> : null}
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

export function Overview({ live, selection, now, onSelect }: { live: LiveState; selection: Selection; now: number; onSelect: (s: Selection) => void }) {
  const [showAll, setShowAll] = useState(false);
  const rooms = live.rooms || [];
  const jobs = [...live.jobs].sort((a, b) => jobSortKey(b) - jobSortKey(a));
  const waiting = jobs.filter(j => j.status === "needs_answer");
  const running = jobs.filter(j => j.status === "running" || j.status === "queued");
  const finished = jobs.filter(j => !waiting.includes(j) && !running.includes(j));
  const sortedRooms = [...rooms].sort((a, b) => (a.status === b.status ? Date.parse(b.updatedAt) - Date.parse(a.updatedAt) : a.status === "open" ? -1 : 1));
  const recent = showAll ? finished : finished.slice(0, RECENT_LIMIT);

  const isJob = (id: string) => selection.kind === "job" && selection.id === id;
  const isRoom = (id: string) => selection.kind === "room" && selection.id === id;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = Array.from((e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(".row"));
    const idx = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (idx < 0) return;
    e.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };

  if (jobs.length === 0 && rooms.length === 0) {
    return (
      <Empty title="No Codex workers yet">
        <p>Ask the agent to start a Codex worker, run a review, or open a roundtable. Everything they do shows up here as it happens.</p>
        <ul class="hints">
          <li>“Have Codex review my uncommitted changes”</li>
          <li>“Pair with Codex to fix the failing tests”</li>
          <li>“Start a roundtable with Codex and Gemini seats on this design”</li>
        </ul>
      </Empty>
    );
  }

  return (
    <nav class="list" aria-label="Workers and roundtables" onKeyDown={onKeyDown}>
      <Group label="Needs you" count={waiting.length}>
        {waiting.map(j => (
          <JobRow key={j.id} job={j} now={now} selected={isJob(j.id)} onPick={() => onSelect({ kind: "job", id: j.id })} />
        ))}
      </Group>
      <Group label="Running" count={running.length}>
        {running.map(j => (
          <JobRow key={j.id} job={j} now={now} selected={isJob(j.id)} onPick={() => onSelect({ kind: "job", id: j.id })} />
        ))}
      </Group>
      <Group label="Roundtables" count={sortedRooms.length}>
        {sortedRooms.map(r => (
          <RoomRow key={r.roomId} room={r} selected={isRoom(r.roomId)} onPick={() => onSelect({ kind: "room", id: r.roomId })} />
        ))}
      </Group>
      <Group label="Recent" count={finished.length}>
        {recent.map(j => (
          <JobRow key={j.id} job={j} now={now} selected={isJob(j.id)} onPick={() => onSelect({ kind: "job", id: j.id })} />
        ))}
        {finished.length > RECENT_LIMIT ? (
          <button type="button" class="more" onClick={() => setShowAll(!showAll)}>
            {showAll ? "Show fewer" : `Show all ${finished.length}`}
          </button>
        ) : null}
      </Group>
    </nav>
  );
}

export function summaryLine(live: LiveState | null): string {
  if (!live) return "";
  const running = live.jobs.filter(j => j.status === "running" || j.status === "queued").length;
  const waiting = live.jobs.filter(j => j.status === "needs_answer").length;
  const rooms = (live.rooms || []).filter(r => r.status === "open").length;
  const parts: string[] = [];
  if (waiting) parts.push(`${waiting} waiting`);
  if (running) parts.push(`${running} running`);
  if (rooms) parts.push(plural(rooms, "roundtable"));
  if (!parts.length) {
    const tokens = live.jobs.reduce((sum, j) => sum + (j.usage?.totalTokens || 0), 0);
    return live.jobs.length ? `${plural(live.jobs.length, "worker")}${tokens ? ` · ${compactNumber(tokens)} tokens` : ""}` : "Idle";
  }
  return parts.join(" · ");
}
