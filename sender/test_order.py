"""Messages that arrive within the same millisecond keep the order they arrived in."""

import os
import unittest

from harness import PAIR, ServerCase

# Loaded into the server before it starts: the clock stands still, like a very fast computer's.
FROZEN = """const Real = Date;
const now = Real.now();
global.Date = class extends Real {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
};
"""


class SameMomentTest(ServerCase):
    @classmethod
    def start_server(cls, **extra):
        clock = os.path.join(cls.dir, "frozen.js")
        with open(clock, "w") as f:
            f.write(FROZEN)
        super().start_server(NODE_OPTIONS="--require ./frozen.js", **extra)

    def test_restoring_keeps_the_order_of_arrival(self):
        for name in ("One", "Two", "Three"):
            self.notify(title=name)
        before = self.inbox()["messages"]
        self.assertEqual(len({m["createdAt"] for m in before}), 3)
        chosen = [m["id"] for m in before if m["title"] != "Two"]
        for path, body in (("/api/messages/archive", chosen), ("/api/archive/restore", chosen)):
            self.assertEqual(self.request(path, {"pairCode": PAIR, "ids": body})[0], 200)
        self.assertEqual([m["title"] for m in self.inbox()["messages"]], ["Three", "Two", "One"])


if __name__ == "__main__":
    unittest.main()
