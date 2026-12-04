// Everything about the computer the server runs on: the tunnel and its health, keeping the computer
// awake, and the "finder" that lets the app learn a new address.
'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const logTime = require('./logtime');

const MINUTE = 60 * 1000;

module.exports = function createHost({ port, dataDir, env = process.env }) {
  // quick: this server runs a Cloudflare quick tunnel. external: you run your own address (PUBLIC_URL).
  const mode = env.TUNNEL === 'quick' ? 'quick' : env.PUBLIC_URL ? 'external' : 'none';
  const every = Number(env.CHECK_SECONDS || 60) * 1000;
  const minRestart = Number(env.MIN_RESTART_SECONDS || 60) * 1000;
  const control = env.CHECK_CONTROL || 'https://one.one.one.one/cdn-cgi/trace';
  const pattern = new RegExp(env.TUNNEL_PATTERN || 'https://[a-z0-9-]+\\.trycloudflare\\.com');
  const mailbox = String(env.FINDER_MAILBOX || 'https://ntfy.sh').replace(/\/+$/, '');
  const finderFile = path.join(dataDir, 'finder.json');
  const startedAt = new Date().toISOString();

  const tunnel = {
    mode,
    state: mode === 'none' ? 'off' : 'starting',
    url: mode === 'external' ? env.PUBLIC_URL.replace(/\/+$/, '') : '',
    checkedAt: null,
    restarts: 0,
  };
  let child = null;
  let childStarted = 0;
  let failures = 0;
  let quickExits = 0;
  let asked = false;
  let stopping = false;
  let keepsAwake = false;
  let published = 0;
  let recent = [];  // When requests came through the tunnel.
  const helpers = [];

  const log = (text) => console.log(`${logTime()} ${text}`);
  const later = (fn, ms) => setTimeout(fn, ms).unref();

  async function answers(url) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'manual' });
      await res.arrayBuffer();
      return res.ok;
    } catch {
      return false;
    }
  }

  function startTunnel() {
    if (stopping) return;
    Object.assign(tunnel, { state: 'starting', url: '' });
    failures = 0;
    childStarted = Date.now();
    child = spawn(env.CLOUDFLARED || 'cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    child.on('error', (err) => log(`cannot start cloudflared: ${err.message}`));
    let text = '';
    const read = (chunk) => {
      if (tunnel.url) return;
      text = (text + chunk).slice(-4000);
      const found = pattern.exec(text);
      if (!found) return;
      tunnel.url = found[1] || found[0];
      log(`tunnel address: ${tunnel.url}`);
      published = 0;
      // A new address takes a moment to exist; asking too early can leave a stale "not found" behind.
      later(check, Math.min(every, 20000));
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('close', () => {
      if (stopping) return;
      Object.assign(tunnel, { state: 'down', url: '' });
      tunnel.restarts += 1;
      // Soon if asked for; otherwise wait longer each time, so a broken setup isn't hammered.
      const delay = asked ? 1000 : Math.min(10 * MINUTE, (every / 6) * 2 ** quickExits++);
      asked = false;
      log(`tunnel stopped; starting again in ${Math.ceil(delay / 1000)}s`);
      later(startTunnel, delay);
    });
  }

  async function check() {
    if (mode === 'none' || stopping) return;
    if (!tunnel.url) {
      // No address after three checks, and never less than 30 seconds: cloudflared is stuck.
      if (mode === 'quick' && child && Date.now() - childStarted > Math.max(3 * every, 30000)) child.kill();
      return;
    }
    const url = tunnel.url;
    const ok = await answers(`${url}/api/health`);
    if (url !== tunnel.url) return;
    tunnel.checkedAt = new Date().toISOString();
    if (ok) {
      failures = 0;
      quickExits = 0;
      tunnel.state = 'up';
      if (Date.now() - published > 4 * 60 * MINUTE) await publish();
      return;
    }
    failures += 1;
    if (failures < 2 && tunnel.state === 'starting') return;
    tunnel.state = 'down';
    // Replace a dead quick tunnel, but not while the internet itself is out: the old one may come back.
    if (mode === 'quick' && failures >= 3 && child && (await answers(control))) {
      log('tunnel does not answer; replacing it');
      child.kill();
    }
  }

  // The finder: the current address, encrypted with a key only this server and the paired app hold,
  // posted to a mailbox with a long random name. Off until turned on from the app.
  function loadFinder() {
    try {
      return JSON.parse(fs.readFileSync(finderFile, 'utf8'));
    } catch {
      return null;
    }
  }

  function finderReply() {
    const finder = loadFinder();
    if (!finder) return { enabled: false };
    return { enabled: true, url: `${mailbox}/${finder.topic}`, key: finder.key };
  }

  async function setFinder(enabled) {
    if (enabled && mode === 'none') {
      throw Object.assign(new Error('this server has no tunnel or public address to report'), { status: 409 });
    }
    if (!enabled) {
      fs.rmSync(finderFile, { force: true });
    } else if (!loadFinder()) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(finderFile, JSON.stringify({
        topic: `sinotify-${crypto.randomBytes(18).toString('hex')}`,
        key: crypto.randomBytes(32).toString('base64'),
      }), { mode: 0o600 });
    }
    published = 0;
    if (enabled) await publish();
    return finderReply();
  }

  function seal(key, value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64');
  }

  async function publish() {
    const finder = loadFinder();
    if (!finder || !tunnel.url) return;
    try {
      const res = await fetch(`${mailbox}/${finder.topic}`, {
        method: 'POST',
        body: seal(finder.key, { url: tunnel.url, at: Date.now() }),
        signal: AbortSignal.timeout(10000),
      });
      await res.arrayBuffer();
      if (!res.ok) return log(`finder: the mailbox answered ${res.status}`);
      published = Date.now();
      log('finder: address posted');
    } catch (err) {
      log(`finder: could not post the address (${err.name})`);
    }
  }

  // Proof that this is the same server, so the app can check a new address before sending its code.
  function hello(nonce) {
    const finder = loadFinder();
    if (!finder || !/^[A-Za-z0-9-]{16,64}$/.test(nonce)) return null;
    return crypto.createHmac('sha256', Buffer.from(finder.key, 'base64')).update(`si-notify-hello|${nonce}`).digest('hex');
  }

  function newAddress() {
    if (mode !== 'quick' || !child) return { status: 409, error: 'this server does not manage a tunnel' };
    if (!loadFinder()) return { status: 409, error: 'turn on the finder first, or the app cannot learn the new address' };
    if (Date.now() - childStarted < minRestart) return { status: 429, error: 'the tunnel only just started' };
    asked = true;
    // Let the reply travel back through the old tunnel first.
    later(() => child.kill(), 1000);
    return { status: 200 };
  }

  function keepAwake() {
    if (env.KEEP_AWAKE !== '1') return;
    const command = process.platform === 'darwin'
      ? ['/usr/bin/caffeinate', ['-i', '-s', '-w', String(process.pid)]]
      : process.platform === 'linux'
        ? ['systemd-inhibit', ['--what=idle:sleep', '--who=si-notify', '--why=SI Notify server', 'sleep', 'infinity']]
        : null;
    if (!command) return log('keeping the computer awake is not supported here; set it in the power settings');
    const helper = spawn(...command, { stdio: 'ignore' });
    keepsAwake = true;
    helper.on('error', () => { keepsAwake = false; });
    helper.on('exit', () => { keepsAwake = false; });
    helpers.push(helper);
  }

  const lastMinute = () => (recent = recent.filter((at) => at > Date.now() - MINUTE));

  // A request that reached us through the tunnel. The server's own health checks aren't counted.
  function countRequest() {
    lastMinute().push(Date.now());
    if (recent.length > 1000) recent.shift();
  }

  function start() {
    keepAwake();
    if (mode === 'quick') startTunnel();
    if (mode !== 'none') {
      setInterval(check, every).unref();
      if (mode === 'external') later(check, 1000);
    }
  }

  function stop() {
    stopping = true;
    for (const p of [child, ...helpers]) if (p) p.kill();
  }

  return {
    start,
    stop,
    countRequest,
    hello,
    newAddress,
    setFinder,
    finderReply,
    status: () => ({
      name: os.hostname().replace(/\.local$/, ''),
      startedAt,
      keepsAwake,
      tunnel: { ...tunnel, perMinute: lastMinute().length },
      finder: { enabled: loadFinder() !== null, available: mode !== 'none' },
    }),
  };
};
