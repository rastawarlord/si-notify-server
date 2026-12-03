# super-intelligent-push-server

Sends one push notification to your iPhone when a task is finished. Any AI assistant, agent or script can send it. It runs on the Mac now. Later it can become an iOS app on the App Store.

## How it works

- `server.js` runs on `127.0.0.1:8787` (optionally also on your home network, see below) and serves a small page that your iPhone adds to its Home Screen.
- The iPhone subscribes once, using the pairing code you chose. The subscription is stored in `data/subscriptions.json` (gitignored).
- `scripts/notify.sh` sends one push. The sender calls it once, as the last step, only when a task has concluded.
- Secrets (VAPID keys, notify token, pairing code) are in `~/.config/secrets/super-intelligent-push.json`, mode 600. Nothing secret is in the repo.

iPhone only allows push for pages served over HTTPS, and only after the page is added to the Home Screen. A Cloudflare quick tunnel gives the Mac a public HTTPS address without an account.

## One-time setup

```
cd ~/Documents/super-intelligent-push-server
npm run setup                  # type a pairing code when asked; values are not printed
sudo port install cloudflared  # run this yourself in a plain terminal
```

## Run it

Terminal 1:

```
cd ~/Documents/super-intelligent-push-server && npm start
```

Terminal 2:

```
cloudflared tunnel --url http://127.0.0.1:8787
```

Copy the `https://….trycloudflare.com` address it prints.

## Home network access

`npm run start:lan` (instead of `npm start`) also accepts devices on your home network at `http://<Mac address>:8787`. The startup log prints the address. Only private network addresses are accepted.

Senders and messages that arrive this way are marked **Not secure** in the app.

This traffic is **not encrypted**. Anyone who can watch your network can read the pairing code, the notify token and the messages. Don't use it on shared or public Wi-Fi. The iPhone web page still needs the HTTPS tunnel; the native app can use the home network address.

## Pair the iPhone

1. Open the address in Safari.
2. Tap Share, then Add to Home Screen. Open **SI Push** from the new icon.
3. Enter your pairing code and tap **Enable notifications**. Allow notifications.

Quick-tunnel addresses change when `cloudflared` restarts. If that happens, open the new address and pair again.

## Send a notification

```
scripts/notify.sh "Task done" "ctf-sandbox image built and tested"
```

## Connect AI assistants and agents

`sender/si_push.py` (Python 3.8 or newer, nothing to install) works on macOS, Windows and Linux. On the computer that runs the server it needs no setup. On another computer, copy the file there and run it with `setup`, which asks for the server address and the notify token (hidden) and saves them for that computer only.

| Tool | How it reports | Print what to paste | Tried with the real tool |
|---|---|---|---|
| Claude Code | lifecycle hooks | `si_push.py snippet claude-code` | Yes (2.1.336) |
| Apps that accept MCP servers (for example Claude Desktop) | `send_notification` and `set_status` tools | `si_push.py snippet mcp` | Yes, with Claude Code as the client only |
| Gemini CLI | lifecycle hooks | `si_push.py snippet gemini-cli` | No |
| Codex CLI | `notify` program (finished turns only) | `si_push.py snippet codex` | No |
| Custom GPT in ChatGPT | Action over the https tunnel: `docs/chatgpt-action.yaml` | | No |
| Any command line agent or script | `si_push.py run -- COMMAND ...` or `si_push.py send "Title" "Body"` | | Yes |
| Anything that can make a web request | see below | | Yes |

`snippet` only prints. Paste it into the tool's own settings yourself. With MCP the assistant decides when to call the tool, so tell it to (for example "notify me when you're done"). Hooks and `notify` fire by themselves.

Hooks send: an alert when a turn finishes or fails, a green bubble while working and a yellow one while the tool waits for permission (no alert). The message holds the folder name, never your prompt or the reply. A tool's "finished" event fires at the end of every turn, including one that ends by asking you something.

### Web requests

`POST /api/notify` (alert) or `POST /api/status` (bubble only). Send the notify token as `Authorization: Bearer <token>` or `x-notify-token`, never in the address.

- JSON: `{"title": "...", "body": "...", "source": "...", "status": "ok"}` (`message` or `text` also work for `body`)
- Web form: the same names as fields
- Plain text (`content-type: text/plain`): the text is the message; `title`, `source` and `status` go in the query string

There is no email, SMS or MQTT input. Anyone holding the notify token can send, from any computer. To revoke it, run `npm run setup` again and set up each computer again.

Tests: `python3 -m unittest discover sender` (uses a temporary copy of the server and made-up secrets).

## Wrong pairing codes

After 5 wrong pairing codes from one address, the server refuses that address for 5 hours, even with the right code. A right code before the fifth try resets the count. Through the tunnel, each caller is counted by their own address; devices behind one home router share one. To lift all blocks:

```
npm run unlock
```

This slows guessing from one place. Someone with many addresses gets 5 tries from each, so use a long pairing code. Senders use the notify token and are not affected.

## Connection bubbles

Give a sender a name and it gets its own bubble on the app's home screen, created the first time it reports in. Any holder of the notify token can create one.

```
scripts/notify.sh "Build done" "All checks passed" "Build Bot" ok
scripts/status.sh "Build Bot" working     # status only, no notification
```

Statuses: `ok` and `working` show green, `waiting` yellow, `error` red. The app fades a bubble and says Offline when the sender has been quiet too long (set in the app's Settings). Names are limited to 40 characters and the server keeps 50 connections.

## Rules

- Send only when a task has concluded. Not at start, not during the work, and not while waiting for an answer.
- Keep the body to one line. The server truncates it at 300 characters.
- Never print the notify token or the pairing code.

## Later

- Move to a named Cloudflare tunnel with a fixed hostname.
- Wrap the page as an iOS app (for example, Capacitor) for the App Store. That needs an Apple developer account and an Apple push certificate.

See `CHANGELOG.md` for the history of changes.
