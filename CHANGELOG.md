# Changelog

## 0.4.1

- **Workers are animals.** Fugato Live shows each worker as the animal of its assistant, the same as in Herdr Link and in Fugato's own pane: the dog is Claude, the sheep Codex, the owl Gemini. It walks while it works, sits with a “!” when it waits for you and lies down when it is done. The drawings are a copy of Herdr Link's `assets/scene.json` (`server/ui/sync-animals.mjs`).
- Without colours from the host the pane uses the night and the morning of the same pasture.
- New README, banner and logo, shared with Fugato, Codex Fugato and Herdr Link.

## 0.4.0

- Run Claude Code through a restricted print stream. Continue exact sessions, answer questions, review permission requests and track steering receipts.
- Add Claude to native relays, reviews, role routing, Live, mixed roundtables and the shared Herdr Link job format.
- Add Ultra, per-conversation workflow preferences, independently reviewed candidate selection and run outcomes.

## 0.3.3

A visual pass over Codex Live.

- **Workers are seals.** Each worker shows its initial in a circle whose ring
  carries its state: a moving arc while it works, an amber ring when it waits
  for you, a small done, failed or stopped badge once it finishes. Roundtables
  use a square tile, so they never read as workers. This replaces the thin
  status circles that looked like radio buttons.
- **Matches the host theme.** Background, text and font come from Antigravity's
  design tokens, and every hover, selection and border shade is mixed from
  them instead of mixing our own greys into the host's colours.
- **Activity reads as a timeline.** Commands, edits and messages sit on one
  rail; the report, a pending question, steers and errors are marked on it in
  their own colour.
- **Calmer details.** The worker header puts the status and elapsed time in one
  pill. Roundtable posts lead with their kind as a coloured word instead of a
  filled badge. Filter chips wrap instead of running off the edge. The composer
  is a single row, and its send button no longer turns washed-out blue while it
  is disabled. Stop turns red when it asks for confirmation.
- **The top bar says what waits.** It reads, for example, "1 waiting, 2
  running", and "1 waiting elsewhere" when a worker in another conversation
  needs an answer (this replaces the status dot).
- **Readable at any width and contrast.** Secondary text that the host does
  not define is mixed from its text and background at about 5:1, and faint grey
  is kept for decoration only. The open item in the list gets an accent bar, not
  just a tint. In a narrow pane the status drops below a worker's name instead
  of squeezing it, and the composer's buttons move under the input. Roundtable
  filters and post kinds move with the arrow keys, and reduced motion stops the
  spinning rings.
- **Host theme diagnostics.** The host-context record now keeps the values of
  Antigravity's design tokens (colours and fonts only, behind a strict
  allowlist), so the pane can be tuned to the real theme.

## 0.3.2

Every Antigravity conversation shares one Anti-Fugato server, so until now
Codex Live, the reminders and `codex_status` mixed workers from all of them.
Each conversation now sees its own work.

- **Codex Live opens on this conversation.** A switch at the top of the list
  flips between *This conversation* and *All*. In All, workers and roundtables
  from elsewhere carry an *other chat* tag. If a worker in another conversation
  is waiting for an answer, a hint says so and the status dot still lights up.
  The global pane, which belongs to no conversation, shows everything as before.
- **Reminders reach the right conversation.** The hook reminds only the
  conversation that dispatched a worker (or the top level of that conversation),
  so another conversation can no longer use up a one-time "finished" notice.
- **`codex_status` lists this conversation** by default; `scope: "all"` lists
  every conversation. Looking up one worker by id or name works from anywhere.
- **How it works.** Antigravity sends the calling conversation with every tool
  call. Jobs, roundtables and journal entries record it, keyed by the root
  conversation, so work dispatched by a subagent belongs to the conversation
  that asked for it. Older records without a conversation show under All and
  still get reminders.

Safer ownership across clients, after an independent review of 0.3.1:

- **Cancelling right after a follow-up really cancels.** A turn cancelled
  while it is still starting is not started afterwards, and a start already on
  its way is interrupted as soon as Codex names the turn.
- **No stale writes.** Every save that follows a wait checks that this process
  still owns the same turn, so a late reply can no longer overwrite a newer
  turn started elsewhere. Events from an older turn (for example the
  "interrupted" event of a cancelled turn) are recognised and dropped.
- **One follow-up wins.** If a worker ran another turn while a follow-up was
  being set up, the follow-up is refused with a clear message instead of
  starting a second turn.
- **Sleep-safe.** A server started after the Mac slept for a day no longer
  deletes a sleeping owner's heartbeat and cancels its worker. A heartbeat file
  that briefly cannot be read is not taken as a crash, and a lock held by a
  process that is only frozen is not taken over on wake.
- **Locks.** Claims fail with "busy, try again" instead of running unlocked;
  every retry respects its deadline; two processes reclaiming the same dead lock
  can no longer delete each other's fresh lock; failed writes leave no
  temporary files. If the state lock stays busy while a turn is running, the
  update is written shortly afterwards instead of giving the worker up.
- **Recovery.** The index is repaired from the job files at start-up and once
  a minute, so a crash between the two writes no longer leaves a worker listed
  as running forever. A failure while starting a turn marks it failed.
- **Fixes.** Waiting on a worker whose process has exited no longer returns a
  question nobody can answer. "Report read" and "finished" notices are tied to
  the turn they were about. Cancelling a worker that another client restarted
  in the meantime is refused instead of reporting success.
- **Diagnostics privacy.** Values are kept only for known metadata fields
  (conversation ids, event names, model, paths, locale); every other string is
  reduced to its length, and prompt, argument and message fields are omitted
  entirely.

## 0.3.1

Several Antigravity clients (the app, an IDE window, the `agy` CLI) each start
their own Anti-Fugato server, and all of them share one data directory. They
now stay out of each other's way.

- **No more false cancellations.** Each job records the server process that
  owns it. A starting server only interrupts jobs whose owning process has
  exited, instead of every running job in the shared directory. A stale
  heartbeat from a process that is still running (for example right after the
  Mac wakes from sleep) is waited out before anything is interrupted.
- **Up-to-date views of other clients' workers.** Codex Live, `codex_status`
  and `codex_wait` read workers owned by another process from disk, so their
  progress and results show up instead of a stale copy.
- **Clear refusals.** Answering, steering or cancelling a worker that another
  client drives now says so; cancelling one whose process is gone records it
  as interrupted. Following up on a finished thread works from any client: it
  claims the thread atomically (two follow-ups at once start one turn) and
  resumes it from Codex's saved history when another client ran it last.
- **No lost updates.** The job index, the journal, each job file and each
  roundtable room are updated under a file lock. A lock whose holder crashed is
  reclaimed at once, and a process only ever releases its own lock. Marking a
  report as read never rewrites a newer turn, late Codex events for a turn that
  already ended are ignored, and worker names are checked against the names
  other processes have used.
- **Fixes.** Two workers dispatched at the same moment no longer start a second,
  leaked bridge socket. The hook no longer reminds the agent to answer a worker
  whose server process is gone.
- **Host diagnostics.** The server and hook record which fields Antigravity
  sends (MCP client info, tool-call metadata, hook payload fields, Codex Live
  host context) in `${PLUGIN_DATA}/diagnostics/host-metadata.json`. Only keys,
  identifier-like values (ids, enum names, paths) and numbers are kept; other
  text is reduced to its length, credential-like fields are redacted, and
  prompts, tool arguments and the user's text are never recorded.
  This is groundwork for scoping Codex Live to the current conversation.

## 0.3.0

Codex Live is rebuilt from scratch.

- **List, then detail.** The pane opens on one list ordered by what needs you:
  workers waiting for an answer, running workers with their current command,
  roundtables with their latest decision, then recent results. Wide panes
  (720 px and up) show the list and the selected item side by side.
- **Questions you can answer in one click.** A paused worker's question sits
  at the end of its activity with its suggested answers as buttons (or keys
  `1`–`9`) and an answer box below.
- **Evidence tab.** Each worker has Activity, Evidence and Brief tabs.
  Evidence lists every command with its exit code, every touched file with
  `+/-` counts and an inline diff, token usage, and the final report with Copy.
- **Roundtables.** The latest Chair decision is pinned on top, posts thread
  by reply and filter by kind, long posts fold, and seats show which ones are
  still sealed. The first line of a multi-line Chair post becomes its
  headline (this replaces the separate title field). Closing a room moved to
  its About tab behind a confirm step.
- **Calmer look.** One sans-serif face with monospace only for code, one
  accent colour, status colours only on status. Follows Antigravity's light or
  dark theme and uses host design tokens when provided.
- **Steadier updates.** Polling no longer re-renders the whole pane, so drafts,
  scroll position and expanded rows survive each refresh. One poll runs at a
  time, actions can't be sent twice, and a draft survives the worker changing
  state (running → finished → asking).
- **Fixes.** A finished job no longer shows its report twice; a failed job
  shows its full error once, even when the activity log holds a shortened
  copy; read-only commands that mention `tests` are no longer marked as test
  runs.

Project:

- The server, the `ask_parent` bridge and the pane all report the version in
  `package.json` (the server previously said 0.1.0).
- `npm run preview` builds a standalone page that hosts Codex Live in a mock
  MCP Apps host with fixture states, for UI work without Antigravity or Codex.
- `npm run typecheck`, unit tests for the pane's view logic, and a CI workflow
  on Node 18.18, 22 and 24 that also checks the committed `server/dist`
  bundles match the sources.

## 0.2.0

First public release: Codex workers through `invoke_subagent` and MCP tools,
`ask_parent` questions, mid-turn steering, cross-model roundtables, the
evidence-first report, the run journal and the first Codex Live pane.
