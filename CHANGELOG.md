# Changelog (server)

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
- `sender/si_push.py`: connects AI assistants, agents and scripts (hooks for Claude Code and Gemini CLI, Codex `notify`, an MCP server, a command wrapper, a plain `send`), for macOS, Windows and Linux. With tests.
- `/api/notify` and `/api/status` also accept `Authorization: Bearer`, web forms and plain text; `message` or `text` work for `body`.
- `docs/chatgpt-action.yaml`: Action schema for a custom GPT (not yet tried in ChatGPT).
- Request log: time, address, method, path and result for each request. No codes, tokens or message text.
- Messages and connections record `secure: false` when the sender reached the server over plain http from another machine.
- Fixed: a JSON body of `null` caused a server error, and a list was accepted as a message. Both now get a 400.
- Fixed: a blank title produced an empty message. It now reads "Task finished".
- Optional home network access: `npm run start:lan` listens on the network over plain http, for private addresses only.
- Web push server with pairing, message list, acknowledge, and `scripts/notify.sh`.
- Renamed to super-intelligent-push-server with tool-neutral wording. The secrets file is now `~/.config/secrets/super-intelligent-push.json`.
- The web app shows the name **SI Push**.
- Connections: `source` and `status` on `/api/notify`, new `POST /api/status`, `connections` in `/api/messages`, new `scripts/status.sh`.
- Native app design notes in `docs/apple-app-design.md`.

Not yet built: reporting from other computers, per-computer keys, replies from the phone.
