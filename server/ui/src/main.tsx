// Fugato Live: the Anti-Fugato side pane for Antigravity.
import { render } from "preact";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { app, applyHostContext, callAction, openFile, pollState, reportHostContext } from "./bridge";
import { splitChairPost } from "./format";
import { Journal } from "./journal";
import { Overview, Summary } from "./list";
import { RoomDetail, type RoomActions } from "./room";
import { scopeLive, type ScopeMode } from "./scope";
import type { LiveJob, LiveRoom, LiveState, Selection } from "./types";
import { Empty, Icon } from "./ui";
import { WorkerDetail, type WorkerActions } from "./worker";

const WIDE_MIN = 720;
const POLL_ACTIVE_MS = 1600;
const POLL_IDLE_MS = 4000;
const SCOPE_KEY = "anti-fugato.scope";

type Toast = { id: number; text: string; tone: "info" | "ok" | "error" };

function isBusyState(s: LiveState | null) {
  if (!s) return false;
  return s.jobs.some(j => j.status === "running" || j.status === "queued" || j.status === "needs_answer") || (s.rooms || []).some(r => r.status === "open");
}

function pickDefault(s: LiveState): Selection {
  const waiting = s.jobs.find(j => j.status === "needs_answer");
  if (waiting) return { kind: "job", id: waiting.id };
  const running = s.jobs.find(j => j.status === "running" || j.status === "queued");
  if (running) return { kind: "job", id: running.id };
  const room = (s.rooms || []).find(r => r.status === "open") || (s.rooms || [])[0];
  if (room) return { kind: "room", id: room.roomId };
  if (s.jobs[0]) return { kind: "job", id: s.jobs[0].id };
  return { kind: "none" };
}

function Root() {
  const [live, setLive] = useState<LiveState | null>(null);
  const [mode, setMode] = useState<ScopeMode>(() => {
    try {
      return localStorage.getItem(SCOPE_KEY) === "all" ? "all" : "conversation";
    } catch {
      return "conversation";
    }
  });
  const scope = useMemo(() => live && scopeLive(live, mode), [live, mode]);
  const view = scope?.view ?? null;
  const scopedRoot = scope?.mode === "conversation" ? view?.viewer?.rootConversationId : null;
  const previousRoot = useRef(scopedRoot);
  const [conn, setConn] = useState<"connecting" | "ok" | "lost" | "failed">("connecting");
  const [selection, setSelection] = useState<Selection>({ kind: "none" });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [now, setNow] = useState(Date.now());
  const [wide, setWide] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const failures = useRef(0);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveRef = useRef<LiveState | null>(null);
  const polling = useRef<Promise<void> | null>(null);
  const pollAgain = useRef(false);
  const unmounted = useRef(false);
  const busyRef = useRef(false);

  const changeScope = useCallback((next: ScopeMode) => {
    setMode(next);
    try {
      localStorage.setItem(SCOPE_KEY, next);
    } catch {}
  }, []);

  const applyFocus = useCallback((state: LiveState) => {
    if (!state.focusRoomId && !state.focusJobId) return;
    const target = state.rooms?.find(room => room.roomId === state.focusRoomId) ?? state.jobs.find(job => job.id === state.focusJobId);
    if (!target) return;
    if (!scopeLive(state, "conversation").isHere(target)) changeScope("all");
    setSelection("roomId" in target ? { kind: "room", id: target.roomId } : { kind: "job", id: target.id });
  }, [changeScope]);

  const accept = useCallback((s: LiveState) => {
    liveRef.current = s;
    setLive(s);
    setNow(Date.now());
  }, []);

  // One poll at a time and exactly one pending timer. A request made while a poll
  // is in flight runs right after it, so callers always see fresh state.
  const poll = useCallback((): Promise<void> => {
    if (polling.current) {
      pollAgain.current = true;
      return polling.current;
    }
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = null;
    const run = (async () => {
      try {
        const s = await pollState();
        if (s && !unmounted.current) {
          accept(s);
          failures.current = 0;
          setConn("ok");
        }
      } catch {
        failures.current += 1;
        if (failures.current >= 3 && !unmounted.current) setConn("lost");
      }
    })();
    polling.current = run.finally(() => {
      polling.current = null;
      if (unmounted.current) return;
      if (pollAgain.current) {
        pollAgain.current = false;
        void poll();
        return;
      }
      if (pollTimer.current) clearTimeout(pollTimer.current);
      const delay = failures.current >= 3 ? 5000 : isBusyState(liveRef.current) ? POLL_ACTIVE_MS : POLL_IDLE_MS;
      pollTimer.current = setTimeout(() => void poll(), delay);
    });
    return polling.current;
  }, [accept]);

  // Connect once.
  useEffect(() => {
    app.ontoolresult = result => {
      const sc = (result as { structuredContent?: LiveState })?.structuredContent;
      if (sc && Array.isArray(sc.jobs)) {
        accept(sc);
        applyFocus(sc);
      }
    };
    app.onhostcontextchanged = ctx => applyHostContext(ctx);
    void (async () => {
      try {
        await app.connect();
        applyHostContext(app.getHostContext());
        reportHostContext();
        await poll();
      } catch {
        // The host never answered ui/initialize; polling cannot work without it.
        setConn("failed");
      }
    })();
    return () => {
      unmounted.current = true;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, []);

  // Keep relative times fresh while something is live.
  useEffect(() => {
    if (!isBusyState(live)) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live && isBusyState(live)]);

  // Wide panes get a persistent list beside the detail.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => setWide(entries[0].contentRect.width >= WIDE_MIN));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // In a wide pane, always show something on the right.
  useLayoutEffect(() => {
    if (!live || !view) return;
    const scopeChanged = previousRoot.current !== scopedRoot;
    previousRoot.current = scopedRoot;
    const source = scopeChanged ? view : live;
    if (selection.kind === "journal") return;
    if (selection.kind === "job" && source.jobs.some(job => job.id === selection.id)) return;
    if (selection.kind === "room" && source.rooms?.some(room => room.roomId === selection.id)) return;
    if (wide && (view.jobs.length || view.rooms?.length)) setSelection(pickDefault(view));
    else if (selection.kind !== "none") setSelection({ kind: "none" });
  }, [wide, live, view, scopedRoot, selection]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.tone === "error" ? 6000 : 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const notify = (text: string, tone: Toast["tone"] = "info") => setToast({ id: Date.now(), text, tone });

  const back = () => setSelection({ kind: "none" });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || wide) return;
      const t = e.target as HTMLElement;
      if (t?.tagName === "TEXTAREA" && (t as HTMLTextAreaElement).value) return;
      if (selection.kind !== "none") {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection.kind, wide]);

  // busyRef blocks a second submit in the same tick; controls stay disabled until
  // the follow-up poll has replaced the state the action was based on.
  const run = async (pending: string, done: string, fn: () => Promise<void>): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    notify(pending);
    try {
      await fn();
      notify(done, "ok");
      // Wait for a poll that started after the action, not one already in flight.
      await poll();
      while (polling.current) await polling.current;
      return true;
    } catch (err) {
      notify((err as Error)?.message || "Something went wrong", "error");
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const openFileAction = (cwd: string | null | undefined, path: string) => {
    void openFile(cwd, path).then(result => {
      if (result === "not-a-path") notify(`“${path}” isn't a file path.`, "error");
      if (result === "failed") notify("The host couldn't open that file.", "error");
    });
  };

  const workerActions: WorkerActions = {
    answer: (job, questionId, answer) =>
      run("Sending answer…", `${job.workerName} resumed with your answer`, () => callAction("app_answer_question", { jobId: job.id, questionId, answer })),
    steer: (job, message) => run("Steering…", `${job.backend === "claude" || job.backend === "antigravity" ? "Steering queued for" : "Steer sent to"} ${job.workerName}`, () => callAction("app_steer_worker", { jobId: job.id, message })),
    followUp: (job, prompt) => run("Sending follow-up…", `${job.workerName} is working on your follow-up`, () => callAction("app_continue_worker", { jobId: job.id, prompt })),
    stop: job => run("Stopping…", `${job.workerName} stopped`, () => callAction("app_cancel_worker", { jobId: job.id })),
    openFile: openFileAction,
    openRoom: roomId => setSelection({ kind: "room", id: roomId }),
    copy: (text, what) => {
      if (!navigator.clipboard?.writeText) return notify("Copy isn't available here.", "error");
      void navigator.clipboard.writeText(text).then(
        () => notify(`${what} copied`, "ok"),
        () => notify("Copy isn't available here.", "error")
      );
    }
  };

  const roomActions: RoomActions = {
    post: (room, kind, text, replyTo) => {
      // The old pane had a separate title field; now the first line of a multi-line post is the title.
      const { title, body } = splitChairPost(text);
      if (body.length > 4000) {
        notify(`Posts are limited to 4,000 characters (this one has ${body.length}).`, "error");
        return Promise.resolve(false);
      }
      return run("Posting…", kind === "decision" ? "Decision recorded" : "Posted as Chair", () =>
        callAction("app_forum_post", { roomId: room.roomId, kind, body, ...(title ? { title } : {}), ...(replyTo ? { replyTo } : {}) })
      );
    },
    close: room => run("Closing roundtable…", "Roundtable closed", () => callAction("app_forum_close", { roomId: room.roomId })),
    openWorker: jobId => setSelection({ kind: "job", id: jobId }),
    openFile: openFileAction
  };

  const job: LiveJob | null = selection.kind === "job" ? live?.jobs.find(j => j.id === selection.id) || null : null;
  const room: LiveRoom | null =
    selection.kind === "room" ? (live?.rooms || []).find(r => r.roomId === selection.id) || null : job?.roundtable ? (live?.rooms || []).find(r => r.roomId === job.roundtable!.roomId) || null : null;

  const showDetail = selection.kind !== "none";
  const onBack = wide ? undefined : back;

  let detail = null;
  if (selection.kind === "job" && job) {
    detail = <WorkerDetail key={job.id} job={job} room={room} now={now} busy={busy} actions={workerActions} onBack={onBack} />;
  } else if (selection.kind === "room" && room) {
    detail = <RoomDetail key={room.roomId} room={room} now={now} busy={busy} actions={roomActions} onBack={onBack} />;
  } else if (selection.kind === "journal") {
    detail = <Journal entries={view?.journal || []} jobs={view?.jobs || []} now={now} onBack={onBack} onOpenWorker={id => setSelection({ kind: "job", id })} />;
  }

  const waiting = scope && (scope.elsewhereWaiting > 0 || scope.view.jobs.some(job => job.status === "needs_answer"));
  const journalOn = selection.kind === "journal";

  return (
    <div class="app" ref={rootRef} data-layout={wide ? "wide" : "narrow"} data-view={showDetail ? "detail" : "list"}>
      <header class="topbar">
        <div class="brand">
          <span class="brand-name">Fugato Live</span>
          <span class="brand-sub" data-state={waiting ? "waiting" : isBusyState(view) ? "live" : "idle"}>
            {conn === "connecting" ? "Connecting…" : <Summary live={view} elsewhere={scope?.mode === "conversation" ? scope.elsewhereWaiting : 0} />}
          </span>
        </div>
        <div class="topbar-actions">
          <button
            type="button"
            class="icon-btn"
            aria-pressed={journalOn}
            title="Journal"
            aria-label="Journal"
            onClick={() => setSelection(journalOn ? (wide && view ? pickDefault(view) : { kind: "none" }) : { kind: "journal" })}
          >
            <Icon name="journal" />
          </button>
          <button type="button" class="icon-btn" title="Refresh" aria-label="Refresh" onClick={() => void poll()}>
            <Icon name="refresh" />
          </button>
        </div>
      </header>

      {conn === "lost" ? (
        <div class="banner" role="status">
          Lost contact with the anti-fugato server. Retrying…
        </div>
      ) : conn === "failed" ? (
        <div class="banner" role="status">
          Couldn't connect to the host. Close and reopen Fugato Live.
        </div>
      ) : null}

      <div class="body">
        {wide || !showDetail ? (
          <aside class="sidebar">
            {scope ? (
              <Overview scope={scope} onScope={changeScope} selection={selection} now={now} onSelect={setSelection} />
            ) : (
              <div class="loading" aria-busy="true">
                <span class="skeleton" />
                <span class="skeleton" />
                <span class="skeleton short" />
              </div>
            )}
          </aside>
        ) : null}
        {showDetail || wide ? (
          <main class="detail">{detail || (wide && live ? <Empty title="Nothing selected">Pick a worker or roundtable on the left.</Empty> : null)}</main>
        ) : null}
      </div>

      <div class="toast-region" aria-live="polite">
        {toast ? (
          <div key={toast.id} class="toast" data-tone={toast.tone}>
            {toast.tone === "ok" ? <Icon name="check" size={13} /> : toast.tone === "error" ? <Icon name="x" size={13} /> : <span class="spinner" />}
            {toast.text}
          </div>
        ) : null}
      </div>
    </div>
  );
}

render(<Root />, document.getElementById("root")!);
