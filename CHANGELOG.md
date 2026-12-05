# Changelog (server)

## 2026-12-04 (message actions in the web page)

Added:
- Select messages by tapping a row, its checkbox, Select all, or a long-press (about half a second).
- An action bar for the selection: Acknowledge, Clear (acknowledged messages to Archive), Pin or Unpin, Archive, Share (falls back to Copy when the share sheet is not available), Copy, and Delete (to Trash, with an Undo for 5 seconds).
- Archive and Trash tabs. Trash shows the days left, with Restore and Delete forever (Delete forever asks first).
- `GET /messageText.js` serves the text format that Share and Copy use.
- Simplified Chinese labels for the new actions. A native speaker should still check them.

Changed:
- Archive delete now moves messages to Trash; before, it removed them.
- The message list and the shared text use one time format function.

Tests:
- Acknowledge, archive, and trash act only on the ids sent.
- Both languages have every action label.
- The shared text format is checked in node with a fixed time zone.

## 2026-12-04

Fixes:
- The message list no longer reads the whole archive and trash each time the app asks for it.
- Updated `web-push` to 4.0.0 (needs Node 20.19 or newer) and the last GitHub checkout step to v7.
- A server test no longer reads the log before its last line is written. Found by the tests on GitHub (Node 20).
- Messages that arrive within the same millisecond keep their order, also after restoring from the archive or trash. Found by the tests on GitHub.
- `npm run unlock` works on Windows. Tests that need a Unix shell are skipped there.

Security (from a review of the code and tests against a throwaway server):
- The caller address header is believed only behind the Cloudflare tunnel; elsewhere it let anyone dodge the lockout.
- After 50 wrong pairing codes from all addresses together, only addresses that signed in before may try. New pairing codes need 8 characters.
- `notify.sh` and `status.sh` no longer put the token on the command line.
- Protective browser headers, including a content security policy.
- Push subscriptions only to known push services, at most 20.
- The sender's temporary status file no longer follows links.
- Found by stress testing: unreadable request addresses and values that cannot become text now get a 400, not a server error with a stack trace.
- Secret scanning, push protection, dependency alerts, private vulnerability reporting and a protected `main` on GitHub.

- Pins: at most 50, kept out of the inbox limit and left by Clear all.
- Archive, kept until deleted (at most 5000): `/api/messages/archive` and `/api/archive...`.
- Muted senders and quiet hours (`/api/mute`, `/api/quiet`). Silenced messages still arrive; errors still push during quiet hours.
- Replies over 1 KB are gzip-compressed.
- Log times use the computer's time zone, with the offset. UTC only with `--utc-logs` / `LOG_UTC=1`.
- Simplified Chinese: the web page, the default message title, and the sender script's sentences.
- A full GitHub pipeline: lint, tests on Linux, macOS and Windows, packaging with checksums, releases from version tags, CodeQL security scan, Dependabot.
- Small tidy-ups asked for by the linter (error causes kept, explicit `check=False` in tests).

## 2026-12-03

- `npm run service:install`: starts the server by itself on macOS (LaunchAgent), Linux (systemd user service) and Windows (task). Linux and Windows are not yet tried on those systems.
- The server can run its own Cloudflare quick tunnel (`TUNNEL=quick`), checks it every minute, replaces a dead one, and keeps the computer awake.
- `/api/messages` reports the computer and tunnel state.
- Address finder, off by default: the current address, encrypted, posted to `ntfy.sh`. New `POST /api/finder`, `POST /api/tunnel/restart` and `GET /api/hello`.
- `/api/messages` reports how many requests came through the tunnel in the last minute.
- Trash: `POST /api/messages/clear` moves all messages, or only the `ids` given, to a trash kept 30 days. New `GET /api/trash`, `POST /api/trash/restore` and `POST /api/trash/delete`.
- The request log leaves out successful health checks.
- `npm test`: 31 tests for the server, helper scripts and sender (`sender/test_server.py`, `sender/test_sender.py`).
- 5 wrong pairing codes from one address block it for 5 hours. `npm run unlock` lifts all blocks.
- `sender/si_notify.py`: connects AI assistants, agents and scripts (hooks for Claude Code and Gemini CLI, Codex `notify`, an MCP server, a command wrapper, a plain `send`), for macOS, Windows and Linux. With tests.
- `/api/notify` and `/api/status` also accept `Authorization: Bearer`, web forms and plain text; `message` or `text` work for `body`.
- `docs/chatgpt-action.yaml`: Action schema for a custom GPT (not yet tried in ChatGPT).
- Request log: time, address, method, path and result for each request. No codes, tokens or message text.
- Messages and connections record `secure: false` when the sender reached the server over plain http from another machine.
- Fixed: a JSON body of `null` caused a server error, and a list was accepted as a message. Both now get a 400.
- Fixed: a blank title produced an empty message. It now reads "Task finished".
- Optional home network access: `npm run start:lan` listens on the network over plain http, for private addresses only.
- Server with Web Push, pairing, message list, acknowledge, and `scripts/notify.sh`.
- Tool-neutral wording. The secrets file is `~/.config/secrets/si-notify.json`.
- Connections: `source` and `status` on `/api/notify`, new `POST /api/status`, `connections` in `/api/messages`, new `scripts/status.sh`.
- Native app design notes in `docs/apple-app-design.md`.

Not yet built: reporting from other computers, per-computer keys, replies from the phone.
