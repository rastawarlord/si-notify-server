# Changelog (server)

## 2026-12-03

- Web push server with pairing, message list, acknowledge, and `scripts/notify.sh`.
- Renamed to super-intelligent-push-server with tool-neutral wording. The secrets file is now `~/.config/secrets/super-intelligent-push.json`.
- The web app shows the name **SI Push**.
- Connections: `source` and `status` on `/api/notify`, new `POST /api/status`, `connections` in `/api/messages`, new `scripts/status.sh`.
- Native app design notes in `docs/apple-app-design.md`.

Not yet built: reporting from other computers, per-computer keys, replies from the phone.
