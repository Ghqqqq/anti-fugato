// Worker detail: live activity, observed evidence and the original brief.
import { Fragment } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Composer } from "./composer";
import {
  compactNumber,
  displayCommand,
  elapsed,
  formatDuration,
  isTestCommand,
  plural,
  relativeAge,
  seatName,
  shortModel,
  providerLabel,
  splitPath,
  statusLabel,
  untilLabel
} from "./format";
import { projectTimeline, type TimelineNode } from "./timeline";
import type { ActivityEntry, LiveJob, LiveRoom, PendingQuestion } from "./types";
import { Animal } from "./animal";
import { Icon, Markdown, Meta, Tabs } from "./ui";

export interface WorkerActions {
  answer(job: LiveJob, questionId: string, answer: string): Promise<boolean>;
  steer(job: LiveJob, message: string): Promise<boolean>;
  followUp(job: LiveJob, prompt: string): Promise<boolean>;
  stop(job: LiveJob): Promise<boolean>;
  openFile(cwd: string | null | undefined, path: string): void;
  openRoom(roomId: string): void;
  copy(text: string, what: string): void;
}

type Tab = "activity" | "evidence" | "brief";

const openRows = new Set<string>();
const tabByJob = new Map<string, Tab>();

function useFold(id: string): [boolean, () => void] {
  const [open, setOpen] = useState(openRows.has(id));
  return [
    open,
    () => {
      if (open) openRows.delete(id);
      else openRows.add(id);
      setOpen(!open);
    }
  ];
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

function CommandRow({ id, entry, running, cwd }: { id: string; entry: ActivityEntry; running: boolean; cwd?: string | null }) {
  const [open, toggle] = useFold(id);
  const command = displayCommand(entry.command || entry.summary, cwd);
  const failed = !running && (entry.status === "failed" || entry.status === "interrupted" || (entry.exitCode != null && entry.exitCode !== 0));
  const expandable = Boolean(entry.outputSnippet) || command.length > 60;
  const icon = running ? <span class="spinner" /> : failed ? <Icon name="x" size={13} /> : <Icon name={isTestCommand(command) ? "check" : "terminal"} size={13} />;
  const aside = running ? "running" : failed ? (entry.exitCode == null ? entry.status : `exit ${entry.exitCode}`) : formatDuration(entry.durationMs);
  return (
    <div class="tl-item cmd" data-state={running ? "running" : failed ? "failed" : "ok"} data-open={open || undefined}>
      <button type="button" class="tl-line" onClick={expandable ? toggle : undefined} aria-expanded={expandable ? open : undefined} disabled={!expandable}>
        <span class="tl-icon">{icon}</span>
        <code class="cmd-text">{command}</code>
        {aside ? <span class="tl-aside">{aside}</span> : null}
      </button>
      {open ? (
        <div class="tl-detail">
          {command.length > 60 ? <pre class="output is-command">$ {command}</pre> : null}
          {entry.outputSnippet ? <pre class="output">{entry.outputSnippet}</pre> : <p class="muted small">No output captured.</p>}
        </div>
      ) : null}
    </div>
  );
}

function ExploreRow({ id, items, totalMs, cwd }: { id: string; items: ActivityEntry[]; totalMs: number; cwd?: string | null }) {
  const [open, toggle] = useFold(id);
  return (
    <div class="tl-item explore" data-open={open || undefined}>
      <button type="button" class="tl-line" onClick={toggle} aria-expanded={open}>
        <span class="tl-icon">
          <Icon name="search" size={13} />
        </span>
        <span class="tl-text muted">
          Explored with {plural(items.length, "read-only command")}
        </span>
        <span class="tl-aside">{formatDuration(totalMs)}</span>
        <Icon name="chevron" size={12} class="chev" />
      </button>
      {open ? (
        <div class="tl-detail tl-sublist">
          {items.map((entry, i) => (
            <CommandRow key={i} id={`${id}:${i}`} entry={entry} running={false} cwd={cwd} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Diff({ text }: { text: string }) {
  let n = 0;
  const lines = text.split("\n").slice(0, 120);
  return (
    <div class="diff" aria-label="Diff">
      {lines.map((line, i) => {
        const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
        if (hunk) {
          n = Number(hunk[1]) - 1;
          return (
            <div key={i} class="dl is-hunk">
              <span class="dl-n" />
              <span class="dl-s" />
              <span class="dl-t">{line}</span>
            </div>
          );
        }
        const add = line.startsWith("+") && !line.startsWith("+++");
        const del = line.startsWith("-") && !line.startsWith("---");
        if (!del) n++;
        return (
          <div key={i} class={`dl ${add ? "is-add" : del ? "is-del" : ""}`}>
            <span class="dl-n">{del ? "" : n}</span>
            <span class="dl-s">{add ? "+" : del ? "−" : " "}</span>
            <span class="dl-t">{(add || del || line.startsWith(" ") ? line.slice(1) : line) || " "}</span>
          </div>
        );
      })}
    </div>
  );
}

function FileRow({ id, entry, cwd, onOpen }: { id: string; entry: { path?: string; added?: number; removed?: number; diffSnippet?: string | null; kind?: string }; cwd?: string | null; onOpen: () => void }) {
  const [open, toggle] = useFold(id);
  const { dir, name } = splitPath(entry.path || "", cwd);
  const hasDiff = Boolean(entry.diffSnippet);
  return (
    <div class="tl-item file" data-open={open || undefined}>
      <div class="tl-line-wrap">
        <button type="button" class="tl-line" onClick={hasDiff ? toggle : onOpen} aria-expanded={hasDiff ? open : undefined} title={entry.path}>
          <span class="tl-icon">
            <Icon name="file" size={13} />
          </span>
          <span class="path">
            {dir ? <span class="path-dir">{dir}</span> : null}
            <span class="path-name">{name}</span>
          </span>
          <span class="tl-aside diffstat">
            {entry.kind === "add" || entry.kind === "create" ? <span class="new">new</span> : null}
            {entry.added ? <span class="add">+{entry.added}</span> : null}
            {entry.removed ? <span class="del">−{entry.removed}</span> : null}
          </span>
        </button>
        <button type="button" class="icon-btn sm" onClick={onOpen} title="Open file" aria-label={`Open ${name}`}>
          <Icon name="open" size={13} />
        </button>
      </div>
      {open && entry.diffSnippet ? (
        <div class="tl-detail">
          <Diff text={entry.diffSnippet} />
        </div>
      ) : null}
    </div>
  );
}

function QuestionCard({ job, q, busy, now, onAnswer }: { job: LiveJob; q: PendingQuestion; busy: boolean; now: number; onAnswer: (a: string) => void }) {
  const options = Array.isArray(q.options) ? q.options.filter(Boolean) : [];
  const expiry = untilLabel(q.expiresAt, now);
  const approval = q.kind === "action-approval";
  return (
    <section class="question" aria-label={`${job.workerName} is asking`}>
      <div class="question-head">
        <Icon name="question" size={14} />
        <span>{job.workerName} {approval ? "requests permission" : "is waiting for you"}</span>
        {expiry ? <span class="question-expiry">{expiry}</span> : null}
      </div>
      <p class="question-text">{q.question}</p>
      {q.context ? <p class="question-context">{q.context}</p> : null}
      {options.length ? (
        <div class="options" role="group" aria-label="Suggested answers">
          {options.map((opt, i) => (
            <button key={opt} type="button" class="option" disabled={busy} onClick={() => onAnswer(opt)}>
              {approval ? null : <kbd>{i + 1}</kbd>}
              <span>{opt}</span>
            </button>
          ))}
        </div>
      ) : null}
      <p class="question-foot">{approval ? "Review the full action. Choose Allow once or Deny, or type “Deny: <guidance>”." : options.length ? "Pick one, or write your own answer below." : "Write your answer below."} The worker resumes the same turn.</p>
    </section>
  );
}

function Node({ node, job, actions }: { node: TimelineNode; job: LiveJob; actions: WorkerActions }) {
  const id = `${job.id}:${node.key}`;
  switch (node.kind) {
    case "turn":
      return (
        <div class="tl-turn">
          <div class="tl-divider">
            <span>Follow-up, turn {node.turnNumber}</span>
          </div>
          {node.prompt ? <div class="bubble">{node.prompt}</div> : null}
        </div>
      );
    case "explore":
      return <ExploreRow id={id} items={node.items} totalMs={node.totalMs} cwd={job.cwd} />;
    case "command":
      return <CommandRow id={id} entry={node.entry} running={node.running} cwd={job.cwd} />;
    case "file":
      return <FileRow id={id} entry={node.entry} cwd={job.cwd} onOpen={() => actions.openFile(job.cwd, node.entry.path || "")} />;
    case "steer":
      return (
        <div class="tl-note">
          <Icon name="steer" size={13} />
          <span>
            <b>You steered:</b> {node.text}
          </span>
        </div>
      );
    case "qa":
      return (
        <div class="tl-qa">
          <div class="tl-qa-q">
            <Icon name="question" size={13} />
            <span>{node.question}</span>
          </div>
          <div class="tl-qa-a">{node.answer ? node.answer : <span class="muted">No answer (timed out)</span>}</div>
        </div>
      );
    case "prose":
      return node.final ? (
        <section class="report">
          <div class="report-head">
            <span>Report</span>
            <button type="button" class="link-btn" onClick={() => actions.copy(node.text, "Report")}>
              <Icon name="copy" size={12} /> Copy
            </button>
          </div>
          <Markdown text={node.text} />
        </section>
      ) : (
        <Markdown text={node.text} class="tl-prose" />
      );
    case "tool":
      return (
        <div class="tl-item tool">
          <div class="tl-line static">
            <span class="tl-icon">{node.running ? <span class="spinner" /> : <Icon name="tool" size={13} />}</span>
            <span class="tl-text">{node.label}</span>
          </div>
        </div>
      );
    case "error":
      return (
        <div class="callout is-error" role="alert">
          <Icon name="x" size={13} />
          <pre>{node.text}</pre>
        </div>
      );
  }
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function EvidenceTab({ job, actions }: { job: LiveJob; actions: WorkerActions }) {
  const commands = job.commandsRan || [];
  const files = job.touchedFiles || [];
  const failed = commands.filter(c => c.status === "failed" || (c.exitCode != null && c.exitCode !== 0)).length;
  const added = files.reduce((s, f) => s + (f.added || 0), 0);
  const removed = files.reduce((s, f) => s + (f.removed || 0), 0);
  const u = job.usage;
  return (
    <div class="evidence">
      <p class="evidence-note">Recorded from {providerLabel(job.backend)} execution events. Model claims are shown separately.</p>

      <section class="ev-section">
        <h3 class="ev-title">
          Commands <span class="ev-count">{commands.length}</span>
          {failed ? <span class="ev-flag is-failed">{failed} failed</span> : null}
        </h3>
        {commands.length ? (
          <div class="ev-list">
            {commands.map((c, i) => (
              <CommandRow
                key={i}
                id={`${job.id}:ev-cmd-${i}`}
                running={c.status === "inProgress"}
                cwd={job.cwd}
                entry={{ type: "command", command: c.command, status: c.status, exitCode: c.exitCode, durationMs: c.durationMs, outputSnippet: c.outputSnippet, summary: c.command }}
              />
            ))}
          </div>
        ) : (
          <p class="muted small">No commands ran{job.sandbox === "read-only" ? " (read-only sandbox)." : "."} Nothing has been verified by execution.</p>
        )}
      </section>

      <section class="ev-section">
        <h3 class="ev-title">
          Files changed <span class="ev-count">{files.length}</span>
          {files.length ? (
            <span class="diffstat">
              <span class="add">+{added}</span>
              <span class="del">−{removed}</span>
            </span>
          ) : null}
        </h3>
        {files.length ? (
          <div class="ev-list">
            {files.map((f, i) => (
              <FileRow key={f.path} id={`${job.id}:ev-file-${i}`} entry={f} cwd={job.cwd} onOpen={() => actions.openFile(job.cwd, f.path)} />
            ))}
          </div>
        ) : (
          <p class="muted small">No files changed.</p>
        )}
      </section>

      {u && u.totalTokens ? (
        <section class="ev-section">
          <h3 class="ev-title">
            Tokens <span class="ev-count">{compactNumber(u.totalTokens)}</span>
          </h3>
          <dl class="kv">
            {u.inputTokens ? (
              <>
                <dt>Input</dt>
                <dd>{compactNumber(u.inputTokens)}{u.cachedInputTokens ? <span class="muted">, {compactNumber(u.cachedInputTokens)} cached</span> : null}</dd>
              </>
            ) : null}
            {u.outputTokens ? (
              <>
                <dt>Output</dt>
                <dd>{compactNumber(u.outputTokens)}{u.reasoningOutputTokens ? <span class="muted">, {compactNumber(u.reasoningOutputTokens)} reasoning</span> : null}</dd>
              </>
            ) : null}
          </dl>
        </section>
      ) : null}
    </div>
  );
}

function BriefTab({ job, now }: { job: LiveJob; now: number }) {
  const rows: Array<[string, string | undefined | null]> = [
    ["Provider", providerLabel(job.backend)],
    ["Model", [job.model, job.effort && `${job.effort} effort`].filter(Boolean).join(", ")],
    [job.backend === "claude" ? "Tool profile" : "Sandbox", job.sandbox],
    ["Role", job.role],
    ["Working directory", job.cwd],
    ["Thread", job.threadId],
    ["Turns", job.turnCount ? String(job.turnCount) : null],
    ["Started", job.startedAt ? `${new Date(job.startedAt).toLocaleString()} (${relativeAge(job.startedAt, now)})` : null],
    ["Finished", job.completedAt ? new Date(job.completedAt).toLocaleString() : null]
  ];
  return (
    <div class="brief">
      {job.prompt ? <Markdown text={job.prompt} class="brief-text" /> : <p class="muted">No brief recorded.</p>}
      <dl class="kv">
        {rows
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd class={k === "Thread" || k === "Working directory" ? "mono" : undefined}>{v}</dd>
            </Fragment>
          ))}
      </dl>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

export function WorkerDetail({ job, room, now, busy, actions, onBack }: { job: LiveJob; room: LiveRoom | null; now: number; busy: boolean; actions: WorkerActions; onBack?: () => void }) {
  const [tab, setTabState] = useState<Tab>(tabByJob.get(job.id) || "activity");
  const [confirmStop, setConfirmStop] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  const setTab = (t: Tab) => {
    tabByJob.set(job.id, t);
    setTabState(t);
  };

  const running = job.status === "running" || job.status === "queued";
  const waiting = job.status === "needs_answer" && !!job.pendingQuestion;
  const nodes = projectTimeline(job);
  const commands = job.commandsRan || [];
  const failedCmds = commands.filter(c => c.status === "failed" || (c.exitCode != null && c.exitCode !== 0)).length;
  const files = job.touchedFiles || [];

  useEffect(() => {
    if (!confirmStop) return;
    const t = setTimeout(() => setConfirmStop(false), 4000);
    return () => clearTimeout(t);
  }, [confirmStop]);

  // Start at the latest activity, then follow new output while the reader stays at the bottom.
  useLayoutEffect(() => {
    following.current = true;
    const el = scrollRef.current;
    if (el && tab === "activity") el.scrollTop = el.scrollHeight;
    if (el && tab !== "activity") el.scrollTop = 0;
  }, [job.id, tab]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && tab === "activity" && following.current) el.scrollTop = el.scrollHeight;
  });

  // Number keys pick a suggested answer while the question is on screen and focus
  // is not in a text field. The listener reads the latest render through a ref:
  // effects run after paint, so re-registering per render would leave a gap in
  // which a stale listener still answers.
  const latest = useRef({ job, tab, busy, waiting, actions });
  latest.current = { job, tab, busy, waiting, actions };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { job: j, tab: t, busy: b, waiting: w, actions: a } = latest.current;
      if (!w || t !== "activity" || b || !j.pendingQuestion || j.pendingQuestion.kind === "action-approval") return;
      const target = e.target as HTMLElement;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const n = Number(e.key);
      const opts = (j.pendingQuestion.options || []).filter(Boolean);
      if (n >= 1 && n <= opts.length) {
        e.preventDefault();
        void a.answer(j, j.pendingQuestion.id, opts[n - 1]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const metaModel = [providerLabel(job.backend), shortModel(job.model), job.effort].filter(Boolean).join(" ");

  let composer;
  if (waiting) {
    composer = (
      <Composer
        draftKey={`worker:${job.id}`}
        placeholder={`Answer ${job.workerName}…`}
        sendLabel="Answer"
        busy={busy}
        focusSignal={focusSignal}
        onSend={text => actions.answer(job, job.pendingQuestion!.id, text)}
      />
    );
  } else if (running) {
    composer = (
      <Composer
        draftKey={`worker:${job.id}`}
        placeholder={`Steer ${job.workerName} without stopping it…`}
        sendLabel="Steer"
        busy={busy}
        onSend={text => actions.steer(job, text)}
        stopLabel={confirmStop ? "Confirm stop" : "Stop"}
        stopArmed={confirmStop}
        onStop={() => {
          if (!confirmStop) {
            setConfirmStop(true);
            return;
          }
          setConfirmStop(false);
          void actions.stop(job);
        }}
      />
    );
  } else {
    composer = (
      <Composer
        draftKey={`worker:${job.id}`}
        placeholder={`Follow up with ${job.workerName} on the same thread…`}
        sendLabel="Send"
        busy={busy}
        onSend={text => actions.followUp(job, text)}
      />
    );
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
          <Animal backend={job.backend} status={job.status} size="lg" />
          <div class="detail-title-main">
            <h1 class="detail-title is-name" title={job.workerName}>
              {job.workerName}
            </h1>
            <span class="status-pill" data-tone={waiting ? "waiting" : undefined} data-status={job.status}>
              {statusLabel(job.status)}
              <span class="status-time">{elapsed(job.startedAt, job.completedAt, now)}</span>
            </span>
          </div>
        </div>
        <Meta>
          {job.roundtable ? (
            <button type="button" class="link-btn" onClick={() => actions.openRoom(job.roundtable!.roomId)}>
              {seatName(job) || "Seat"} in {room ? room.title : "roundtable"}
            </button>
          ) : (
            job.role || job.kind
          )}
          {metaModel ? <span title={[job.model, job.effort && `${job.effort} effort`].filter(Boolean).join(", ")}>{metaModel}</span> : null}
          {job.sandbox}
          {job.usage?.totalTokens ? `${compactNumber(job.usage.totalTokens)} tokens` : null}
        </Meta>
        <Tabs<Tab>
          label="Worker sections"
          value={tab}
          onChange={setTab}
          items={[
            { id: "activity", label: "Activity" },
            { id: "evidence", label: "Evidence", count: commands.length + files.length || "", flag: failedCmds ? `${plural(failedCmds, "command")} failed` : undefined },
            { id: "brief", label: "Brief" }
          ]}
        />
      </header>

      {waiting && tab !== "activity" ? (
        <button type="button" class="ask-bar" onClick={() => setTab("activity")}>
          <span class="pulse-dot" aria-hidden="true" />
          <span class="ask-bar-text">{job.workerName} is waiting for your answer</span>
          <span class="ask-bar-link">View question</span>
        </button>
      ) : null}

      <div
        class="detail-scroll"
        ref={scrollRef}
        role="tabpanel"
        id={`panel-${tab}`}
        aria-label={tab === "activity" ? "Activity" : tab === "evidence" ? "Evidence" : "Brief"}
        onScroll={e => {
          const el = e.currentTarget as HTMLDivElement;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
      >
        {tab === "activity" ? (
          <div class="timeline" data-status={job.status}>
            {nodes.length === 0 && !waiting ? <p class="muted small">{running ? "Waiting for the first event…" : "No activity recorded."}</p> : null}
            {nodes.map(node => (
              <Node key={node.key} node={node} job={job} actions={actions} />
            ))}
            {running ? (
              <div class="tl-live">
                <span class="tl-icon">
                  <span class="spinner" />
                </span>
                <span>Working</span>
                <span class="tl-aside">{elapsed(job.startedAt, null, now)}</span>
              </div>
            ) : null}
            {waiting ? (
              <QuestionCard
                job={job}
                q={job.pendingQuestion!}
                busy={busy}
                now={now}
                onAnswer={answer => {
                  void actions.answer(job, job.pendingQuestion!.id, answer).then(ok => ok || setFocusSignal(n => n + 1));
                }}
              />
            ) : null}
          </div>
        ) : null}
        {tab === "evidence" ? <EvidenceTab job={job} actions={actions} /> : null}
        {tab === "brief" ? <BriefTab job={job} now={now} /> : null}
      </div>

      {composer}
    </div>
  );
}
