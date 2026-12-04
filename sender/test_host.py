"""Tests for host.js (tunnel health, keeping awake, the address finder) and scripts/service.js.

A fake cloudflared and a local mailbox stand in for the internet. Run: npm test
"""

import hashlib
import hmac
import json
import os
import subprocess
import sys
import time
import unittest

import fake_tunnel
from harness import PAIR, ROOT, ServerCase, unix_only

NONCE = "abcdefgh-12345678"

OPEN_SEALED = """const c=require('crypto');const [k,b]=process.argv.slice(1);const d=Buffer.from(b,'base64');
const x=c.createDecipheriv('aes-256-gcm',Buffer.from(k,'base64'),d.subarray(0,12));x.setAuthTag(d.subarray(-16));
console.log(Buffer.concat([x.update(d.subarray(12,-16)),x.final()]).toString())"""


class HostCase(ServerCase):
    def setUp(self):
        self.stop_server()
        super().setUp()
        self.mailbox = fake_tunnel.Mailbox()
        self.addCleanup(self.mailbox.close)
        self.runs_file = os.path.join(self.dir, "tunnel-runs.json")
        if os.path.exists(self.runs_file):
            os.remove(self.runs_file)

    def tearDown(self):
        self.stop_server()
        self.start_server()

    def serve(self, plan="self", **extra):
        self.stop_server()
        env = {"TUNNEL": "quick", "CLOUDFLARED": fake_tunnel.install(self.dir), "TUNNEL_PATTERN": fake_tunnel.PATTERN,
               "CHECK_SECONDS": "0.3", "CHECK_CONTROL": self.url + "/api/health", "FINDER_MAILBOX": self.mailbox.url,
               "FAKE_TUNNEL_STATE": self.runs_file, "FAKE_TUNNEL_PLAN": plan}
        env.update(extra)
        self.start_server(**env)

    def status(self):
        return self.inbox()["server"]

    def until(self, check, seconds=15):
        end = time.time() + seconds
        while time.time() < end:
            value = check()
            if value:
                return value
            time.sleep(0.1)
        self.fail("waited too long; status: {}".format(self.status()))

    def up(self):
        return self.until(lambda: self.status()["tunnel"]["state"] == "up" and self.status()["tunnel"])

    def runs(self):
        with open(self.runs_file) as f:
            return json.load(f)

    def finder(self, enabled=None, code=PAIR):
        body = {"pairCode": code}
        if enabled is not None:
            body["enabled"] = enabled
        status, _, text = self.request("/api/finder", body)
        return status, json.loads(text)

    def opened(self, key, body):
        return json.loads(subprocess.check_output(["node", "-e", OPEN_SEALED, key, body], text=True))

    def new_address(self, code=PAIR):
        return self.request("/api/tunnel/restart", {"pairCode": code})[0]


@unix_only
class TunnelTest(HostCase):
    def test_tunnel_comes_up_and_is_reported(self):
        self.serve()
        tunnel = self.up()
        self.assertEqual((tunnel["mode"], tunnel["url"], tunnel["restarts"]), ("quick", self.url, 0))
        self.assertTrue(tunnel["checkedAt"])
        self.assertTrue(self.status()["name"])

    def test_a_tunnel_that_stops_is_started_again(self):
        self.serve("exit,exit,self")
        self.assertEqual(self.up()["restarts"], 2)

    def test_a_tunnel_that_does_not_answer_is_replaced(self):
        self.serve("http://127.0.0.1:1,self")
        self.assertGreaterEqual(self.up()["restarts"], 1)

    def test_a_tunnel_is_kept_while_the_internet_is_out(self):
        self.serve("http://127.0.0.1:1", CHECK_CONTROL="http://127.0.0.1:1")
        self.until(lambda: self.status()["tunnel"]["state"] == "down")
        time.sleep(2)
        self.assertEqual((self.status()["tunnel"]["restarts"], len(self.runs())), (0, 1))

    def test_stopping_the_server_stops_the_tunnel(self):
        self.serve()
        self.up()
        pid = self.runs()[-1]
        self.stop_server()

        def gone():
            try:
                os.kill(pid, 0)
            except OSError:
                return True
        end = time.time() + 5
        while not gone() and time.time() < end:
            time.sleep(0.1)
        self.assertTrue(gone())
        self.start_server()

    def test_your_own_address_is_checked_but_never_restarted(self):
        self.stop_server()
        self.start_server(PUBLIC_URL=self.url, CHECK_SECONDS="0.3")
        self.assertEqual(self.up()["mode"], "external")
        self.assertEqual(self.new_address(), 409)
        self.stop_server()
        self.start_server(PUBLIC_URL="http://127.0.0.1:1", CHECK_SECONDS="0.3")
        self.until(lambda: self.status()["tunnel"]["state"] == "down")
        self.assertFalse(os.path.exists(self.runs_file))

    def test_without_a_tunnel_nothing_extra_runs(self):
        self.stop_server()
        self.start_server()
        status = self.status()
        self.assertEqual((status["tunnel"]["state"], status["keepsAwake"], status["finder"]),
                         ("off", False, {"enabled": False, "available": False}))
        self.assertEqual(self.finder(True)[0], 409)
        self.assertEqual(self.new_address(), 409)

    @unittest.skipUnless(sys.platform == "darwin", "macOS only")
    def test_keeps_the_mac_awake_only_while_running(self):
        self.serve(KEEP_AWAKE="1")
        self.assertTrue(self.status()["keepsAwake"])
        pattern = "caffeinate -i -s -w {}".format(self.server.pid)
        find = lambda: subprocess.run(["pgrep", "-f", pattern], capture_output=True, check=False).returncode == 0
        self.assertTrue(find())
        self.stop_server()
        time.sleep(1)
        self.assertFalse(find())
        self.start_server()


@unix_only
class FinderTest(HostCase):
    def test_nothing_is_posted_until_it_is_turned_on(self):
        self.serve()
        self.up()
        time.sleep(1)
        self.assertEqual(self.mailbox.posts, [])
        self.assertEqual(self.request("/api/hello?nonce=" + NONCE)[0], 404)
        self.assertEqual(self.finder(True, code="wrong")[0], 403)
        self.assertEqual(self.mailbox.posts, [])

    def test_the_posted_address_is_encrypted_and_provable(self):
        self.serve()
        self.up()
        status, finder = self.finder(True)
        self.assertEqual((status, finder["enabled"]), (200, True))
        topic, body = self.mailbox.posts[-1]
        self.assertEqual(finder["url"], "{}/{}".format(self.mailbox.url, topic))
        self.assertGreaterEqual(len(topic), 40)
        self.assertNotIn("127.0.0.1", body)
        self.assertEqual(self.opened(finder["key"], body)["url"], self.url)
        proof = json.loads(self.request("/api/hello?nonce=" + NONCE)[2])["proof"]
        import base64
        expected = hmac.new(base64.b64decode(finder["key"]), b"si-notify-hello|" + NONCE.encode(), hashlib.sha256)
        self.assertEqual(proof, expected.hexdigest())
        self.assertEqual(self.request("/api/hello?nonce=short")[0], 404)
        self.assertEqual(self.finder()[1]["key"], finder["key"], "asking again changes nothing")
        with open(self.log) as f:
            log = f.read()
        self.assertNotIn(finder["key"], log)
        self.assertNotIn(topic, log)

    def test_turning_it_off_forgets_the_key(self):
        self.serve()
        self.up()
        first = self.finder(True)[1]
        self.assertEqual(self.finder(False)[1], {"ok": True, "enabled": False})
        self.assertFalse(os.path.exists(self.data_file("finder.json")))
        self.assertEqual(self.request("/api/hello?nonce=" + NONCE)[0], 404)
        self.assertNotEqual(self.finder(True)[1]["key"], first["key"])

    def test_asking_for_a_new_address(self):
        self.serve("self,self2", MIN_RESTART_SECONDS="0")
        self.up()
        self.assertEqual(self.new_address(), 409, "without the finder the app would be cut off")
        finder = self.finder(True)[1]
        self.assertEqual(self.new_address(code="wrong"), 403)
        self.assertEqual(self.new_address(), 200)
        moved = self.url.replace("127.0.0.1", "localhost")
        self.until(lambda: self.status()["tunnel"]["url"] == moved)
        self.until(lambda: self.opened(finder["key"], self.mailbox.posts[-1][1])["url"] == moved)

    def test_a_new_address_cannot_be_asked_for_over_and_over(self):
        self.serve(MIN_RESTART_SECONDS="60")
        self.up()
        self.finder(True)
        self.assertEqual(self.new_address(), 429)


class ServiceTest(unittest.TestCase):
    def printed(self, *args):
        return subprocess.run(["node", os.path.join(ROOT, "scripts", "service.js"), "print"] + list(args),
                              capture_output=True, text=True, timeout=30, check=False)

    def test_each_system_gets_a_start_up_entry(self):
        for platform, marks in (("darwin", ("<key>RunAtLoad</key><true/>", "<key>KeepAlive</key><true/>")),
                                ("linux", ("Restart=always", "WantedBy=default.target")),
                                ("win32", (":again", 'set "TUNNEL=quick"'))):
            result = self.printed("--platform", platform, "--lan")
            self.assertEqual(result.returncode, 0, result.stderr)
            for mark in marks + ("TUNNEL", "KEEP_AWAKE", "LAN", "server.js"):
                self.assertIn(mark, result.stdout, platform)
            self.assertNotIn("notifyToken", result.stdout)
            self.assertNotIn("pairCode", result.stdout)

    def test_own_address_replaces_the_tunnel(self):
        out = self.printed("--platform", "linux", "--public-url", "https://push.example.com").stdout
        self.assertIn("PUBLIC_URL=https://push.example.com", out)
        self.assertNotIn("TUNNEL=quick", out)
        self.assertEqual(self.printed("--public-url", 'https://x"; rm').returncode, 1)

    @unittest.skipUnless(sys.platform == "darwin", "macOS only")
    def test_the_mac_entry_is_well_formed(self):
        out = self.printed("--lan").stdout
        self.assertEqual(subprocess.run(["plutil", "-lint", "-"], input=out, text=True, capture_output=True, check=False).returncode, 0)


if __name__ == "__main__":
    unittest.main()
