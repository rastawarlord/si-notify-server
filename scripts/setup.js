// One-time setup. Creates ~/.config/secrets/super-intelligent-push.json (mode 600) with:
//   VAPID keys (identify this server to Apple's push service),
//   a notify token (lets a tool or AI agent send a push), and
//   a pairing code you choose (the code your iPhone enters once to subscribe).
// Values are never printed. Run it yourself in a terminal: npm run setup
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const readline = require('node:readline');
const webpush = require('web-push');

const dir = path.join(os.homedir(), '.config', 'secrets');
const file = path.join(dir, 'super-intelligent-push.json');

async function main() {
  if (fs.existsSync(file)) {
    console.log(`${file} already exists. Nothing changed. Delete it first to start over.`);
    return;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => rl.question(q, resolve));
  const pairCode = (await ask('Choose a pairing code (6+ characters, you will type it on your iPhone): ')).trim();
  rl.close();
  if (pairCode.length < 6) {
    console.error('Pairing code must be at least 6 characters. Nothing written.');
    process.exit(1);
  }

  const keys = webpush.generateVAPIDKeys();
  const cfg = {
    vapidPublic: keys.publicKey,
    vapidPrivate: keys.privateKey,
    vapidSubject: 'mailto:push@example.com',
    notifyToken: crypto.randomBytes(32).toString('hex'),
    pairCode,
  };

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  console.log(`Wrote ${file} (mode 600). Values are not printed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
