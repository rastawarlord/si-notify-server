"""Tests for the weaknesses found in the 2026-12-04 security review, against a throwaway server."""

import json
import os
import stat
import subprocess
import time
import unittest

from harness import PAIR, ROOT, TOKEN, ServerCase


class Guessing(ServerCase):
    def code(self, value, caller=None):
        headers = {"x-pair-code": value}
        if caller:
            headers["cf-connecting-ip"] = caller
        return self.request("/api/messages", headers=headers)[0]


class UntrustedHeaderTest(Guessing):
    """Without a Cloudflare tunnel, nobody can choose which address their guesses are counted against."""

    def test_a_made_up_caller_header_gets_no_extra_tries(self):
        statuses = [self.code("nope", "198.51.100.{}".format(n)) for n in range(1, 9)]
        self.assertEqual(statuses, [403] * 4 + [429] * 4)


class ManyAddressesTest(Guessing):
    @classmethod
    def start_server(cls, **extra):
        super().start_server(TRUST_CLOUDFLARE="1", **extra)

    def spray(self):
        """50 wrong codes, five from each of ten addresses."""
        for address in range(1, 11):
            for _ in range(5):
                self.code("nope", "198.51.100.{}".format(address))

    def test_after_50_wrong_codes_only_addresses_that_signed_in_before_may_try(self):
        self.assertEqual(self.code(PAIR, "203.0.113.1"), 200)
        self.spray()
        self.assertEqual(self.code(PAIR, "203.0.113.99"), 429)
        self.assertEqual(self.code("nope", "203.0.113.98"), 429)
        self.assertEqual(self.code(PAIR, "203.0.113.1"), 200)

    def test_the_pause_ends_after_five_hours(self):
        self.spray()
        path = self.data_file("guesses.json")
        with open(path) as f:
            guesses = json.load(f)
        with open(path, "w") as f:
            json.dump([at - (5 * 3600 * 1000 + 1000) for at in guesses], f)
        self.assertEqual(self.code(PAIR, "203.0.113.99"), 200)

    def test_the_new_files_are_private(self):
        self.code(PAIR, "203.0.113.1")
        self.code("nope", "203.0.113.2")
        for name in ("known.json", "guesses.json"):
            self.assertEqual(stat.S_IMODE(os.stat(self.data_file(name)).st_mode), 0o600, name)


class BrowserHeadersTest(ServerCase):
    def test_every_reply_carries_the_protective_headers(self):
        for path in ("/", "/words.js", "/sw.js", "/api/health", "/nothing-here"):
            headers = self.request(path)[1]
            self.assertEqual(headers.get("x-content-type-options"), "nosniff", path)
            self.assertEqual(headers.get("x-frame-options"), "DENY", path)
            self.assertEqual(headers.get("referrer-policy"), "no-referrer", path)
            self.assertIn("max-age=", headers.get("strict-transport-security", ""), path)
            self.assertIn("frame-ancestors 'none'", headers.get("content-security-policy", ""), path)

    def test_the_page_allows_only_its_own_scripts(self):
        policy = self.request("/")[1]["content-security-policy"]
        scripts = next(part for part in policy.split(";") if part.strip().startswith("script-src"))
        self.assertIn("'sha256-", scripts)
        self.assertNotIn("unsafe", scripts)


class SubscriptionLimitsTest(ServerCase):
    def subscribe(self, endpoint):
        subscription = {"endpoint": endpoint, "keys": {"p256dh": "a", "auth": "b"}}
        status, _, body = self.request("/api/subscribe", {"pairCode": PAIR, "subscription": subscription})
        return status, json.loads(body)

    def test_only_known_push_services_are_accepted(self):
        for bad in ("https://127.0.0.1/x", "https://192.168.1.1/x", "https://localhost/x", "https://example.com/x",
                    "https://web.push.apple.com.evil.example/x", "https://evilpush.apple.com/x",
                    "https://user@127.0.0.1/x", "https://[::1]/x"):
            self.assertEqual(self.subscribe(bad)[0], 400, bad)
        for good in ("https://web.push.apple.com/a", "https://fcm.googleapis.com/b",
                     "https://updates.push.services.mozilla.com/c", "https://wns2-par02p.notify.windows.com/d"):
            self.assertEqual(self.subscribe(good)[0], 200, good)

    def test_only_the_newest_20_are_kept(self):
        for number in range(25):
            reply = self.subscribe("https://web.push.apple.com/{}".format(number))[1]
        self.assertEqual(reply["subscriptions"], 20)
        with open(self.data_file("subscriptions.json")) as f:
            kept = [s["endpoint"].rsplit("/", 1)[1] for s in json.load(f)]
        self.assertEqual((kept[0], kept[-1]), ("5", "24"))


class HelperScriptsTest(ServerCase):
    def test_the_token_never_appears_on_a_command_line(self):
        record = os.path.join(self.dir, "curl-seen")
        stand_in = os.path.join(self.dir, "bin")
        os.makedirs(stand_in, exist_ok=True)
        with open(os.path.join(stand_in, "curl"), "w") as f:
            f.write('#!/bin/sh\nprintf "%s\\n" "$@" > "{0}.args"\ncat > "{0}.input"\n'.format(record))
        os.chmod(os.path.join(stand_in, "curl"), 0o755)
        env = dict(self.env, PORT=str(self.port), PATH=stand_in + os.pathsep + self.env["PATH"])
        for script, args in (("notify.sh", ("Title", "Body")), ("status.sh", ("Tool", "ok"))):
            result = subprocess.run(["bash", os.path.join(ROOT, "scripts", script)] + list(args),
                                    capture_output=True, text=True, timeout=30, env=env, check=False)
            self.assertEqual(result.returncode, 0, result.stderr)
            with open(record + ".args") as f:
                self.assertNotIn(TOKEN, f.read(), script)
            with open(record + ".input") as f:
                self.assertIn(TOKEN, f.read(), script)

    def test_the_status_stamp_does_not_follow_a_link(self):
        victim = os.path.join(self.dir, "victim")
        with open(victim, "w") as f:
            f.write("untouched")
        stamp = os.path.join(self.dir, "si-notify-{}-Test---Claude-Code".format(os.getuid()))
        os.symlink(victim, stamp)
        old = time.time() - 3600
        os.utime(victim, (old, old))
        self.sender("hook", "claude-code", stdin=json.dumps({"hook_event_name": "PostToolUse"}))
        self.assertEqual(self.inbox()["connections"][0]["status"], "working")
        with open(victim) as f:
            self.assertEqual(f.read(), "untouched")


class HostileInputTest(ServerCase):
    """Found by stress testing on 2026-12-04: these were answered with a server error and a stack trace."""

    def test_an_address_that_cannot_be_read_is_a_bad_request(self):
        for path in ("//", "//[", "///"):
            self.assertEqual(self.request(path)[0], 400, path)
        self.assertEqual(self.request("/api/health")[0], 200)

    def test_values_that_cannot_become_text_are_no_server_error(self):
        trap = {"toString": 1, "valueOf": 1}
        token = {"x-notify-token": TOKEN}
        calls = [("/api/notify", {"title": trap, "body": trap, "source": trap}, token),
                 ("/api/status", {"source": trap, "status": trap}, token),
                 ("/api/messages/ack", {"pairCode": trap}, {}),
                 ("/api/messages/ack", {"pairCode": PAIR, "ids": [trap, [trap]]}, {}),
                 ("/api/mute", {"pairCode": PAIR, "sender": trap, "muted": True}, {}),
                 ("/api/quiet", {"pairCode": PAIR, "on": True, "start": trap, "end": "07:00", "timeZone": trap}, {})]
        for path, body, headers in calls:
            self.assertLess(self.request(path, body, headers)[0], 500, (path, body))
        with open(self.log) as f:
            self.assertNotIn("TypeError", f.read())


if __name__ == "__main__":
    unittest.main()
