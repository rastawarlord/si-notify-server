// Time stamps for the log.
//
// A log is read by the person who runs the server, so it uses this computer's own time zone, and
// always shows the offset from UTC so a line can't be misread: 2026-12-04 02:31:05.123 -06:00.
// UTC only when asked for: LOG_UTC=1 (or `npm run service:install -- --utc-logs`).
// Node also honours TZ, for example TZ=Europe/Paris.
//
// This is for the log only. Times stored in data files and sent to apps stay ISO 8601 UTC, so every
// device can show them in its own time zone.
'use strict';

module.exports = function logTime(date = new Date(), utc = process.env.LOG_UTC === '1') {
  const offset = utc ? 0 : -date.getTimezoneOffset();  // Minutes ahead of UTC.
  const wall = new Date(date.getTime() + offset * 60 * 1000).toISOString().slice(0, 23).replace('T', ' ');
  const two = (number) => String(number).padStart(2, '0');
  const size = Math.abs(offset);
  return `${wall} ${offset < 0 ? '-' : '+'}${two(Math.floor(size / 60))}:${two(size % 60)}`;
};
