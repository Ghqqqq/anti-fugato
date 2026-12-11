# Changelog

## 0.3.1

Several Antigravity clients (the app, an IDE window, the `agy` CLI) each start
their own Anti-Fugato server, and all of them share one data directory. They
now stay out of each other's way.

- **No more false cancellations.** Each job records the server process that
  owns it. A starting server only interrupts jobs whose owning process has
  exited, instead of every running job in the shared directory.
- **Up-to-date views of other clients' workers.** Codex Live, `codex_status`
  and `codex_wait` read workers owned by another process from disk, so their
  progress and results show up instead of a stale copy.
- **Clear refusals.** Answering, steering or cancelling a worker that another
  client drives now says so; cancelling one whose process is gone records it
  as interrupted. Following up on a finished thread works from any client.
- **No lost updates.** Writes to the shared job index and journal take a file
  lock, and worker names stay unique across processes.
- **Host diagnostics.** The server and hook record which fields Antigravity
  sends (MCP client info, tool-call metadata, hook payload fields, Codex Live
  host context) in `${PLUGIN_DATA}/diagnostics/host-metadata.json`: keys, ids
  and short values only, never prompts, tool arguments or the user's text.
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
