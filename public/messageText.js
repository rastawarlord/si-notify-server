// The text that Share and Copy produce. Works in the browser and in node.
(function (root) {
  // The one time format: the message list and the shared text both use it.
  function formatTime(iso) {
    return new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
  }

  // Each message: title, body (left out when empty), time. A blank line between messages.
  function formatMessages(messages) {
    return messages.map(function (m) {
      const lines = [m.title];
      if (m.body) lines.push(m.body);
      lines.push(formatTime(m.createdAt));
      return lines.join('\n');
    }).join('\n\n');
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { formatMessages: formatMessages, formatTime: formatTime };
  else { root.formatMessages = formatMessages; root.formatTime = formatTime; }
})(typeof self !== 'undefined' ? self : this);
