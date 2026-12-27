# Herdr Link v2 integration

A job belongs to its host thread. A worker session belongs to one provider. A directory is never a session key.

| Host | Owner supplied by MCP | Data directory |
| --- | --- | --- |
| Antigravity | `antigravity.google/root_conversation_id` or the linked conversation ID | `<agy root>/plugin_data/anti-fugato` |
| Codex | `x-codex-turn-metadata.thread_id` or `threadId` | `<CODEX_HOME>/plugin_data/codex-fugato` |
| Claude Code | Fugato v1 crew index | `<isolated Codex home>/duet/crew` |

The two MCP hosts retain the Anti-Fugato v1 index and job format. The Claude Code reader continues to use its own v1 crew contract. No process writes to another host's index.

1. Read `index.json` with `version=1`. Match both the active conversation root and the first entry of `conversationRoots` when present. Read the matching `jobs/<id>.json`. Validate the ID, owner, host and version again on every detail request. Ignore unsupported providers and records. Jobs without host and backend are legacy Anti-Fugato Codex jobs only.
2. Map `backend` values `codex`, `claude` and `antigravity` to the wire values `codex`, `claude` and `gemini`. Use `actualModel` when available. Preserve the worker ID across continuations. `round` follows `turnCount`. For transferred jobs project only the current owner's turn. Never infer ownership from cwd.
3. Project queued and running to running, needs_answer to waiting, completed to done, cancelled to stopped and failed to failed. Use `instances/<instanceId>.json` to detect owner death. A stale heartbeat alone can indicate sleep. Respect the existing grace interval.
4. Derive `crew` from the public title, latest visible activity, question, outcome and token counters. `journal.json` adds the current goal, criteria, workflow, closing status and verdicts recorded after the worker finished. The desktop and phone consume the same bounded snapshot.
5. `crew.detail` includes at most 120 readable log rows, the result summary, touched paths and command counts. Do not send raw job records, prompts, control frames, credentials, internal instructions, raw tool responses or hidden reasoning. Keep the answer path in the owning host.
6. Ignore child session IDs in resumable history only for their own provider. A session switch invalidates the old reader and detail binding.

Run `HERDR_LINK_ROOT=/path/to/herdr-link node --test tests/host.test.mjs` after building. These tests launch the bundled MCP process for each host, exercise the bridge, and query the actual Python reader at the waiting and accepted phases. Optional `FUGATO_TEST_FRAMES` points to an existing output directory for synthetic iOS decoder fixtures.
