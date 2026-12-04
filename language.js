// The server's own words, for people who read Chinese.
//
// SI Notify serves English and Simplified Chinese. Almost everything a person reads comes from a sender
// or from the app, which pick their own language. The server only makes up one sentence itself: the
// title of a message whose sender gave none.
//
// SI_LANG=zh or SI_LANG=en chooses (or `npm run service:install -- --lang zh`). Without it, a computer
// whose locale starts with zh gets Chinese.
'use strict';

function chinese(env = process.env) {
  return /^zh/i.test(env.SI_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || '');
}

module.exports = { chinese, defaultTitle: () => (chinese() ? '任务完成' : 'Task finished') };
