// The text that Share and Copy produce, and the one time format the page uses.
//
// This file runs in two places: in the browser, where it attaches its functions to the page,
// and in node, where the tests load it with require(). Keep it free of browser-only APIs,
// so both places run exactly the same code.
(function (root) {
  // formatTime turns one stored ISO time into text for display, such as "4/12/26, 3:05 PM".
  // The reader's locale and time zone decide the exact look; the message list and the shared text both call this.
  function formatTime(iso) {
    // Parse the ISO string into a Date, then format it in the reader's locale with a short date and short time.
    return new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
  }

  // formatMessages turns a list of messages into the shared text.
  // Each message becomes: its title, then its body (left out when empty), then its time.
  // Messages are separated by one blank line. An empty list gives an empty string.
  function formatMessages(messages) {
    // Build one text block per message, then join the blocks with a blank line.
    return messages.map(function (m) {
      // Start the block with the title.
      const lines = [m.title];
      // Add the body only when there is one, so no empty line appears.
      if (m.body) lines.push(m.body);
      // The time always comes last.
      lines.push(formatTime(m.createdAt));
      // Put this message's lines on separate lines.
      return lines.join('\n');
    // Join the message blocks with one blank line between them.
    }).join('\n\n');
  }

  // Export the two functions. In node (the tests) they go to module.exports.
  // In the browser, they become globals on the page so index.html can call them.
  if (typeof module !== 'undefined' && module.exports) module.exports = { formatMessages: formatMessages, formatTime: formatTime };
  // The browser branch: attach both functions to the root object (the window).
  else { root.formatMessages = formatMessages; root.formatTime = formatTime; }
// Run the wrapper now, passing the right root: self in a browser or worker, this in node.
})(typeof self !== 'undefined' ? self : this);
