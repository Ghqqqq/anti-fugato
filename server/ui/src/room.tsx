// Roundtable detail: threaded discussion, seats and goal, with a Chair composer.
import { Fragment } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Composer } from "./composer";
import { providerLabel, compactNumber, plural, postHeadline, relativeAge, statusLabel } from "./format";
import type { LiveRoom, RoundtableMember, RoundtablePost } from "./types";
import { Animal } from "./animal";
import { Icon, Markdown, Meta, RoomSeal, Tabs } from "./ui";

export interface RoomActions {
  post(room: LiveRoom, kind: string, body: string, replyTo: number | null): Promise<boolean>;
  close(room: LiveRoom): Promise<boolean>;
  openWorker(jobId: string): void;
  openFile(cwd: string | null | undefined, path: string): void;
}

type Tab = "discussion" | "seats" | "about";
type PostKind = "decision" | "question" | "finding" | "idea";

const KIND_LABEL: Record<string, string> = {
  decision: "Decision",
  question: "Question",
  finding: "Finding",
  idea: "Idea",
  candidate: "Candidate",
  request: "Request",
  intent: "Intent"
};
const FILTER_ORDER = ["decision", "candidate", "finding", "question", "idea", "request", "intent"];
const POST_KINDS: PostKind[] = ["decision", "question", "finding", "idea"];

const tabByRoom = new Map<string, Tab>();
const filterByRoom = new Map<string, string>();
const expanded = new Set<string>();

interface Threaded {
  post: RoundtablePost;
  depth: number;
}

function thread(posts: RoundtablePost[], filter: string): Threaded[] {
  if (filter !== "all") return posts.filter(p => p.kind === filter).map(post => ({ post, depth: 0 }));
  const bySeq = new Map(posts.map(p => [p.seq, p]));
  const children = new Map<number, RoundtablePost[]>();
  const roots: RoundtablePost[] = [];
  for (const p of posts) {
    if (p.replyTo && p.replyTo !== p.seq && bySeq.has(p.replyTo)) {
      const list = children.get(p.replyTo) || [];
      list.push(p);
      children.set(p.replyTo, list);
    } else {
      roots.push(p);
    }
  }
  const out: Threaded[] = [];
  const seen = new Set<number>();
  const walk = (p: RoundtablePost, depth: number) => {
    if (seen.has(p.seq)) return;
    seen.add(p.seq);
    out.push({ post: p, depth: Math.min(depth, 3) });
    for (const c of children.get(p.seq) || []) walk(c, depth + 1);
  };
  roots.forEach(r => walk(r, 0));
  posts.forEach(p => walk(p, 0));
  return out;
}

/** Arrow keys move the selection inside a radio group (roving tabindex). */
function radioKeys<T extends string>(e: KeyboardEvent, values: readonly T[], current: T, select: (v: T) => void) {
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (!step || !values.length) return;
  e.preventDefault();
  const idx = Math.max(0, values.indexOf(current));
  const next = values[(idx + step + values.length) % values.length];
  select(next);
  const group = e.currentTarget as HTMLElement;
  requestAnimationFrame(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
}

function backendLabel(m?: RoundtableMember): string {
  if (!m) return "";
  return providerLabel(m.backend);
}

function Post({ room, item, now, member, onReply, onOpenRef }: { room: LiveRoom; item: Threaded; now: number; member?: RoundtableMember; onReply: () => void; onOpenRef: (ref: string) => void }) {
  const p = item.post;
  const id = `${room.roomId}:${p.seq}`;
  const [open, setOpen] = useState(expanded.has(id));
  const long = p.body.length > 280 || p.body.split("\n").length > 5;
  const toggle = () => {
    if (open) expanded.delete(id);
    else expanded.add(id);
    setOpen(!open);
  };
  const chair = p.author.kind === "chair";
  const headline = postHeadline(p);
  // Untitled posts use their first line as the headline; don't repeat it in the body.
  const body = p.title ? p.body : p.body.trim().split(/\r?\n/).slice(1).join("\n").trim();
  const bodyIsHeadline = !body;
  return (
    <article class="post" data-kind={p.kind} data-depth={item.depth} style={{ "--depth": item.depth }}>
      <header class="post-head">
        <span class="kind" data-kind={p.kind}>
          {KIND_LABEL[p.kind] || p.kind}
        </span>
        {!chair && member ? <Animal backend={member.backend} tone="waiting" size="sm" /> : null}
        <span class={`post-author ${chair ? "is-chair" : ""}`}>{chair ? "Chair" : p.author.name}</span>
        {!chair && member ? <span class="post-backend">{backendLabel(member)}</span> : null}
        {p.initial ? <span class="post-flag" title="Written before this seat could read the others">first record</span> : null}
        <span class="post-aside">
          <span class="post-seq">
            #{p.seq}
            {p.replyTo ? <span class="post-reply-to"> ↳ #{p.replyTo}</span> : null}
          </span>
          <span>{relativeAge(p.at, now)}</span>
        </span>
        {room.status === "open" ? (
          <button type="button" class="icon-btn xs post-reply" onClick={onReply} title={`Reply to #${p.seq}`} aria-label={`Reply to #${p.seq}`}>
            <Icon name="reply" size={12} />
          </button>
        ) : null}
      </header>
      <h3 class="post-title">{headline}</h3>
      {!bodyIsHeadline ? (
        <div class={`post-body ${long && !open ? "is-clamped" : ""}`}>
          <Markdown text={body} />
        </div>
      ) : null}
      <footer class="post-foot">
        {long && !bodyIsHeadline ? (
          <button type="button" class="link-btn" onClick={toggle}>
            {open ? "Show less" : "Show more"}
          </button>
        ) : null}
        {p.label ? (
          <span class="certainty" data-label={p.label}>
            {p.label}
          </span>
        ) : null}
        {p.mentions?.length ? <span class="mentions">To {p.mentions.map(m => `@${m}`).join(" ")}</span> : null}
        {(p.refs || []).map(ref => (
          <button key={ref} type="button" class="ref" onClick={() => onOpenRef(ref)} title={`Open ${ref}`}>
            <Icon name="file" size={11} />
            <span class="ref-text">{ref}</span>
          </button>
        ))}
      </footer>
    </article>
  );
}

function SeatRow({ m, now, onOpen }: { m: RoundtableMember; now: number; onOpen?: () => void }) {
  const sealed = !m.initialPostedAt;
  // Seats without a Codex job (Gemini seats, or not dispatched yet) report "idle".
  const working = Boolean(m.status && m.status !== "idle");
  const spoken = working ? statusLabel(m.status) : sealed ? "sealed" : "posted";
  const body = (
    <>
      {working ? <Animal backend={m.backend} status={m.status} /> : <Animal backend={m.backend} tone={sealed ? "idle" : "done"} />}
      <span class="row-main">
        <span class="row-title">
          <span class="row-name">{m.title || m.name}</span>
          <span class="sr-only">, {spoken}</span>
          <span class="row-tag">{[backendLabel(m), m.role].filter(Boolean).join(", ")}</span>
          <span class="row-aside">{m.tokens ? `${compactNumber(m.tokens)} tokens` : ""}</span>
        </span>
        <span class="row-sub">{sealed ? "Sealed until its first record" : `First record ${relativeAge(m.initialPostedAt, now)}`}</span>
      </span>
    </>
  );
  return onOpen ? (
    <button type="button" class="row" onClick={onOpen} title={`Open ${m.name}'s worker`}>
      {body}
    </button>
  ) : (
    <div class="row is-static">{body}</div>
  );
}

export function RoomDetail({ room, now, busy, actions, onBack }: { room: LiveRoom; now: number; busy: boolean; actions: RoomActions; onBack?: () => void }) {
  const [tab, setTabState] = useState<Tab>(tabByRoom.get(room.roomId) || "discussion");
  const [filter, setFilterState] = useState(filterByRoom.get(room.roomId) || "all");
  const [kind, setKind] = useState<PostKind>("decision");
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const setTab = (t: Tab) => {
    tabByRoom.set(room.roomId, t);
    setTabState(t);
  };
  const setFilter = (f: string) => {
    filterByRoom.set(room.roomId, f);
    setFilterState(f);
  };

  useEffect(() => {
    if (!confirmClose) return;
    const t = setTimeout(() => setConfirmClose(false), 4000);
    return () => clearTimeout(t);
  }, [confirmClose]);

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [room.roomId, tab]);

  const counts = new Map<string, number>();
  room.posts.forEach(p => counts.set(p.kind, (counts.get(p.kind) || 0) + 1));
  const filters = ["all", ...FILTER_ORDER.filter(k => counts.get(k))];
  const activeFilter = filters.includes(filter) ? filter : "all";
  const items = thread(room.posts, activeFilter);
  const decision = [...room.posts].reverse().find(p => p.kind === "decision");
  const membersByName = new Map(room.members.map(m => [m.name, m]));
  const sealedCount = room.members.filter(m => !m.initialPostedAt).length;
  const open = room.status === "open";

  return (
    <div class="detail-view">
      <header class="detail-head">
        <div class="detail-title-row">
          {onBack ? (
            <button type="button" class="icon-btn back" onClick={onBack} aria-label="Back to all workers" title="Back (Esc)">
              <Icon name="back" />
            </button>
          ) : null}
          <RoomSeal open={open} size="lg" />
          <div class="detail-title-main">
            <h1 class="detail-title">{room.title || room.roomId}</h1>
            <span class="status-pill" data-tone={open ? "room" : "room-closed"}>
              {open ? "Open" : "Closed"}
            </span>
          </div>
        </div>
        <Meta>
          {"Roundtable"}
          {room.intensity ? `${room.intensity} intensity` : null}
          {plural(room.members.length, "seat")}
          {plural(room.postCount, "post")}
          {room.totalTokens ? `${compactNumber(room.totalTokens)} tokens` : null}
        </Meta>
        <Tabs<Tab>
          label="Roundtable sections"
          value={tab}
          onChange={setTab}
          items={[
            { id: "discussion", label: "Discussion", count: room.posts.length },
            { id: "seats", label: "Seats", count: sealedCount ? `${sealedCount} sealed` : room.members.length },
            { id: "about", label: "About" }
          ]}
        />
      </header>

      <div class="detail-scroll" ref={scrollRef} role="tabpanel" id={`panel-${tab}`} aria-label={tab === "discussion" ? "Discussion" : tab === "seats" ? "Seats" : "About"}>
        {tab === "discussion" ? (
          <div class="discussion">
            {decision && activeFilter === "all" ? (
              <section class="decision" aria-label="Latest decision">
                <div class="decision-label">
                  Latest decision <span class="decision-seq">#{decision.seq}</span>
                </div>
                <div class="decision-title">{postHeadline(decision)}</div>
                {decision.body.trim() !== postHeadline(decision) ? <Markdown text={decision.body} class="decision-body" /> : null}
              </section>
            ) : null}
            {filters.length > 2 ? (
              <div class="chips" role="radiogroup" aria-label="Filter posts" onKeyDown={e => radioKeys(e, filters, activeFilter, setFilter)}>
                {filters.map(f => (
                  <button key={f} type="button" role="radio" class="chip" aria-checked={f === activeFilter} tabIndex={f === activeFilter ? 0 : -1} data-kind={f} onClick={() => setFilter(f)}>
                    {f === "all" ? "All" : `${KIND_LABEL[f] || f}s`}
                    <span class="chip-count">{f === "all" ? room.posts.length : counts.get(f)}</span>
                  </button>
                ))}
              </div>
            ) : null}
            {items.length === 0 ? (
              <p class="muted small">No posts yet. Seats write their first record before they can read each other.</p>
            ) : (
              <div class="posts">
                {items.map(item => (
                  <Post
                    key={item.post.seq}
                    room={room}
                    item={item}
                    now={now}
                    member={membersByName.get(item.post.author.name)}
                    onReply={() => {
                      setReplyTo(item.post.seq);
                      setFocusSignal(n => n + 1);
                    }}
                    onOpenRef={ref => actions.openFile(room.cwd, ref)}
                  />
                ))}
              </div>
            )}
          </div>
        ) : null}

        {tab === "seats" ? (
          <div class="seats">
            {room.members.map(m => (
              <SeatRow key={m.name} m={m} now={now} onOpen={m.latestJobId ? () => actions.openWorker(m.latestJobId!) : undefined} />
            ))}
            <p class="muted small seats-note">Each seat writes its first record before it can read the others, so opening views stay independent.</p>
          </div>
        ) : null}

        {tab === "about" ? (
          <div class="brief">
            {room.goal ? <Markdown text={room.goal} class="brief-text" /> : <p class="muted">No goal recorded.</p>}
            <dl class="kv">
              {[
                ["Intensity", room.intensity],
                ["Working directory", room.cwd],
                ["Opened", `${new Date(room.createdAt).toLocaleString()} (${relativeAge(room.createdAt, now)})`],
                ["Closed", room.closedAt ? new Date(room.closedAt).toLocaleString() : null],
                ["Room", room.roomId]
              ]
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <Fragment key={k}>
                    <dt>{k}</dt>
                    <dd class={k === "Working directory" || k === "Room" ? "mono" : undefined}>{v}</dd>
                  </Fragment>
                ))}
            </dl>
            {open ? (
              <div class="danger-zone">
                <button
                  type="button"
                  class={`btn btn-sm ${confirmClose ? "btn-danger" : "btn-outline"}`}
                  disabled={busy}
                  onClick={() => {
                    if (!confirmClose) return setConfirmClose(true);
                    setConfirmClose(false);
                    void actions.close(room);
                  }}
                >
                  {confirmClose ? "Click again to close" : "Close roundtable"}
                </button>
                <span class="muted small">Seats stop posting. The record stays readable.</span>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {open ? (
        <Composer
          draftKey={`room:${room.roomId}`}
          placeholder={kind === "decision" ? "Record a decision as Chair…" : `Post a ${kind} as Chair…`}
          sendLabel="Post"
          busy={busy}
          focusSignal={focusSignal}
          hint="Posting as Chair. The first line becomes the headline."
          onSend={async text => {
            const ok = await actions.post(room, kind, text, replyTo);
            if (ok) setReplyTo(null);
            return ok;
          }}
          leading={
            <>
              <div class="seg" role="radiogroup" aria-label="Post kind" onKeyDown={e => radioKeys(e, POST_KINDS, kind, setKind)}>
                {POST_KINDS.map(k => (
                  <button key={k} type="button" role="radio" class="seg-btn" aria-checked={k === kind} tabIndex={k === kind ? 0 : -1} data-kind={k} onClick={() => setKind(k)}>
                    {KIND_LABEL[k]}
                  </button>
                ))}
              </div>
              {replyTo ? (
                <span class="reply-chip">
                  Replying to #{replyTo}
                  <button type="button" class="icon-btn xs" onClick={() => setReplyTo(null)} aria-label="Cancel reply">
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ) : null}
            </>
          }
        />
      ) : (
        <div class="composer-closed">This roundtable is closed. Its record stays readable here.</div>
      )}
    </div>
  );
}
