"""End-to-end tests for server.js and the shell helpers, against a throwaway copy of the server.

Run: npm test
"""

import datetime
import json
import os
import shutil
import socket
import subprocess
import time
import unittest

from harness import PAIR, ROOT, TOKEN, ServerCase, free_port, unix_only


def lan_address():
    """This machine's private IPv4 address, or None when it is on no home network."""
    script = ("const n=Object.values(require('os').networkInterfaces()).flat().find(n=>n.family==='IPv4'&&!n.internal"
              "&&/^(10\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[01])\\.)/.test(n.address));console.log(n?n.address:'')")
    return subprocess.check_output(["node", "-e", script], text=True).strip() or None


def reachable(host, port):
    try:
        socket.create_connection((host, port), timeout=2).close()
        return True
    except OSError:
        return False


class PagesTest(ServerCase):
    def test_health_key_and_web_pages(self):
        self.assertEqual(json.loads(self.request("/api/health")[2]), {"ok": True})
        self.assertEqual(json.loads(self.request("/api/vapid-public-key")[2]), {"key": self.keys["publicKey"]})
        for path, kind in (("/", "text/html"), ("/sw.js", "text/javascript"),
                           ("/manifest.webmanifest", "application/manifest+json")):
            status, headers, body = self.request(path)
            self.assertEqual(status, 200, path)
            self.assertIn(kind, headers["content-type"])
            self.assertTrue(body)

    def test_unknown_paths_and_files_are_not_served(self):
        for path in ("/nothing", "/server.js", "/data/messages.json", "/../package.json"):
            self.assertEqual(self.request(path)[0], 404, path)


class MessagesTest(ServerCase):
    def test_newest_first_and_acknowledge(self):
        self.notify(title="First")
        self.notify(title="Second", body="details")
        inbox = self.inbox()
        self.assertEqual([m["title"] for m in inbox["messages"]], ["Second", "First"])
        self.assertEqual(inbox["unacked"], 2)
        first = inbox["messages"][1]["id"]
        status, _, body = self.request("/api/messages/ack", {"pairCode": PAIR, "ids": [first]})
        self.assertEqual((status, json.loads(body)["unacked"]), (200, 1))
        self.assertEqual([m["acked"] for m in self.inbox()["messages"]], [False, True])
        self.request("/api/messages/ack", {"pairCode": PAIR, "all": True})
        self.assertEqual(self.inbox()["unacked"], 0)

    def test_clear_all_needs_the_code_and_keeps_connections(self):
        self.notify(title="First", source="Bot")
        self.notify(title="Second")
        self.assertEqual(self.request("/api/messages/clear", {"pairCode": "wrong"})[0], 403)
        self.assertEqual(len(self.inbox()["messages"]), 2)
        status, _, body = self.request("/api/messages/clear", {"pairCode": PAIR})
        self.assertEqual((status, json.loads(body)["unacked"]), (200, 0))
        inbox = self.inbox()
        self.assertEqual((inbox["messages"], inbox["unacked"], len(inbox["connections"])), ([], 0, 1))
        self.notify(title="After")
        self.assertEqual([m["title"] for m in self.inbox()["messages"]], ["After"])

    def test_clear_with_ids_keeps_messages_the_user_has_not_seen(self):
        self.notify(title="Seen")
        seen = [m["id"] for m in self.inbox()["messages"]]
        self.notify(title="Arrived later")
        status, _, body = self.request("/api/messages/clear", {"pairCode": PAIR, "ids": seen})
        self.assertEqual((status, json.loads(body)["unacked"]), (200, 1))
        self.assertEqual([m["title"] for m in self.inbox()["messages"]], ["Arrived later"])
        self.assertEqual(self.request("/api/messages/clear", {"pairCode": PAIR, "ids": []})[0], 200)
        self.assertEqual(len(self.inbox()["messages"]), 1)

    def trash(self):
        status, _, body = self.request("/api/trash", headers={"x-pair-code": PAIR})
        self.assertEqual(status, 200, body)
        return json.loads(body)

    def post_ids(self, path, ids, code=PAIR):
        status, _, body = self.request(path, {"pairCode": code, "ids": ids})
        return status, json.loads(body)

    def test_cleared_messages_go_to_the_trash_and_come_back(self):
        self.notify(title="Old")
        self.notify(title="New")
        ids = [m["id"] for m in self.inbox()["messages"]]
        self.post_ids("/api/messages/clear", ids)
        trash = self.trash()
        self.assertEqual((trash["keepDays"], sorted(m["title"] for m in trash["messages"])), (30, ["New", "Old"]))
        self.assertTrue(all(m["deletedAt"] for m in trash["messages"]))
        self.assertEqual(self.inbox()["trash"], 2)
        self.assertEqual(self.post_ids("/api/trash/restore", ids)[1]["restored"], 2)
        inbox = self.inbox()
        self.assertEqual(([m["title"] for m in inbox["messages"]], inbox["unacked"], inbox["trash"]), (["New", "Old"], 2, 0))
        self.assertNotIn("deletedAt", inbox["messages"][0])

    def test_delete_forever(self):
        self.notify(title="Keep")
        self.notify(title="Gone")
        self.request("/api/messages/clear", {"pairCode": PAIR})
        gone = [m["id"] for m in self.trash()["messages"] if m["title"] == "Gone"]
        self.assertEqual(self.post_ids("/api/trash/delete", gone)[1]["deleted"], 1)
        self.assertEqual([m["title"] for m in self.trash()["messages"]], ["Keep"])
        with open(self.data_file("trash.json")) as f:
            self.assertNotIn("Gone", f.read())

    def test_trash_needs_the_code_and_names_its_messages(self):
        self.notify(title="Safe")
        self.request("/api/messages/clear", {"pairCode": PAIR})
        ids = [m["id"] for m in self.trash()["messages"]]
        self.assertEqual(self.request("/api/trash", headers={"x-pair-code": "wrong"})[0], 403)
        for path in ("/api/trash/restore", "/api/trash/delete"):
            self.assertEqual(self.post_ids(path, ids, code="wrong")[0], 403)
            self.assertEqual(self.request(path, {"pairCode": PAIR})[0], 400)
        self.assertEqual(len(self.trash()["messages"]), 1)

    def test_trash_is_emptied_after_30_days(self):
        self.notify(title="Expired")
        self.notify(title="Recent")
        self.request("/api/messages/clear", {"pairCode": PAIR})
        with open(self.data_file("trash.json")) as f:
            trash = json.load(f)
        for message in trash:
            days = 31 if message["title"] == "Expired" else 29
            then = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)
            message["deletedAt"] = then.strftime("%Y-%m-%dT%H:%M:%S.000Z")
        with open(self.data_file("trash.json"), "w") as f:
            json.dump(trash, f)
        self.assertEqual([m["title"] for m in self.trash()["messages"]], ["Recent"])
        with open(self.data_file("trash.json")) as f:
            self.assertNotIn("Expired", f.read())

    def test_restoring_into_a_full_inbox_loses_nothing(self):
        self.notify(title="Cleared")
        self.request("/api/messages/clear", {"pairCode": PAIR})
        ids = [m["id"] for m in self.trash()["messages"]]
        for number in range(200):
            self.notify(title=str(number))
        reply = self.post_ids("/api/trash/restore", ids)[1]
        self.assertEqual((reply["restored"], reply["kept"]), (0, 1))
        self.assertEqual((len(self.inbox()["messages"]), len(self.trash()["messages"])), (200, 1))

    def test_tunnel_traffic_is_counted(self):
        def per_minute():
            return self.inbox()["server"]["tunnel"]["perMinute"]
        before = per_minute()
        through = {"cf-connecting-ip": "203.0.113.9"}
        for _ in range(3):
            self.request("/api/vapid-public-key", headers=through)
        self.request("/api/health", headers=through)
        self.request("/api/vapid-public-key")
        self.assertEqual(per_minute() - before, 3)

    def test_defaults_and_limits(self):
        self.notify()
        self.assertEqual(self.inbox()["messages"][0]["title"], "Task finished")
        self.notify(title="t" * 500, body="b" * 5000, source="s" * 100)
        message = self.inbox()["messages"][0]
        self.assertEqual((len(message["title"]), len(message["body"]), len(message["source"])), (120, 1000, 40))

    def test_only_the_newest_200_are_kept(self):
        for number in range(205):
            self.notify(title=str(number))
        titles = [m["title"] for m in self.inbox()["messages"]]
        self.assertEqual((len(titles), titles[0], titles[-1]), (200, "204", "5"))

    def test_loopback_messages_count_as_secure(self):
        self.notify(source="Local")
        inbox = self.inbox()
        self.assertTrue(inbox["messages"][0]["secure"])
        self.assertTrue(inbox["connections"][0]["secure"])

    def test_data_files_are_private(self):
        self.notify(source="Bot")
        self.request("/api/messages", headers={"x-pair-code": "wrong"})
        for name in ("messages.json", "connections.json", "lockouts.json"):
            self.assertPrivate(self.data_file(name))


class ConnectionsTest(ServerCase):
    def status(self, **fields):
        return self.request("/api/status", fields, {"x-notify-token": TOKEN})[0]

    def test_status_updates_one_bubble_without_a_message(self):
        for state in ("working", "waiting", "error", "ok"):
            self.assertEqual(self.status(source="Bot", status=state), 200)
            inbox = self.inbox()
            self.assertEqual([(c["name"], c["status"]) for c in inbox["connections"]], [("Bot", state)])
            self.assertEqual(inbox["messages"], [])

    def test_status_needs_a_name_a_known_state_and_the_token(self):
        self.assertEqual(self.status(status="ok"), 400)
        self.assertEqual(self.status(source="Bot", status="sleeping"), 400)
        self.assertEqual(self.request("/api/status", {"source": "Bot"})[0], 403)
        self.assertEqual(self.request("/api/notify", {"title": "x"}, {"x-notify-token": PAIR})[0], 403)

    def test_only_50_connections_are_kept(self):
        for number in range(55):
            self.status(source="Tool {}".format(number))
        names = {c["name"] for c in self.inbox()["connections"]}
        self.assertEqual(len(names), 50)
        self.assertIn("Tool 54", names)
        self.assertNotIn("Tool 0", names)


class SubscribeTest(ServerCase):
    @classmethod
    def start_server(cls, **extra):
        super().start_server(PUSH_HOSTS="127.0.0.1", **extra)  # The pretend push service below.

    def subscription(self):
        # Port 1 refuses at once, so nothing leaves this machine.
        return {"endpoint": "https://127.0.0.1:1/push", "keys": {"p256dh": self.keys["publicKey"],
                                                                  "auth": "MDEyMzQ1Njc4OWFiY2RlZg"}}

    def test_subscribe_checks_code_and_shape_and_does_not_duplicate(self):
        good = {"pairCode": PAIR, "subscription": self.subscription()}
        self.assertEqual(self.request("/api/subscribe", dict(good, pairCode="wrong"))[0], 403)
        for bad in (None, {"endpoint": "http://example.com", "keys": {}}, {"endpoint": "https://example.com"}):
            self.assertEqual(self.request("/api/subscribe", dict(good, subscription=bad))[0], 400, bad)
        for _ in range(2):
            status, _, body = self.request("/api/subscribe", good)
            self.assertEqual((status, json.loads(body)["subscriptions"]), (200, 1))
        # A push that fails for a passing reason keeps the subscription, and the message is still saved.
        result = self.notify(title="Kept")
        self.assertEqual((result["sent"], result["removed"], result["subscriptions"], result["ok"]),
                         (0, 0, 1, False))
        self.assertEqual(self.inbox()["messages"][0]["title"], "Kept")


class BadInputTest(ServerCase):
    def test_bad_bodies_are_refused_and_the_server_stays_up(self):
        headers = {"x-notify-token": TOKEN, "content-type": "application/json"}
        for body in ("[1]", "null", "5", '"text"', "{broken"):
            self.assertEqual(self.request("/api/notify", body, headers)[0], 400, body)
        self.assertEqual(self.request("/api/notify", "x" * 70000, headers)[0], 413)
        self.assertEqual(self.request("/api/messages/ack", "null", {"content-type": "application/json"})[0], 400)
        self.assertEqual(self.request("/api/health")[0], 200)

    def test_request_log_holds_no_codes_tokens_or_text(self):
        self.notify(title="SECRET-TITLE", body="SECRET-BODY")
        self.request("/api/messages?code=SECRET-QUERY", headers={"x-pair-code": "SECRET-GUESS"})
        self.inbox()
        # A line is written after its answer has been sent, so it can arrive a moment after the answer.
        deadline = time.time() + 5
        while True:
            with open(self.log) as f:
                log = f.read()
            if "GET /api/messages 200" in log or time.time() > deadline:
                break
            time.sleep(0.05)
        self.assertIn("GET /api/messages 200", log)
        self.assertIn("POST /api/notify 200", log)
        for secret in ("SECRET", TOKEN, PAIR):
            self.assertNotIn(secret, log)


class LockoutFileTest(ServerCase):
    def guess(self, code):
        return self.request("/api/messages", headers={"x-pair-code": code})[0]

    def test_block_survives_a_restart_and_unlock_lifts_it(self):
        self.assertEqual([self.guess("nope") for _ in range(5)], [403] * 4 + [429])
        self.stop_server()
        self.start_server()
        self.assertEqual(self.guess(PAIR), 429)
        subprocess.run([shutil.which("npm"), "run", "--silent", "unlock"], cwd=self.dir, env=self.env, check=True)
        self.assertEqual(self.guess(PAIR), 200)


class ScriptsTest(ServerCase):
    def script(self, name, *args):
        return subprocess.run(["bash", os.path.join(ROOT, "scripts", name)] + list(args), capture_output=True,
                              text=True, timeout=30, env=dict(self.env, PORT=str(self.port)), check=False)

    @unix_only
    def test_notify_and_status_helpers(self):
        result = self.script("status.sh", "Script", "working")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.inbox()["connections"][0]["status"], "working")
        result = self.script("notify.sh", 'Quotes " and $HOME', "line", "Script", "error")
        self.assertEqual(result.returncode, 0, result.stderr)
        inbox = self.inbox()
        self.assertEqual(inbox["messages"][0]["title"], 'Quotes " and $HOME')
        self.assertEqual(inbox["connections"][0]["status"], "error")
        self.assertNotIn(TOKEN, result.stdout + result.stderr)

    def test_setup_writes_a_private_file_once(self):
        home = os.path.join(self.dir, "fresh-home")
        env = dict(self.env, HOME=home, USERPROFILE=home, NODE_PATH=os.path.join(ROOT, "node_modules"))
        run = lambda code: subprocess.run(["node", os.path.join(ROOT, "scripts", "setup.js")], input=code,
                                          capture_output=True, text=True, timeout=30, env=env, check=False)
        path = os.path.join(home, ".config", "secrets", "si-notify.json")
        self.assertEqual(run("abc\n").returncode, 1)
        self.assertFalse(os.path.exists(path))
        result = run("long-enough-code\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertPrivate(path)
        with open(path) as f:
            saved = json.load(f)
        self.assertNotIn(saved["notifyToken"], result.stdout)
        self.assertNotIn("long-enough-code", result.stdout.split("iPhone): ")[-1])
        self.assertIn("Nothing changed", run("another-code\n").stdout)


class HomeNetworkTest(ServerCase):
    def setUp(self):
        super().setUp()
        self.address = lan_address()
        if not self.address:
            self.skipTest("this machine has no home network address")

    def test_off_by_default_on_with_lan(self):
        self.assertFalse(reachable(self.address, self.port))
        cls = type(self)
        port = free_port()
        server = subprocess.Popen(["node", "server.js"], cwd=cls.dir, stdout=subprocess.PIPE, text=True,
                                  env=dict(cls.env, PORT=str(port), LAN="1"))
        try:
            self.assertIn("listening", server.stdout.readline())
            self.assertIn("not encrypted", server.stdout.readline())
            status = self.request("/api/health", url="http://{}:{}".format(self.address, port))[0]
            self.assertEqual(status, 200)
        finally:
            server.terminate()
            server.wait()
            server.stdout.close()


if __name__ == "__main__":
    unittest.main()
