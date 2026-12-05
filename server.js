// si-notify-server: sends a Web Push to subscribed iPhones when a task or AI agent run is finished.
// Listens on 127.0.0.1 unless started with LAN=1, which also accepts devices on the home network over
// plain http. The public HTTPS address comes from a tunnel (see README).
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const webpush = require('web-push');
const createHost = require('./host');
const logTime = require('./logtime');
const { defaultTitle } = require('./language');

const SECRETS = path.join(os.homedir(), '.config', 'secrets', 'si-notify.json');
const SUBS_FILE = path.join(__dirname, 'data', 'subscriptions.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const LAN = process.env.LAN === '1';
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
const MAX_BODY = 64 * 1024;
// Replies longer than this are compressed for callers that say they can unpack gzip. Shorter ones
// would gain little or nothing.
const GZIP_FROM = 1024;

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

// Writes a data file that only this user can read.
function writeData(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
}

function readData(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// The messages that no longer fit: the oldest unpinned ones beyond MAX_MSGS. Pinned messages are not
// counted, so a pin is never pushed out by newer messages. The list is oldest first.
function overflow(msgs) {
  const unpinned = msgs.filter((m) => !m.pinned);
  return unpinned.slice(0, Math.max(0, unpinned.length - MAX_MSGS));
}

// How many more unpinned messages the inbox can take.
function inboxRoom(msgs) {
  return Math.max(0, MAX_MSGS - msgs.filter((m) => !m.pinned).length);
}

function saveMsgs(msgs) {
  const drop = new Set(overflow(msgs));
  writeData(MSGS_FILE, msgs.filter((m) => !drop.has(m)));
}

// Pins keep a message at the top of the app and safe from Clear all and from the inbox limit.
// The limit on pins keeps the inbox file from growing without end.
const MAX_PINS = 50;

// Archived messages are put away but kept until the user deletes them. A full archive refuses more
// instead of dropping old ones.
const ARCHIVE_FILE = path.join(__dirname, 'data', 'archive.json');
const MAX_ARCHIVE = 5000;
const loadArchive = () => readData(ARCHIVE_FILE, []);
const saveArchive = (list) => writeData(ARCHIVE_FILE, list);

// A message as it goes into the archive or the trash: no longer pinned, and without the dates of
// wherever it was before.
function unfiled({ pinned, deletedAt, archivedAt, ...message }) {
  return message;
}

function addToTrash(messages) {
  if (!messages.length) return;
  const deletedAt = new Date().toISOString();
  saveTrash([...loadTrash(), ...messages.map((m) => ({ ...unfiled(m), deletedAt }))]);
}

// Messages are ordered by when they arrived, so no two get the same time, even within one millisecond.
let lastCreated = 0;
function createdNow() {
  lastCreated = Math.max(Date.now(), lastCreated + 1);
  return new Date(lastCreated).toISOString();
}

// Puts messages back in the inbox in time order, newest ones first in line when not all of them fit.
// Returns what happened; the caller removes the returned messages from where they came from.
function putBack(chosen) {
  const msgs = loadMsgs();
  const newestFirst = chosen.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const back = newestFirst.slice(0, inboxRoom(msgs));
  const ids = new Set(back.map((m) => m.id));
  const inbox = [...msgs.filter((m) => !ids.has(m.id)), ...back.map(unfiled)];
  saveMsgs(inbox.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  return { ids, restored: back.length, kept: chosen.length - back.length };
}

// Muted senders and quiet hours. Both only decide whether a notification is sent: the message itself
// always arrives in the list.
const MUTING_FILE = path.join(__dirname, 'data', 'muting.json');
const MAX_MUTED = 100;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

function loadMuting() {
  const saved = readData(MUTING_FILE, {});
  return {
    senders: saved.senders || [],
    quiet: saved.quiet || { on: false, start: '22:00', end: '07:00', timeZone: 'UTC' },
  };
}

// Minutes since midnight in the given time zone, for example the phone's.
function minutesNow(timeZone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now);
  const value = (type) => Number(parts.find((p) => p.type === type).value);
  return value('hour') * 60 + value('minute');
}

const minutesOf = (clock) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

// True between start and end. When start is later than end, the quiet hours run over midnight.
function inQuietHours(quiet) {
  if (!quiet.on) return false;
  const now = minutesNow(quiet.timeZone);
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

// Why a new message should arrive without a notification: 'muted', 'quiet', or null to notify.
// A muted sender is always silent. During quiet hours an error still gets through.
function silenceReason(source, status) {
  const { senders, quiet } = loadMuting();
  if (source && senders.includes(source)) return 'muted';
  if (status !== 'error' && inQuietHours(quiet)) return 'quiet';
  return null;
}

// Deleted messages wait in the trash for TRASH_DAYS, then are gone for good.
const TRASH_FILE = path.join(__dirname, 'data', 'trash.json');
const TRASH_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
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
  const oldest = Date.now() - TRASH_DAYS * DAY;
  const kept = all.filter((m) => Date.parse(m.deletedAt) > oldest);
  if (kept.length !== all.length) saveTrash(kept);
  return kept;
}

// The app asks for the inbox every few seconds and only needs to know how many messages are in the
// archive and the trash. Both files can grow to thousands of messages, so a count is kept until the
// file changes, or until the next message in the trash is due to expire.
const counted = new Map();
function countIn(file, load, expiresAt = () => Infinity) {
  let stamp = 'missing';
  try {
    const { mtimeMs, ctimeMs, size, ino } = fs.statSync(file);
    stamp = `${mtimeMs}:${ctimeMs}:${size}:${ino}`;
  } catch {
    // No file yet: nothing in it.
  }
  const known = counted.get(file);
  if (known && known.stamp === stamp && Date.now() < known.until) return known.count;
  const list = load();
  const until = list.reduce((soonest, m) => Math.min(soonest, expiresAt(m)), Infinity);
  counted.set(file, { stamp, until, count: list.length });
  return list.length;
}
const trashCount = () => countIn(TRASH_FILE, loadTrash, (m) => Date.parse(m.deletedAt) + TRASH_DAYS * DAY);
const archiveCount = () => countIn(ARCHIVE_FILE, loadArchive);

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
    // Fields with these names would stop a value being turned into text, and no request needs them.
    value = JSON.parse(text || '{}', (key, v) => (key === 'toString' || key === 'valueOf' ? undefined : v));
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
  const headers = {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  };
  let body = JSON.stringify(obj);
  // A full inbox is mostly repeated field names and compresses to a small fraction of its size, which
  // matters because the app asks for it every 20 seconds while open.
  if (res.acceptsGzip && Buffer.byteLength(body) > GZIP_FROM) {
    body = zlib.gzipSync(body);
    headers['content-encoding'] = 'gzip';
    headers.vary = 'accept-encoding';
  }
  res.writeHead(status, headers);
  res.end(body);
}

// Sent with every reply: no framing, no guessing of content types, no address passed on to other sites,
// https remembered, and only this server's own scripts.
function protectiveHeaders(res, inlineScripts = []) {
  const scripts = ["'self'", ...inlineScripts.map((code) => `'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`)];
  res.setHeader('content-security-policy', `default-src 'self'; script-src ${scripts.join(' ')}; style-src 'self' 'unsafe-inline'; `
    + "object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  // Browsers only act on this over https, so home network use over http is unaffected.
  res.setHeader('strict-transport-security', 'max-age=31536000');
}

function serveFile(res, file, type) {
  fs.readFile(path.join(PUBLIC_DIR, file), (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('not found');
    }
    // The page's own script blocks are allowed by their fingerprints.
    if (type.startsWith('text/html')) {
      protectiveHeaders(res, [...data.toString('utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]));
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(data);
  });
}

// Notifications are sent only to the push services browsers use, never to an address a caller invents.
// PUSH_HOSTS adds others, separated by commas.
const PUSH_SERVICES = ['web.push.apple.com', 'fcm.googleapis.com', '.push.services.mozilla.com', '.notify.windows.com',
  ...String(process.env.PUSH_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)];
const MAX_SUBS = 20;

function isPushService(endpoint) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  // A name starting with a dot allows the names under it.
  return url.protocol === 'https:' && !url.username && !url.password
    && PUSH_SERVICES.some((s) => (s.startsWith('.') ? url.hostname.endsWith(s) : url.hostname === s));
}

async function handleSubscribe(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return;
  const sub = body.subscription;
  if (!sub || typeof sub.endpoint !== 'string' || !isPushService(sub.endpoint) || !sub.keys) {
    return sendJson(res, 400, { ok: false, error: 'invalid subscription' });
  }
  const subs = loadSubs().filter((s) => s.endpoint !== sub.endpoint);
  subs.push(sub);
  const kept = subs.slice(-MAX_SUBS);
  saveSubs(kept);
  sendJson(res, 200, { ok: true, subscriptions: kept.length });
}

// Wrong pairing codes: after MAX_TRIES from one address, that address waits LOCK_MS, right code or not.
// Kept in a file so a restart doesn't clear it. `npm run unlock` does.
const LOCKS_FILE = path.join(__dirname, 'data', 'lockouts.json');
const MAX_TRIES = 5;
const LOCK_MS = 5 * 60 * 60 * 1000;
const MAX_LOCK_ENTRIES = 1000;

// Guesses are also counted from all addresses together, so that having many addresses does not buy many
// tries. After MAX_ALL_TRIES wrong codes within LOCK_MS, only addresses that have signed in before may try.
const GUESSES_FILE = path.join(__dirname, 'data', 'guesses.json');
const KNOWN_FILE = path.join(__dirname, 'data', 'known.json');
const MAX_ALL_TRIES = 50;
const MAX_KNOWN = 50;
const loadGuesses = () => readData(GUESSES_FILE, []).filter((at) => Date.now() - at < LOCK_MS);
const loadKnown = () => readData(KNOWN_FILE, []);

function rememberCaller(key) {
  const known = loadKnown();
  if (known[known.length - 1] === key) return;
  writeData(KNOWN_FILE, [...known.filter((k) => k !== key), key].slice(-MAX_KNOWN));
}

// The Cloudflare tunnel replaces cf-connecting-ip with the real caller, so the header can be believed
// there. Any other proxy might pass on whatever a stranger wrote, so it is ignored unless you say that
// yours is Cloudflare too (TRUST_CLOUDFLARE=1).
const TRUST_CALLER_HEADER = process.env.TUNNEL === 'quick' || process.env.TRUST_CLOUDFLARE === '1';

// Who is asking. The tunnel connects from this Mac and names the real caller in cf-connecting-ip;
// that header is believed only on connections from this Mac. IPv6 callers are counted by /64 network.
function clientKey(req) {
  let ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const forwarded = String(req.headers['cf-connecting-ip'] || '');
  if (TRUST_CALLER_HEADER && (ip === '::1' || ip.startsWith('127.')) && net.isIP(forwarded)) {
    ip = forwarded.replace(/^::ffff:/i, '');
  }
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
  const guesses = loadGuesses();
  if (guesses.length >= MAX_ALL_TRIES && !loadKnown().includes(key)) return wait(guesses[0]);
  if (safeEqual(code, cfg.pairCode)) {
    rememberCaller(key);
    if (entry) {
      delete locks[key];
      saveLocks(locks);
    }
    return true;
  }
  const fails = (entry ? entry.fails : 0) + 1;
  locks[key] = { fails, last: Date.now() };
  saveLocks(locks);
  writeData(GUESSES_FILE, [...guesses, Date.now()].slice(-MAX_ALL_TRIES));
  if (guesses.length + 1 === MAX_ALL_TRIES) {
    console.log(`${logTime()} ${MAX_ALL_TRIES} wrong pairing codes in all; new addresses are paused`);
  }
  if (fails < MAX_TRIES) return refuse(403, `wrong pairing code; ${MAX_TRIES - fails} tries left`);
  console.log(`${logTime()} ${key} blocked after ${MAX_TRIES} wrong pairing codes`);
  return wait(locks[key].last);
}

async function handleMessagesList(req, res) {
  if (!checkPairCode(req, res, req.headers['x-pair-code'])) return;
  const msgs = loadMsgs().slice().reverse();
  sendJson(res, 200, { ok: true, unacked: unackedCount(msgs), messages: msgs, connections: loadConns(), server: host.status(),
    trash: trashCount(), archive: archiveCount(), muting: loadMuting() });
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
  const silent = silenceReason(source, status);
  const msgs = loadMsgs();
  const message = {
    id: crypto.randomUUID(),
    title: String(body.title || '').trim().slice(0, 120) || defaultTitle(),
    body: String(body.body || body.message || body.text || '').trim().slice(0, 1000),
    createdAt: createdNow(),
    acked: false,
    secure,
    ...(source ? { source } : {}),
    ...(silent ? { silent } : {}),
  };
  msgs.push(message);
  saveMsgs(msgs);

  // Muted or in quiet hours: the message is in the list, and nothing is pushed.
  if (silent) return sendJson(res, 200, { ok: true, sent: 0, removed: 0, subscriptions: loadSubs().length, silent });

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
        console.error(`${logTime()} push failed:`, err.statusCode || err.message);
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
  // Without ids this is "everything", which leaves pinned messages where they are.
  const ids = Array.isArray(body.ids) ? new Set(body.ids) : null;
  const msgs = loadMsgs();
  const chosen = (m) => (ids ? ids.has(m.id) : !m.pinned);
  const gone = msgs.filter(chosen);
  const left = msgs.filter((m) => !chosen(m));
  // The trash is written first: if anything fails, a message is doubled rather than lost.
  addToTrash(gone);
  saveMsgs(left);
  sendJson(res, 200, { ok: true, unacked: unackedCount(left), trashed: gone.length });
}

// Pins or unpins the named messages.
async function handlePin(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return;
  if (!Array.isArray(body.ids) || typeof body.pinned !== 'boolean') {
    return sendJson(res, 400, { ok: false, error: 'ids and pinned are required' });
  }
  const ids = new Set(body.ids);
  const msgs = loadMsgs();
  let pins = msgs.filter((m) => m.pinned).length;
  let changed = 0;
  let refused = 0;
  // Newest first, so that when the limit is reached the newest chosen messages got the pins.
  for (const m of msgs.slice().reverse()) {
    if (!ids.has(m.id) || Boolean(m.pinned) === body.pinned) continue;
    if (body.pinned && pins >= MAX_PINS) {
      refused += 1;
      continue;
    }
    if (body.pinned) m.pinned = true;
    else delete m.pinned;
    pins += body.pinned ? 1 : -1;
    changed += 1;
  }
  // Unpinning can leave more unpinned messages than the inbox holds. Those go to the trash, where
  // they can still be brought back, rather than vanishing.
  const extra = new Set(overflow(msgs));
  addToTrash([...extra]);
  saveMsgs(msgs.filter((m) => !extra.has(m)));
  sendJson(res, 200, { ok: true, changed, refused, trashed: extra.size });
}

async function handleArchive(req, res) {
  const ids = await readChoice(req, res);
  if (!ids) return;
  const msgs = loadMsgs();
  const archive = loadArchive();
  const chosen = msgs.filter((m) => ids.has(m.id));
  const moving = chosen.slice(0, Math.max(0, MAX_ARCHIVE - archive.length));
  const moved = new Set(moving.map((m) => m.id));
  const archivedAt = new Date().toISOString();
  // Written to the archive before it leaves the inbox: a failure doubles a message, never loses it.
  saveArchive([...archive, ...moving.map((m) => ({ ...unfiled(m), archivedAt }))]);
  saveMsgs(msgs.filter((m) => !moved.has(m.id)));
  sendJson(res, 200, { ok: true, archived: moving.length, kept: chosen.length - moving.length });
}

async function handleArchiveList(req, res) {
  if (!checkPairCode(req, res, req.headers['x-pair-code'])) return;
  sendJson(res, 200, { ok: true, max: MAX_ARCHIVE, messages: loadArchive().reverse() });
}

async function handleArchiveRestore(req, res) {
  const ids = await readChoice(req, res);
  if (!ids) return;
  const archive = loadArchive();
  const result = putBack(archive.filter((m) => ids.has(m.id)));
  saveArchive(archive.filter((m) => !result.ids.has(m.id)));
  sendJson(res, 200, { ok: true, restored: result.restored, kept: result.kept });
}

// Deleting from the archive is not forever: the messages go to the trash for TRASH_DAYS.
async function handleArchiveDelete(req, res) {
  const ids = await readChoice(req, res);
  if (!ids) return;
  const archive = loadArchive();
  const gone = archive.filter((m) => ids.has(m.id));
  addToTrash(gone);
  saveArchive(archive.filter((m) => !ids.has(m.id)));
  sendJson(res, 200, { ok: true, trashed: gone.length });
}

// Mutes or unmutes one sender, by name.
async function handleMute(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return;
  const sender = String(body.sender || '').trim().slice(0, 40);
  if (!sender || typeof body.muted !== 'boolean') {
    return sendJson(res, 400, { ok: false, error: 'sender and muted are required' });
  }
  const muting = loadMuting();
  const others = muting.senders.filter((s) => s !== sender);
  if (body.muted && others.length >= MAX_MUTED) {
    return sendJson(res, 400, { ok: false, error: `at most ${MAX_MUTED} senders can be muted` });
  }
  muting.senders = body.muted ? [...others, sender].sort() : others;
  writeData(MUTING_FILE, muting);
  sendJson(res, 200, { ok: true, muting });
}

// Saves the quiet hours. The time zone comes from the phone, so "22:00" means the user's evening
// even when the server's computer is set differently.
async function handleQuiet(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return;
  const { on, start, end, timeZone } = body;
  const refuse = (error) => sendJson(res, 400, { ok: false, error });
  if (typeof on !== 'boolean') return refuse('on must be true or false');
  if (!CLOCK.test(start) || !CLOCK.test(end)) return refuse('start and end must be times like 22:00');
  if (start === end) return refuse('start and end must differ');
  try {
    minutesNow(String(timeZone));
  } catch {
    return refuse('unknown time zone');
  }
  const muting = loadMuting();
  muting.quiet = { on, start, end, timeZone: String(timeZone) };
  writeData(MUTING_FILE, muting);
  sendJson(res, 200, { ok: true, muting });
}

async function handleTrashList(req, res) {
  if (!checkPairCode(req, res, req.headers['x-pair-code'])) return;
  sendJson(res, 200, { ok: true, keepDays: TRASH_DAYS, messages: loadTrash().reverse() });
}

// Restore and delete forever both name their messages, so nothing unseen is touched.
// Reads a request that names messages, after checking the pairing code.
async function readChoice(req, res) {
  const body = await readJson(req);
  if (!checkPairCode(req, res, body.pairCode)) return null;
  if (!Array.isArray(body.ids)) {
    sendJson(res, 400, { ok: false, error: 'ids is required' });
    return null;
  }
  return new Set(body.ids);
}

async function handleTrashRestore(req, res) {
  const ids = await readChoice(req, res);
  if (!ids) return;
  const trash = loadTrash();
  // What doesn't fit in the inbox stays in the trash; restoring never pushes a message out.
  const result = putBack(trash.filter((m) => ids.has(m.id)));
  saveTrash(trash.filter((m) => !result.ids.has(m.id)));
  sendJson(res, 200, { ok: true, restored: result.restored, kept: result.kept });
}

async function handleTrashDelete(req, res) {
  const ids = await readChoice(req, res);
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
    console.log(`${logTime()} ${req.socket.remoteAddress} ${req.method} ${path} ${res.statusCode}`);
  });
  protectiveHeaders(res);
  res.acceptsGzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  if (!isLocalPeer(req.socket.remoteAddress)) return sendJson(res, 403, { ok: false, error: 'local network only' });
  if (cameThroughTunnel(req) && !req.url.startsWith('/api/health')) host.countRequest();
  try {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad address' });
    }
    if (req.method === 'GET' && url.pathname === '/') return serveFile(res, 'index.html', 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/words.js') return serveFile(res, 'words.js', 'text/javascript; charset=utf-8');
    // Serves the shared text format (public/messageText.js) so the page can use the same code for Share and Copy.
    // Exact path match, like /words.js, and only that one fixed file is ever sent.
    if (req.method === 'GET' && url.pathname === '/messageText.js') return serveFile(res, 'messageText.js', 'text/javascript; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/sw.js') return serveFile(res, 'sw.js', 'text/javascript; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') {
      return serveFile(res, 'manifest.webmanifest', 'application/manifest+json');
    }
    if (req.method === 'GET' && url.pathname === '/api/health') return sendJson(res, 200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/api/vapid-public-key') {
      return sendJson(res, 200, { key: cfg.vapidPublic });
    }
    if (req.method === 'POST' && url.pathname === '/api/messages/clear') return await handleMessagesClear(req, res);
    if (req.method === 'POST' && url.pathname === '/api/messages/pin') return await handlePin(req, res);
    if (req.method === 'POST' && url.pathname === '/api/messages/archive') return await handleArchive(req, res);
    if (req.method === 'GET' && url.pathname === '/api/archive') return await handleArchiveList(req, res);
    if (req.method === 'POST' && url.pathname === '/api/archive/restore') return await handleArchiveRestore(req, res);
    if (req.method === 'POST' && url.pathname === '/api/archive/delete') return await handleArchiveDelete(req, res);
    if (req.method === 'POST' && url.pathname === '/api/mute') return await handleMute(req, res);
    if (req.method === 'POST' && url.pathname === '/api/quiet') return await handleQuiet(req, res);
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
    if (status === 500) console.error(logTime(), err);
    sendJson(res, status, { ok: false, error: status === 500 ? 'server error' : err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`si-notify-server listening on http://127.0.0.1:${PORT}`);
  if (LAN) {
    for (const ip of lanAddresses()) console.log(`home network (not encrypted): http://${ip}:${PORT}`);
  }
  console.log(`${logTime()} started; log times are ${process.env.LOG_UTC === '1' ? 'UTC' : 'local time'}`);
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
