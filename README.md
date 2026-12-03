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
