"""Log times: the computer's time zone unless UTC is asked for."""

import os
import re
import subprocess
import sys
import unittest

from harness import ROOT, ServerCase

STAMP = r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} [+-]\d\d:\d\d"


def stamp(**env):
    """The stamp for 2026-01-15 12:00 UTC under the given environment."""
    code = "console.log(require('./logtime')(new Date('2026-01-15T12:00:00.000Z')))"
    base = {key: value for key, value in os.environ.items() if key not in ("TZ", "LOG_UTC")}
    return subprocess.check_output(["node", "-e", code], cwd=ROOT, env=dict(base, **env), text=True).strip()


class StampTest(unittest.TestCase):
    @unittest.skipIf(sys.platform == "win32", "Windows ignores most TZ names")
    def test_the_local_zone_with_its_offset(self):
        self.assertEqual(stamp(TZ="America/Chicago"), "2026-01-15 06:00:00.000 -06:00")
        self.assertEqual(stamp(TZ="Asia/Kolkata"), "2026-01-15 17:30:00.000 +05:30")
        self.assertEqual(stamp(TZ="Pacific/Kiritimati"), "2026-01-16 02:00:00.000 +14:00")

    def test_utc_only_when_asked(self):
        self.assertEqual(stamp(TZ="America/Chicago", LOG_UTC="1"), "2026-01-15 12:00:00.000 +00:00")

    def test_the_automatic_start_can_ask_for_utc(self):
        def printed(*args):
            command = ["node", os.path.join(ROOT, "scripts", "service.js"), "print", "--platform", "linux",
                       "--no-tunnel"] + list(args)
            return subprocess.check_output(command, text=True)
        self.assertNotIn("LOG_UTC", printed())
        self.assertIn("LOG_UTC=1", printed("--utc-logs"))


class ServerLogTest(ServerCase):
    def test_request_lines_carry_a_local_time_stamp(self):
        self.notify(title="logged")
        with open(self.log) as f:
            lines = f.read().splitlines()
        self.assertTrue(any(re.match(STAMP + r" \S+ POST /api/notify 200$", line) for line in lines), lines)
        self.assertFalse([line for line in lines if re.match(r"\d{4}-\d\d-\d\dT[\d:.]+Z ", line)], lines)


if __name__ == "__main__":
    unittest.main()
