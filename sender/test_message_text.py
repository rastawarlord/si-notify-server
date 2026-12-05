"""The text that Share and Copy produce: title, body, time; a blank line between messages."""

import json
import os
import subprocess
import unittest

from harness import ROOT, ServerCase

MODULE = os.path.join(ROOT, "public", "messageText.js")


def format_messages(messages):
    # Pin the zone and locale so the time text is the same on every machine.
    env = dict(os.environ, TZ="UTC", LANG="en_US.UTF-8", LC_ALL="en_US.UTF-8")
    script = "process.stdout.write(JSON.stringify(require(process.argv[1]).formatMessages(JSON.parse(process.argv[2]))))"
    done = subprocess.run(["node", "-e", script, MODULE, json.dumps(messages)],
                          env=env, capture_output=True, text=True, timeout=20, check=False)
    if done.returncode != 0:
        raise AssertionError(done.stderr)
    # Newer ICU puts a narrow no-break space before AM/PM; compare with a plain space.
    return json.loads(done.stdout).replace(" ", " ")


class MessageTextTest(unittest.TestCase):
    # Two messages: a blank line between them, and each message keeps its own title, body and time.
    def test_two_messages_are_separated_by_a_blank_line(self):
        text = format_messages([
            {"title": "Build done", "body": "All checks passed.", "createdAt": "2026-12-04T09:30:00Z"},
            {"title": "Deploy", "body": "Live now.", "createdAt": "2026-12-04T15:05:00Z"},
        ])
        self.assertEqual(text, "Build done\nAll checks passed.\n12/4/26, 9:30 AM\n\n"
                               "Deploy\nLive now.\n12/4/26, 3:05 PM")

    # No messages means no text at all, so Copy and Share of an empty selection give nothing.
    def test_an_empty_list_gives_an_empty_string(self):
        self.assertEqual(format_messages([]), "")

    # A message with an empty body leaves the body line out, so there is no stray blank line.
    def test_a_message_without_a_body_gives_title_and_time_only(self):
        text = format_messages([{"title": "Ping", "body": "", "createdAt": "2026-12-04T09:30:00Z"}])
        self.assertEqual(text, "Ping\n12/4/26, 9:30 AM")


class MessageTextServedTest(ServerCase):
    # The server must serve messageText.js; without it the page cannot share or copy.
    def test_the_page_can_load_the_text_format(self):
        status, _, body = self.request("/messageText.js")
        self.assertEqual(status, 200)
        self.assertIn("formatMessages", body if isinstance(body, str) else body.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
