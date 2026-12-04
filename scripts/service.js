// Starts the server by itself after a restart or login, and starts it again if it stops.
//
//   npm run service:install [-- --lan] [-- --no-tunnel] [-- --public-url https://your.address [--behind-cloudflare]] [-- --utc-logs] [-- --lang en|zh]
//   npm run service:status
//   npm run service:uninstall
//
// macOS: a LaunchAgent. Linux: a systemd user service. Windows: a task that runs at sign-in.
// `print` shows what install would write, without changing anything.
'use strict';

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
// macOS will not let launchd itself write inside Documents, so the log goes where Mac logs live.
const LOG = (process.platform === 'darwin' && !process.argv.includes('--platform'))
  ? path.join(os.homedir(), 'Library', 'Logs', 'si-notify-server.log')
  : path.join(ROOT, 'data', 'server.log');
const LABEL = 'local.si-notify.server';

const args = process.argv.slice(2);
const action = args[0];
const option = (name) => args.includes(name);
const valueOf = (name) => (option(name) ? args[args.indexOf(name) + 1] : undefined);
const platform = valueOf('--platform') || process.platform;

function find(program) {
  const found = spawnSync(process.platform === 'win32' ? 'where' : 'which', [program], { encoding: 'utf8' });
  return found.status === 0 ? found.stdout.split('\n')[0].trim() : '';
}

function settings() {
  const env = { KEEP_AWAKE: option('--no-keep-awake') ? '0' : '1' };
  if (option('--lan')) env.LAN = '1';
  const lang = valueOf('--lang');
  if (lang) {
    if (!['en', 'zh'].includes(lang)) fail('--lang must be en or zh');
    env.SI_LANG = lang;
  }
  // Only for a --public-url that is itself a Cloudflare tunnel, which names the real caller.
  if (option('--behind-cloudflare')) env.TRUST_CLOUDFLARE = '1';
  if (option('--utc-logs')) env.LOG_UTC = '1';  // Otherwise the log uses the computer's time zone.
  const publicUrl = valueOf('--public-url');
  if (publicUrl) {
    if (!/^https?:\/\/[^\s"'<>&]+$/.test(publicUrl)) fail('--public-url must be an http or https address');
    env.PUBLIC_URL = publicUrl;
  } else if (!option('--no-tunnel')) {
    env.TUNNEL = 'quick';
    env.CLOUDFLARED = find('cloudflared') || (action === 'print' ? 'cloudflared' : fail('cloudflared was not found. Install it, or use --no-tunnel.'));
  }
  // Background services get a bare PATH; keep the folders these programs live in.
  env.PATH = [...new Set([path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(path.delimiter);
  return env;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

const xml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const services = {
  darwin: {
    file: path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`),
    content: (env) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(path.join(ROOT, 'server.js'))}</string></array>
  <key>WorkingDirectory</key><string>${xml(ROOT)}</string>
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict>
</plist>
`,
    install(file) {
      const target = `gui/${process.getuid()}`;
      spawnSync('launchctl', ['bootout', `${target}/${LABEL}`], { stdio: 'ignore' });
      execFileSync('launchctl', ['bootstrap', target, file], { stdio: 'inherit' });
    },
    uninstall() {
      spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`], { stdio: 'ignore' });
    },
    status() {
      const out = spawnSync('launchctl', ['print', `gui/${process.getuid()}/${LABEL}`], { encoding: 'utf8' });
      if (out.status !== 0) return 'not installed';
      return out.stdout.split('\n').filter((l) => /^\t(state|pid|last exit code) =/.test(l)).map((l) => l.trim()).join('\n');
    },
  },
  linux: {
    file: path.join(os.homedir(), '.config', 'systemd', 'user', 'si-notify.service'),
    content: (env) => `[Unit]
Description=SI Notify server
After=network-online.target

[Service]
WorkingDirectory=${ROOT}
ExecStart="${process.execPath}" "${path.join(ROOT, 'server.js')}"
${Object.entries(env).map(([k, v]) => `Environment="${k}=${v}"`).join('\n')}
Restart=always
RestartSec=5
StandardOutput=append:${LOG}
StandardError=append:${LOG}

[Install]
WantedBy=default.target
`,
    install() {
      execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });
      execFileSync('systemctl', ['--user', 'enable', '--now', 'si-notify'], { stdio: 'inherit' });
      console.log('To keep it running when you are not signed in: loginctl enable-linger');
    },
    uninstall() {
      spawnSync('systemctl', ['--user', 'disable', '--now', 'si-notify'], { stdio: 'inherit' });
    },
    status() {
      return spawnSync('systemctl', ['--user', 'is-active', 'si-notify'], { encoding: 'utf8' }).stdout.trim() || 'not installed';
    },
  },
  win32: {
    file: path.join(ROOT, 'data', 'si-notify-service.cmd'),
    content: (env) => `@echo off\r\n${Object.entries(env).map(([k, v]) => `set "${k}=${k === 'PATH' ? `${v};%PATH%` : v}"`).join('\r\n')}\r\ncd /d "${ROOT}"\r\n:again\r\n"${process.execPath}" server.js >> "${LOG}" 2>&1\r\ntimeout /t 5 /nobreak >nul\r\ngoto again\r\n`,
    install(file) {
      execFileSync('schtasks', ['/Create', '/F', '/SC', 'ONLOGON', '/TN', 'SINotifyServer', '/TR', `"${file}"`], { stdio: 'inherit' });
      execFileSync('schtasks', ['/Run', '/TN', 'SINotifyServer'], { stdio: 'inherit' });
    },
    uninstall() {
      spawnSync('schtasks', ['/End', '/TN', 'SINotifyServer'], { stdio: 'ignore' });
      spawnSync('schtasks', ['/Delete', '/F', '/TN', 'SINotifyServer'], { stdio: 'inherit' });
    },
    status() {
      const out = spawnSync('schtasks', ['/Query', '/TN', 'SINotifyServer'], { encoding: 'utf8' });
      return out.status === 0 ? out.stdout.trim() : 'not installed';
    },
  },
};

const service = services[platform] || fail(`Automatic start is not supported on ${platform}.`);

if (action === 'print') {
  process.stdout.write(service.content(settings()));
} else if (action === 'install') {
  const content = service.content(settings());
  fs.mkdirSync(path.dirname(service.file), { recursive: true });
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.writeFileSync(service.file, content);
  service.install(service.file);
  console.log(`Installed ${service.file}. Log: ${LOG}`);
} else if (action === 'uninstall') {
  service.uninstall();
  fs.rmSync(service.file, { force: true });
  console.log('Removed. The server no longer starts by itself.');
} else if (action === 'status') {
  console.log(service.status());
} else {
  fail('usage: node scripts/service.js install|uninstall|status|print [--lan] [--no-tunnel] [--public-url URL] [--behind-cloudflare] [--no-keep-awake] [--utc-logs] [--lang en|zh]');
}
