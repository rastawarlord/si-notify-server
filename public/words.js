// The web page's words, in English and Simplified Chinese, chosen from the browser's language.
// To change a sentence, change it in both lists.
'use strict';

const WORDS = {
  en: {
    intro: 'Get one notification on this iPhone when a task is finished.',
    addToHome: 'On iPhone, first tap <b>Share</b> then <b>Add to Home Screen</b>. Open the app from the new icon, then continue here.',
    pairingCode: 'Pairing code',
    codeHint: 'Enter the code you chose',
    enable: 'Enable notifications',
    notSubscribed: 'Not subscribed yet.',
    taskMessages: 'Task messages',
    nothingYet: 'Nothing yet.',
    ackAll: 'Acknowledge all',
    codeFirst: 'Enter the pairing code first.',
    noPush: 'This browser cannot receive push. On iPhone, open the app from the Home Screen icon (iOS 16.4 or later).',
    asking: 'Asking for permission…',
    notAllowed: 'Notifications are not allowed. Turn them on in Settings, then try again.',
    notPaired: 'Not paired: {0}',
    wrongCode: 'wrong pairing code',
    blocked: 'too many wrong pairing codes. This address is blocked for a while.',
    unknownError: 'unknown error',
    paired: 'Paired. You will get a notification here when a task is finished.',
    failed: 'Failed: {0}',
    acknowledged: 'acknowledged',
    ack: 'Acknowledge',
    waiting: '{0} waiting for you to acknowledge.',
    allAcked: 'All acknowledged.',
    unreachable: 'Could not reach the server. Check the Mac is awake.',
    selectMode: 'Select',
    selectAll: 'Select all',
    cancel: 'Cancel',
    selectedCount: '{0} selected',
    archive: 'Archive',
    clear: 'Clear',
    acknowledge: 'Acknowledge',
    pin: 'Pin',
    unpin: 'Unpin',
    share: 'Share',
    copy: 'Copy',
    delete: 'Delete',
    restore: 'Restore',
    deleteForever: 'Delete forever',
    confirmDeleteForever: 'Delete {0} messages forever? This cannot be undone.',
    movedToTrash: 'Moved {0} to Trash',
    undo: 'Undo',
    copied: 'Copied {0} messages',
    notAcked: '{0} not acknowledged yet, not cleared.',
    pinLimit: 'Pinned {0}. The pin limit was reached.',
    actionFailed: 'That did not work. Try again.',
    tabMessages: 'Messages',
    tabArchive: 'Archive',
    tabTrash: 'Trash',
    daysLeft: '{0} days left',
    emptyArchive: 'Nothing in Archive.',
    emptyTrash: 'Trash is empty.',
  },
  'zh-Hans': {
    intro: '任务完成时，在这台 iPhone 上收到一条通知。',
    addToHome: '在 iPhone 上，先轻点<b>分享</b>，再选择<b>添加到主屏幕</b>。从新图标打开应用，然后在这里继续。',
    pairingCode: '配对码',
    codeHint: '输入你设置的配对码',
    enable: '开启通知',
    notSubscribed: '尚未订阅。',
    taskMessages: '任务消息',
    nothingYet: '暂无内容。',
    ackAll: '全部确认',
    codeFirst: '请先输入配对码。',
    noPush: '此浏览器无法接收推送。在 iPhone 上，请从主屏幕图标打开应用（iOS 16.4 或更高版本）。',
    asking: '正在请求权限…',
    notAllowed: '未允许通知。请在“设置”中开启，然后重试。',
    notPaired: '配对失败：{0}',
    wrongCode: '配对码错误',
    blocked: '配对码错误次数过多，此地址已被暂时封锁。',
    unknownError: '未知错误',
    paired: '配对成功。任务完成时会在这里通知你。',
    failed: '失败：{0}',
    acknowledged: '已确认',
    ack: '确认',
    waiting: '{0} 条消息等待你确认。',
    allAcked: '已全部确认。',
    unreachable: '无法连接服务器。请检查 Mac 是否处于唤醒状态。',
    selectMode: '选择',
    selectAll: '全选',
    cancel: '取消',
    selectedCount: '已选择 {0} 条',
    archive: '归档',
    clear: '清除',
    acknowledge: '确认',
    pin: '置顶',
    unpin: '取消置顶',
    share: '分享',
    copy: '复制',
    delete: '删除',
    restore: '恢复',
    deleteForever: '永久删除',
    confirmDeleteForever: '永久删除 {0} 条消息？此操作无法撤销。',
    movedToTrash: '已将 {0} 条移到废纸篓',
    undo: '撤销',
    copied: '已复制 {0} 条消息',
    notAcked: '{0} 条尚未确认，未清除。',
    pinLimit: '已置顶 {0} 条，已达置顶上限。',
    actionFailed: '操作失败，请重试。',
    tabMessages: '消息',
    tabArchive: '归档',
    tabTrash: '废纸篓',
    daysLeft: '剩余 {0} 天',
    emptyArchive: '归档中没有内容。',
    emptyTrash: '废纸篓是空的。',
  },
};

const LANGUAGE = /^zh/i.test(navigator.language || '') ? 'zh-Hans' : 'en';

// A sentence by name, with {0} replaced by the value.
function t(name, value = '') {
  return WORDS[LANGUAGE][name].replace('{0}', () => value);
}

// The server explains a refusal in English; say the common ones in the reader's language.
function pairingProblem(status, serverText) {
  if (status === 429) return t('blocked');
  if (status === 403) return LANGUAGE === 'en' && serverText ? serverText : t('wrongCode');
  return serverText || t('unknownError');
}

document.documentElement.lang = LANGUAGE;
for (const element of document.querySelectorAll('[data-i18n]')) element.textContent = t(element.dataset.i18n);
// Our own fixed sentence with bold words; nothing from outside goes in as HTML.
for (const element of document.querySelectorAll('[data-i18n-html]')) element.innerHTML = t(element.dataset.i18nHtml);
for (const element of document.querySelectorAll('[data-i18n-placeholder]')) element.placeholder = t(element.dataset.i18nPlaceholder);
