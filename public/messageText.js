// The text that Share and Copy produce. Works in the browser and in node.
(function (root) {
  // Same format as fmtTime in index.html.
  function fmtTime(iso) {
    return new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
  }

  // Each message: title, body (left out when empty), time. A blank line between messages.
  function formatMessages(messages) {
    return messages.map(function (m) {
      const lines = [m.title];
      if (m.body) lines.push(m.body);
      lines.push(fmtTime(m.createdAt));
      return lines.join('\n');
    }).join('\n\n');
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { formatMessages: formatMessages };
  else root.formatMessages = formatMessages;
})(typeof self !== 'undefined' ? self : this);
