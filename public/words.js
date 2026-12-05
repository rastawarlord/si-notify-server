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
    // Label for entering select mode; the word Select.
    selectMode: 'Select',
    // Top bar button: choose every message in the list.
    selectAll: 'Select all',
    // Top bar button: clear the selection and leave select mode.
    cancel: 'Cancel',
    // Top bar count. {0} is replaced by the number of chosen messages.
    selectedCount: '{0} selected',
    // Action button: move the chosen messages to Archive.
    archive: 'Archive',
    // Action button: move the chosen acknowledged messages to Archive.
    clear: 'Clear',
    // Label for marking a message as read.
    acknowledge: 'Acknowledge',
    // Action button: pin the chosen messages to the top.
    pin: 'Pin',
    // Action button label, shown when every chosen message is already pinned.
    unpin: 'Unpin',
    // Action button: open the share sheet, or copy when it is not available.
    share: 'Share',
    // Action button: copy the chosen messages as plain text.
    copy: 'Copy',
    // Action button: move the chosen messages to Trash.
    delete: 'Delete',
    // Button on Archive and Trash: put the chosen messages back.
    restore: 'Restore',
    // Trash button: delete the chosen messages permanently, after a confirmation.
    deleteForever: 'Delete forever',
    // Question in the confirmation box. {0} is the number of messages.
    confirmDeleteForever: 'Delete {0} messages forever? This cannot be undone.',
    // Toast after Delete. {0} is the number of messages moved.
    movedToTrash: 'Moved {0} to Trash',
    // Button on the toast that reverses the last Delete.
    undo: 'Undo',
    // Toast after Copy. {0} is the number of messages copied.
    copied: 'Copied {0} messages',
    // Note when Clear skipped messages that are not acknowledged. {0} is how many.
    notAcked: '{0} not acknowledged yet, not cleared.',
    // Toast when the pin limit stopped some pins. {0} is how many were pinned.
    pinLimit: 'Pinned {0}. The pin limit was reached.',
    // Toast shown when an action did not work.
    actionFailed: 'That did not work. Try again.',
    // Tab title for the inbox.
    tabMessages: 'Messages',
    // Tab title for archived messages.
    tabArchive: 'Archive',
    // Tab title for trashed messages.
    tabTrash: 'Trash',
    // Text on Trash rows. {0} is the number of days before automatic deletion.
    daysLeft: '{0} days left',
    // Shown when the Archive tab has nothing in it.
    emptyArchive: 'Nothing in Archive.',
    // Shown when the Trash tab has nothing in it.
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
    // Label for entering select mode; the word Select.
    selectMode: '选择',
    // Top bar button: choose every message in the list.
    selectAll: '全选',
    // Top bar button: clear the selection and leave select mode.
    cancel: '取消',
    // Top bar count. {0} is replaced by the number of chosen messages.
    selectedCount: '已选择 {0} 条',
    // Action button: move the chosen messages to Archive.
    archive: '归档',
    // Action button: move the chosen acknowledged messages to Archive.
    clear: '清除',
    // Label for marking a message as read.
    acknowledge: '确认',
    // Action button: pin the chosen messages to the top.
    pin: '置顶',
    // Action button label, shown when every chosen message is already pinned.
    unpin: '取消置顶',
    // Action button: open the share sheet, or copy when it is not available.
    share: '分享',
    // Action button: copy the chosen messages as plain text.
    copy: '复制',
    // Action button: move the chosen messages to Trash.
    delete: '删除',
    // Button on Archive and Trash: put the chosen messages back.
    restore: '恢复',
    // Trash button: delete the chosen messages permanently, after a confirmation.
    deleteForever: '永久删除',
    // Question in the confirmation box. {0} is the number of messages.
    confirmDeleteForever: '永久删除 {0} 条消息？此操作无法撤销。',
    // Toast after Delete. {0} is the number of messages moved.
    movedToTrash: '已将 {0} 条移到废纸篓',
    // Button on the toast that reverses the last Delete.
    undo: '撤销',
    // Toast after Copy. {0} is the number of messages copied.
    copied: '已复制 {0} 条消息',
    // Note when Clear skipped messages that are not acknowledged. {0} is how many.
    notAcked: '{0} 条尚未确认，未清除。',
    // Toast when the pin limit stopped some pins. {0} is how many were pinned.
    pinLimit: '已置顶 {0} 条，已达置顶上限。',
    // Toast shown when an action did not work.
    actionFailed: '操作失败，请重试。',
    // Tab title for the inbox.
    tabMessages: '消息',
    // Tab title for archived messages.
    tabArchive: '归档',
    // Tab title for trashed messages.
    tabTrash: '废纸篓',
    // Text on Trash rows. {0} is the number of days before automatic deletion.
    daysLeft: '剩余 {0} 天',
    // Shown when the Archive tab has nothing in it.
    emptyArchive: '归档中没有内容。',
    // Shown when the Trash tab has nothing in it.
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
