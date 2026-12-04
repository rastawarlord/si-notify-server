// super-intelligent-push-server: sends a Web Push to subscribed iPhones when a task or AI agent run is finished.
// Listens on 127.0.0.1 unless started with LAN=1, which also accepts devices on the home network over
// plain http. The public HTTPS address comes from a tunnel (see README).
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const webpush = require('web-push');
const createHost = require('./host');

const SECRETS = path.join(os.homedir(), '.config', 'secrets', 'super-intelligent-push.json');
const SUBS_FILE = path.join(__dirname, 'data', 'subscriptions.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const LAN = process.env.LAN === '1';
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
const MAX_BODY = 64 * 1024;

const cfg = loadConfig();
const host = createHost({ port: PORT, dataDir: path.join(__dirname, 'data') });
webpush.setVapidDetails(cfg.vapidSubject, cfg.vapidPublic, cfg.vapidPrivate);

function loadConfig() {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(SECRETS, 'utf8'));
  } catch (err) {
    console.error(`Cannot read ${SECRETS}. Run: npm run setup`);
    process.exit(1);
  }
  for (const key of ['vapidPublic', 'vapidPrivate', 'vapidSubject', 'notifyToken', 'pairCode']) {
    if (!raw[key]) {
      console.error(`${SECRETS} is missing "${key}". Run: npm run setup`);
      process.exit(1);
    }
  }
  return raw;
}

function loadSubs() {
  try {
    return JSON.parse(fs.readFileSync(SUBS_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function saveSubs(subs) {
  fs.mkdirSync(path.dirname(SUBS_FILE), { recursive: true });
  fs.writeFileSync(SUBS_FILE, JSON.stringify(subs, null, 2), { mode: 0o600 });
}

const MSGS_FILE = path.join(__dirname, 'data', 'messages.json');
const MAX_MSGS = 200;

function loadMsgs() {
  try {
    return JSON.parse(fs.readFileSync(MSGS_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function saveMsgs(msgs) {
  fs.mkdirSync(path.dirname(MSGS_FILE), { recursive: true });
  fs.writeFileSync(MSGS_FILE, JSON.stringify(msgs.slice(-MAX_MSGS), null, 2), { mode: 0o600 });
}

// Deleted messages wait in the trash for TRASH_DAYS, then are gone for good.
const TRASH_FILE = path.join(__dirname, 'data', 'trash.json');
const TRASH_DAYS = 30;
const MAX_TRASH = 5000;

function saveTrash(trash) {
  fs.mkdirSync(path.dirname(TRASH_FILE), { recursive: true });
  fs.writeFileSync(TRASH_FILE, JSON.stringify(trash.slice(-MAX_TRASH), null, 2), { mode: 0o600 });
}

// Reading the trash also drops what has expired.
function loadTrash() {
  let all;
  try {
    all = JSON.parse(fs.readFileSync(TRASH_FILE, 'utf8'));
  } catch {
    return [];
  }
  const oldest = Date.now() - TRASH_DAYS * 24 * 60 * 60 * 1000;
  const kept = all.filter((m) => Date.parse(m.deletedAt) > oldest);
  if (kept.length !== all.length) saveTrash(kept);
  return kept;
}

// AI tools and scripts that have reported in, one entry per name.
const CONNS_FILE = path.join(__dirname, 'data', 'connections.json');
const MAX_CONNS = 50;
const STATUSES = ['ok', 'working', 'waiting', 'error'];

function loadConns() {
  try {
    return JSON.parse(fs.readFileSync(CONNS_FILE, 'utf8'));
  } catch {
    return [];
  }
}

// Reads the optional sender name and status. Throws on a status we don't know.
function readSender(body) {
  const source = String(body.source || '').trim().slice(0, 40);
  const status = String(body.status || 'ok');
  if (!STATUSES.includes(status)) {
    throw Object.assign(new Error(`status must be one of: ${STATUSES.join(', ')}`), { status: 400 });
  }
  return { source, status };
}

// Records that a sender was heard from. A new name creates a new connection.
function touchConn(name, status, secure) {
  const conns = loadConns();
  const entry = { name, status, lastSeen: new Date().toISOString(), secure };
  const i = conns.findIndex((c) => c.name === name);
  if (i >= 0) conns[i] = entry;
  else conns.push(entry);
  // Over the limit, drop the ones heard from longest ago.
  while (conns.length > MAX_CONNS) {
    const oldest = conns.reduce((a, b) => (a.lastSeen <= b.lastSeen ? a : b));
    conns.splice(conns.indexOf(oldest), 1);
  }
  fs.mkdirSync(path.dirname(CONNS_FILE), { recursive: true });
  fs.writeFileSync(CONNS_FILE, JSON.stringify(conns, null, 2), { mode: 0o600 });
}

// This Mac and private (home network) addresses only, even if the Mac gets a public one.
function isLocalPeer(address) {
  const ip = String(address || '').replace(/^::ffff:/, '');
  return ip === '::1' || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

// A request from another machine arrived here as plain http. Loopback is this Mac or the https tunnel.
function isSecureRequest(req) {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return ip === '::1' || ip.startsWith('127.') || lanAddresses().includes(ip);
}

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((n) => n.family === 'IPv4' && !n.internal && isLocalPeer(n.address))
    .map((n) => n.address);
}

function unackedCount(msgs) {
  return msgs.filter((m) => !m.acked).length;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        // Reject, but keep draining so the 413 response can still be sent.
        if (size - c.length <= MAX_BODY) reject(Object.assign(new Error('body too large'), { status: 413 }));
        chunks.length = 0;
      } else {
        chunks.push(c);
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  return parseJson(await readRaw(req));
}

function parseJson(text) {
  let value;
  try {
    value = JSON.parse(text || '{}');
  } catch {
    throw Object.assign(new Error('invalid JSON'), { status: 400 });
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('body must be a JSON object'), { status: 400 });
  }
  return value;
}

// What senders may post: JSON, a web form, or plain text (the message; title, source and status in the
// query string). Anything else is read as JSON.
async function readSenderBody(req) {
  const text = await readRaw(req);
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  // curl -d labels everything as a form, so JSON and bare text sent that way still work.
  if (type === 'application/x-www-form-urlencoded' && !text.trimStart().startsWith('{')) {
    const form = Object.fromEntries(new URLSearchParams(text));
    const named = ['title', 'body', 'message', 'text', 'source', 'status'].some((key) => key in form);
    return named ? form : { body: text };
  }
  if (type === 'text/plain') {
    const query = new URL(req.url, 'http://localhost').searchParams;
    return { ...Object.fromEntries(query), body: text };
  }
  return parseJson(text);
}

// The notify token, in either header. Never in the address, where it would end up in logs.
function hasNotifyToken(req) {
  const bearer = /^Bearer +(.+)$/i.exec(req.headers.authorization || '');
  return safeEqual(req.headers['x-notify-token'] || (bearer && bearer[1]), cfg.notifyToken);
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function serveFile(res, file, type) {
  fs.readFile(path.join(PUBLIC_DIR, file), (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(data);
  });
}

async function handleSubscribe(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return;
  const sub = body.subscription;
  if (!sub || typeof sub.endpoint !== 'string' || !sub.endpoint.startsWith('https://') || !sub.keys) {
    return sendJson(res, 400, { ok: false, error: 'invalid subscription' });
  }
  const subs = loadSubs().filter((s) => s.endpoint !== sub.endpoint);
  subs.push(sub);
  saveSubs(subs);
  sendJson(res, 200, { ok: true, subscriptions: subs.length });
}

// Wrong pairing codes: after MAX_TRIES from one address, that address waits LOCK_MS, right code or not.
// Kept in a file so a restart doesn't clear it. `npm run unlock` does.
const LOCKS_FILE = path.join(__dirname, 'data', 'lockouts.json');
const MAX_TRIES = 5;
const LOCK_MS = 5 * 60 * 60 * 1000;
const MAX_LOCK_ENTRIES = 1000;

// Who is asking. The tunnel connects from this Mac and names the real caller in cf-connecting-ip;
// that header is believed only on connections from this Mac. IPv6 callers are counted by /64 network.
function clientKey(req) {
  let ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const forwarded = String(req.headers['cf-connecting-ip'] || '');
  if ((ip === '::1' || ip.startsWith('127.')) && net.isIP(forwarded)) ip = forwarded.replace(/^::ffff:/i, '');
  if (!net.isIPv6(ip)) return ip;
  const [head, tail] = ip.toLowerCase().split('::').map((half) => half.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

// Entries older than the wait are forgotten.
function loadLocks() {
  try {
    const all = JSON.parse(fs.readFileSync(LOCKS_FILE, 'utf8'));
    return Object.fromEntries(Object.entries(all).filter(([, e]) => Date.now() - e.last < LOCK_MS));
  } catch {
    return {};
  }
}

function saveLocks(locks) {
  const newest = Object.entries(locks).sort(([, a], [, b]) => b.last - a.last).slice(0, MAX_LOCK_ENTRIES);
  fs.mkdirSync(path.dirname(LOCKS_FILE), { recursive: true });
  fs.writeFileSync(LOCKS_FILE, JSON.stringify(Object.fromEntries(newest), null, 2), { mode: 0o600 });
}

// True if the code is right and the caller may use it. Otherwise answers the request.
// Everything here is synchronous, so requests sent at the same moment can't get extra tries.
function checkPairCode(req, res, code) {
  const key = clientKey(req);
  const locks = loadLocks();
  const entry = locks[key];
  const refuse = (status, error) => {
    sendJson(res, status, { ok: false, error });
    return false;
  };
  const wait = (since) => {
    const seconds = Math.max(1, Math.ceil((since + LOCK_MS - Date.now()) / 1000));
    res.setHeader('retry-after', String(seconds));
    return refuse(429, `too many wrong pairing codes; try again in ${Math.ceil(seconds / 60)} minutes`);
  };
  if (entry && entry.fails >= MAX_TRIES) return wait(entry.last);
  if (!code) return refuse(403, 'wrong pairing code');
  if (safeEqual(code, cfg.pairCode)) {
    if (entry) {
      delete locks[key];
      saveLocks(locks);
    }
    return true;
  }
  const fails = (entry ? entry.fails : 0) + 1;
  locks[key] = { fails, last: Date.now() };
  saveLocks(locks);
  if (fails < MAX_TRIES) return refuse(403, `wrong pairing code; ${MAX_TRIES - fails} tries left`);
  console.log(`${new Date().toISOString()} ${key} blocked after ${MAX_TRIES} wrong pairing codes`);
  return wait(locks[key].last);
}

async function handleMessagesList(req, res) {
  if (!checkPairCode(req, res, req.headers['x-pair-code'])) return;
  const msgs = loadMsgs().slice().reverse();
  sendJson(res, 200, { ok: true, unacked: unackedCount(msgs), messages: msgs, connections: loadConns(), server: host.status(),
    trash: loadTrash().length });
}

async function handleMessagesAck(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return;
  const ids = new Set(Array.isArray(body.ids) ? body.ids.map(String) : []);
  const msgs = loadMsgs();
  for (const m of msgs) {
    if (body.all || ids.has(m.id)) m.acked = true;
  }
  saveMsgs(msgs);
  sendJson(res, 200, { ok: true, unacked: unackedCount(msgs) });
}

async function handleNotify(req, res) {
  if (!hasNotifyToken(req)) return sendJson(res, 403, { ok: false, error: 'bad token' });
  const body = await readSenderBody(req);
  const { source, status } = readSender(body);
  const secure = isSecureRequest(req);
  if (source) touchConn(source, status, secure);
  const msgs = loadMsgs();
  const message = {
    id: crypto.randomUUID(),
    title: String(body.title || '').trim().slice(0, 120) || 'Task finished',
    body: String(body.body || body.message || body.text || '').trim().slice(0, 1000),
    createdAt: new Date().toISOString(),
    acked: false,
    secure,
    ...(source ? { source } : {}),
  };
  msgs.push(message);
  saveMsgs(msgs);

  const payload = JSON.stringify({
    id: message.id,
    title: message.title,
    body: message.body.slice(0, 300),
    unacked: unackedCount(msgs),
    url: '/',
  });

  const subs = loadSubs();
  let sent = 0;
  let removed = 0;
  const keep = [];
  for (const sub of subs) {
    try {
      await webpush.sendNotification(sub, payload, { TTL: 3600, urgency: 'normal' });
      sent += 1;
      keep.push(sub);
    } catch (err) {
      // 404 or 410 means the subscription is gone (for example, the app was removed). Drop it.
      if (err.statusCode === 404 || err.statusCode === 410) {
        removed += 1;
      } else {
        keep.push(sub);
        console.error('push failed:', err.statusCode || err.message);
      }
    }
  }
  if (removed) saveSubs(keep);
  sendJson(res, 200, { ok: sent > 0 || subs.length === 0, sent, removed, subscriptions: keep.length });
}

// Updates a connection's status without sending a notification.
async function handleStatus(req, res) {
  if (!hasNotifyToken(req)) return sendJson(res, 403, { ok: false, error: 'bad token' });
  const { source, status } = readSender(await readSenderBody(req));
  if (!source) return sendJson(res, 400, { ok: false, error: 'source is required' });
  touchConn(source, status, isSecureRequest(req));
  sendJson(res, 200, { ok: true });
}

// Moves messages to the trash. Connections stay.
async function handleMessagesClear(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return;
  // With ids, only those go: a message that arrived after the user was asked stays.
  const ids = Array.isArray(body.ids) ? new Set(body.ids) : null;
  const msgs = loadMsgs();
  const gone = msgs.filter((m) => !ids || ids.has(m.id));
  const left = msgs.filter((m) => ids && !ids.has(m.id));
  const deletedAt = new Date().toISOString();
  // The trash is written first: if anything fails, a message is doubled rather than lost.
  saveTrash([...loadTrash(), ...gone.map((m) => ({ ...m, deletedAt }))]);
  saveMsgs(left);
  sendJson(res, 200, { ok: true, unacked: unackedCount(left), trashed: gone.length });
}

async function handleTrashList(req, res) {
  if (!checkPairCode(req, res, req.headers['x-pair-code'])) return;
  sendJson(res, 200, { ok: true, keepDays: TRASH_DAYS, messages: loadTrash().reverse() });
}

// Restore and delete forever both name their messages, so nothing unseen is touched.
async function readTrashChoice(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return null;
  if (!Array.isArray(body.ids)) {
    sendJson(res, 400, { ok: false, error: 'ids is required' });
    return null;
  }
  return new Set(body.ids);
}

async function handleTrashRestore(req, res) {
  const ids = await readTrashChoice(req, res);
  if (!ids) return;
  const msgs = loadMsgs();
  const trash = loadTrash();
  const chosen = trash.filter((m) => ids.has(m.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // The inbox holds MAX_MSGS. What doesn't fit stays in the trash; restoring never pushes a message out.
  const back = chosen.slice(0, Math.max(0, MAX_MSGS - msgs.length));
  const restored = new Set(back.map((m) => m.id));
  const inbox = [...msgs.filter((m) => !restored.has(m.id)), ...back.map(({ deletedAt, ...m }) => m)];
  saveMsgs(inbox.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  saveTrash(trash.filter((m) => !restored.has(m.id)));
  sendJson(res, 200, { ok: true, restored: back.length, kept: chosen.length - back.length });
}

async function handleTrashDelete(req, res) {
  const ids = await readTrashChoice(req, res);
  if (!ids) return;
  const trash = loadTrash();
  const left = trash.filter((m) => !ids.has(m.id));
  saveTrash(left);
  sendJson(res, 200, { ok: true, deleted: trash.length - left.length });
}

// Turns the finder on or off, or just reports it. The reply holds the finder's key, so it needs the code.
async function handleFinder(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return;
  if (typeof body.enabled !== 'boolean') return sendJson(res, 200, { ok: true, ...host.finderReply() });
  sendJson(res, 200, { ok: true, ...(await host.setFinder(body.enabled)) });
}

async function handleNewAddress(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return;
  const { status, error } = host.newAddress();
  sendJson(res, status, error ? { ok: false, error } : { ok: true });
}

// The tunnel program runs on this computer and says who it is forwarding for.
function cameThroughTunnel(req) {
  const peer = req.socket.remoteAddress || '';
  const local = peer === '::1' || peer.replace(/^::ffff:/, '').startsWith('127.');
  return local && Boolean(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']);
}

const server = http.createServer(async (req, res) => {
  // One line per request. Never headers, bodies or query strings: they can hold codes and tokens.
  res.on('finish', () => {
    const path = req.url.split('?')[0].slice(0, 80);
    // The tunnel check asks this every minute; only trouble is worth a line.
    if (path === '/api/health' && res.statusCode === 200) return;
    console.log(`${new Date().toISOString()} ${req.socket.remoteAddress} ${req.method} ${path} ${res.statusCode}`);
  });
  if (!isLocalPeer(req.socket.remoteAddress)) return sendJson(res, 403, { ok: false, error: 'local network only' });
  if (cameThroughTunnel(req) && !req.url.startsWith('/api/health')) host.countRequest();
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') return serveFile(res, 'index.html', 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/sw.js') return serveFile(res, 'sw.js', 'text/javascript; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') {
      return serveFile(res, 'manifest.webmanifest', 'application/manifest+json');
    }
    if (req.method === 'GET' && url.pathname === '/api/health') return sendJson(res, 200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/api/vapid-public-key') {
      return sendJson(res, 200, { key: cfg.vapidPublic });
    }
    if (req.method === 'POST' && url.pathname === '/api/messages/clear') return await handleMessagesClear(req, res);
    if (req.method === 'GET' && url.pathname === '/api/trash') return await handleTrashList(req, res);
    if (req.method === 'POST' && url.pathname === '/api/trash/restore') return await handleTrashRestore(req, res);
    if (req.method === 'POST' && url.pathname === '/api/trash/delete') return await handleTrashDelete(req, res);
    if (req.method === 'GET' && url.pathname === '/api/hello') {
      const proof = host.hello(url.searchParams.get('nonce') || '');
      return proof ? sendJson(res, 200, { proof }) : sendJson(res, 404, { ok: false, error: 'not found' });
    }
    if (req.method === 'POST' && url.pathname === '/api/finder') return await handleFinder(req, res);
    if (req.method === 'POST' && url.pathname === '/api/tunnel/restart') return await handleNewAddress(req, res);
    if (req.method === 'POST' && url.pathname === '/api/subscribe') return await handleSubscribe(req, res);
    if (req.method === 'POST' && url.pathname === '/api/notify') return await handleNotify(req, res);
    if (req.method === 'POST' && url.pathname === '/api/status') return await handleStatus(req, res);
    if (req.method === 'GET' && url.pathname === '/api/messages') return await handleMessagesList(req, res);
    if (req.method === 'POST' && url.pathname === '/api/messages/ack') return await handleMessagesAck(req, res);
    res.writeHead(404);
    res.end('not found');
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    sendJson(res, status, { ok: false, error: status === 500 ? 'server error' : err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`super-intelligent-push-server listening on http://127.0.0.1:${PORT}`);
  if (LAN) {
    for (const ip of lanAddresses()) console.log(`home network (not encrypted): http://${ip}:${PORT}`);
  }
  host.start();
  // Expired trash goes even if nobody opens the app.
  loadTrash();
  setInterval(loadTrash, 60 * 60 * 1000).unref();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    host.stop();
    process.exit(0);
  });
}
