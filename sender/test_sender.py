"""End-to-end tests: sender/si_push.py against a throwaway copy of the server.

Run: python3 -m unittest discover sender
It uses a temporary HOME with made-up secrets, so the real secrets, messages and phones are not touched.
"""

import concurrent.futures
import json
import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SENDER = os.path.join(ROOT, "sender", "si_push.py")
TOKEN, PAIR = "test-token", "test-pair-code"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class SenderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp()
        shutil.copy(os.path.join(ROOT, "server.js"), cls.dir)
        os.symlink(os.path.join(ROOT, "node_modules"), os.path.join(cls.dir, "node_modules"))
        cls.home = os.path.join(cls.dir, "home")
        secrets = os.path.join(cls.home, ".config", "secrets")
        os.makedirs(secrets)
        keys = json.loads(subprocess.check_output(
            ["node", "-e", "console.log(JSON.stringify(require('web-push').generateVAPIDKeys()))"], cwd=cls.dir))
        with open(os.path.join(secrets, "super-intelligent-push.json"), "w") as f:
            json.dump({"vapidPublic": keys["publicKey"], "vapidPrivate": keys["privateKey"],
                       "vapidSubject": "mailto:test@example.com", "notifyToken": TOKEN, "pairCode": PAIR}, f)
        port = free_port()
        cls.url = "http://127.0.0.1:{}".format(port)
        cls.env = {k: v for k, v in os.environ.items() if not k.startswith("SI_PUSH_")}
        cls.env.update(HOME=cls.home, USERPROFILE=cls.home, TMPDIR=cls.dir, SI_PUSH_URL=cls.url,
                       SI_PUSH_COMPUTER="Test")
        cls.server = subprocess.Popen(["node", "server.js"], cwd=cls.dir, stdout=subprocess.DEVNULL,
                                      env=dict(cls.env, PORT=str(port), LAN="0"))
        for _ in range(100):
            try:
                urllib.request.urlopen(cls.url + "/api/health", timeout=1)
                return
            except OSError:
                time.sleep(0.1)
        raise RuntimeError("server did not start")

    @classmethod
    def tearDownClass(cls):
        cls.server.terminate()
        cls.server.wait()
        shutil.rmtree(cls.dir)

    def setUp(self):
        for name in os.listdir(self.dir):
            if name.startswith("si-push-"):
                os.remove(os.path.join(self.dir, name))
        shutil.rmtree(os.path.join(self.dir, "data"), ignore_errors=True)

    def sender(self, *args, stdin="", **env):
        return subprocess.run([sys.executable, SENDER] + list(args), input=stdin, capture_output=True,
                              text=True, timeout=30, env=dict(self.env, **env), start_new_session=True)

    def inbox(self):
        request = urllib.request.Request(self.url + "/api/messages", headers={"x-pair-code": PAIR})
        with urllib.request.urlopen(request) as response:
            return json.load(response)

    def raw(self, path, data, headers):
        request = urllib.request.Request(self.url + path, data=data.encode(), headers=headers)
        try:
            with urllib.request.urlopen(request) as response:
                return response.status
        except urllib.error.HTTPError as err:
            err.close()
            return err.code

    def event(self, tool, name, **fields):
        fields.update(hook_event_name=name, cwd="/work/demo", prompt="PRIVATE-PROMPT",
                      prompt_response="PRIVATE-REPLY")
        result = self.sender("hook", tool, stdin=json.dumps(fields))
        self.assertEqual((result.returncode, result.stdout.strip()), (0, "{}"), result.stderr)
        return self.inbox()

    def test_send(self):
        self.assertEqual(self.sender("send", "Build done", "All passed", "--from", "Bot").returncode, 0)
        message = self.inbox()["messages"][0]
        self.assertEqual((message["title"], message["body"], message["source"]),
                         ("Build done", "All passed", "Test - Bot"))

    def test_claude_code_lifecycle(self):
        inbox = self.event("claude-code", "UserPromptSubmit")
        self.assertEqual((inbox["connections"][0]["status"], inbox["messages"]), ("working", []))
        inbox = self.event("claude-code", "Notification", notification_type="permission_prompt")
        self.assertEqual((inbox["connections"][0]["status"], inbox["messages"]), ("waiting", []))
        inbox = self.event("claude-code", "Notification", notification_type="idle_prompt")
        self.assertEqual(inbox["connections"][0]["status"], "waiting")
        inbox = self.event("claude-code", "Stop")
        self.assertEqual((inbox["messages"][0]["title"], inbox["messages"][0]["body"]), ("Task finished", "In demo"))
        inbox = self.event("claude-code", "StopFailure", error="rate_limit")
        self.assertEqual((inbox["messages"][0]["title"], inbox["connections"][0]["status"]), ("Task failed", "error"))
        self.assertNotIn("PRIVATE", json.dumps(inbox))

    def test_gemini_cli_lifecycle(self):
        self.assertEqual(self.event("gemini-cli", "BeforeAgent")["connections"][0]["status"], "working")
        inbox = self.event("gemini-cli", "Notification", notification_type="ToolPermission")
        self.assertEqual(inbox["connections"][0]["status"], "waiting")
        inbox = self.event("gemini-cli", "AfterAgent")
        self.assertEqual(inbox["messages"][0]["source"], "Test - Gemini CLI")
        self.assertNotIn("PRIVATE", json.dumps(inbox))

    def test_codex_notify(self):
        payload = {"type": "agent-turn-complete", "cwd": "C:\\work\\demo", "input-messages": ["PRIVATE-PROMPT"],
                   "last-assistant-message": "PRIVATE-REPLY"}
        self.assertEqual(self.sender("codex-notify", json.dumps(payload)).returncode, 0)
        inbox = self.inbox()
        self.assertEqual((inbox["messages"][0]["source"], inbox["messages"][0]["body"]), ("Test - Codex", "In demo"))
        self.assertNotIn("PRIVATE", json.dumps(inbox))

    def test_run(self):
        self.assertEqual(self.sender("run", "--", sys.executable, "-c", "pass", "--from", "x").returncode, 0)
        self.assertEqual(self.inbox()["messages"][0]["title"], "Task finished")
        self.assertEqual(self.sender("run", "--from", "Job", "--", sys.executable, "-c", "raise SystemExit(3)")
                         .returncode, 3)
        message = self.inbox()["messages"][0]
        self.assertEqual((message["title"], message["source"]), ("Task failed", "Test - Job"))
        self.assertIn("exited with 3", message["body"])

    def test_mcp(self):
        lines = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "Some App"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
             "params": {"name": "send_notification", "arguments": {"title": "From MCP", "body": "done"}}},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call",
             "params": {"name": "set_status", "arguments": {"status": "bogus"}}},
            {"jsonrpc": "2.0", "id": 5, "method": "resources/list"},
        ]
        result = self.sender("mcp", stdin="not json\n" + "".join(json.dumps(x) + "\n" for x in lines))
        replies = {r["id"]: r for r in map(json.loads, result.stdout.splitlines())}
        self.assertEqual(replies[None]["error"]["code"], -32700)
        self.assertEqual(replies[1]["result"]["serverInfo"]["name"], "si-push")
        self.assertEqual([t["name"] for t in replies[2]["result"]["tools"]], ["send_notification", "set_status"])
        self.assertNotIn("isError", replies[3]["result"])
        self.assertTrue(replies[4]["result"]["isError"])
        self.assertEqual(replies[5]["error"]["code"], -32601)
        self.assertEqual(self.inbox()["messages"][0]["source"], "Test - Some App")

    def test_other_formats_and_bearer_token(self):
        bearer = {"authorization": "Bearer " + TOKEN}
        self.assertEqual(self.raw("/api/notify?title=Plain&source=curl", "it is done",
                                  dict(bearer, **{"content-type": "text/plain"})), 200)
        self.assertEqual(self.raw("/api/notify", "title=Form&message=ok+now&source=hook",
                                  dict(bearer, **{"content-type": "application/x-www-form-urlencoded"})), 200)
        self.assertEqual(self.raw("/api/notify", '{"title":"Json","text":"from text"}',
                                  dict(bearer, **{"content-type": "application/json"})), 200)
        self.assertEqual([(m["title"], m["body"]) for m in self.inbox()["messages"]],
                         [("Json", "from text"), ("Form", "ok now"), ("Plain", "it is done")])
        self.assertEqual(self.raw("/api/status", "source=hook&status=working",
                                  dict(bearer, **{"content-type": "application/x-www-form-urlencoded"})), 200)
        self.assertEqual(self.raw("/api/notify", "{}", {"authorization": "Bearer wrong"}), 403)
        self.assertEqual(self.raw("/api/notify?token=" + TOKEN, "{}", {}), 403)
        self.assertEqual(self.raw("/api/notify", "not json", dict(bearer, **{"content-type": "application/json"})), 400)
        # urllib, like curl -d, labels data as a form unless told otherwise.
        self.assertEqual(self.raw("/api/notify", '{"title":"Unlabelled json"}', bearer), 200)
        self.assertEqual(self.inbox()["messages"][0]["title"], "Unlabelled json")
        self.assertEqual(self.raw("/api/notify", "Backup finished", bearer), 200)
        self.assertEqual(self.inbox()["messages"][0]["body"], "Backup finished")

    def pair(self, code, caller=None, path="/api/messages", body=None):
        headers = {"content-type": "application/json"}
        if code is not None:
            headers["x-pair-code"] = code
        if caller:
            headers["cf-connecting-ip"] = caller
        data = None if body is None else json.dumps(body).encode()
        try:
            with urllib.request.urlopen(urllib.request.Request(self.url + path, data=data, headers=headers)) as r:
                return r.status, None
        except urllib.error.HTTPError as err:
            err.close()
            return err.code, err.headers.get("retry-after")

    def test_five_wrong_codes_block_for_five_hours(self):
        self.assertEqual([self.pair("nope")[0] for _ in range(4)], [403] * 4)
        status, retry = self.pair("nope")
        self.assertEqual(status, 429)
        self.assertAlmostEqual(int(retry), 5 * 3600, delta=5)
        self.assertEqual(self.pair(PAIR)[0], 429)
        self.assertEqual(self.pair(None, path="/api/messages/ack", body={"pairCode": PAIR, "all": True})[0], 429)
        self.assertEqual(self.pair(None, path="/api/subscribe", body={"pairCode": PAIR})[0], 429)
        # Another caller behind the tunnel is not affected, and senders still work.
        self.assertEqual(self.pair(PAIR, "203.0.113.7")[0], 200)
        self.assertEqual(self.sender("send", "still works").returncode, 0)
        # After five hours the address may try again.
        path = os.path.join(self.dir, "data", "lockouts.json")
        with open(path) as f:
            locks = json.load(f)
        for entry in locks.values():
            entry["last"] -= 5 * 3600 * 1000 + 1000
        with open(path, "w") as f:
            json.dump(locks, f)
        self.assertEqual(self.pair(PAIR)[0], 200)

    def test_right_code_resets_the_count_and_missing_code_is_not_a_try(self):
        for _ in range(2):
            self.assertEqual([self.pair("nope")[0] for _ in range(4)], [403] * 4)
            self.assertEqual(self.pair(PAIR)[0], 200)
        self.assertEqual([self.pair(None)[0] for _ in range(8)], [403] * 8)
        self.assertEqual(self.pair(PAIR)[0], 200)

    def test_ipv6_callers_are_counted_by_network(self):
        for host in ("1", "2", "3", "4", "5"):
            self.pair("nope", "2001:db8:1:2::" + host)
        self.assertEqual(self.pair(PAIR, "2001:db8:1:2:aaaa:bbbb:cccc:dddd")[0], 429)
        self.assertEqual(self.pair(PAIR, "2001:db8:1:3::1")[0], 200)

    def test_simultaneous_guesses_get_no_extra_tries(self):
        with concurrent.futures.ThreadPoolExecutor(20) as pool:
            statuses = list(pool.map(
                lambda i: self.pair(None, path="/api/messages/ack", body={"pairCode": "guess{}".format(i)})[0],
                range(40)))
        self.assertEqual((statuses.count(403), statuses.count(429)), (4, 36))

    def test_failures_stay_quiet(self):
        stop = json.dumps({"hook_event_name": "Stop"})
        for env in ({"SI_PUSH_URL": "http://127.0.0.1:1"}, {"SI_PUSH_TOKEN": "wrong-secret-value"}):
            result = self.sender("hook", "claude-code", stdin=stop, **env)
            self.assertEqual((result.returncode, result.stdout.strip()), (0, "{}"))
            self.assertNotIn("wrong-secret-value", result.stdout + result.stderr)
        self.assertEqual(self.sender("hook", "claude-code", stdin="garbage").stdout.strip(), "{}")
        self.assertEqual(self.sender("send", "x", SI_PUSH_URL="ftp://example.com").returncode, 1)

    def test_setup_saves_a_private_file(self):
        result = self.sender("setup", stdin="http://192.168.1.5:8787\ntyped-token\nLaptop\n")
        path = os.path.join(self.home, ".config", "secrets", "si-push-sender.json")
        self.addCleanup(os.remove, path)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("not encrypted", result.stdout)
        self.assertNotIn("typed-token", result.stdout)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)

    def test_snippets(self):
        for tool in ("claude-code", "gemini-cli", "mcp"):
            out = self.sender("snippet", tool).stdout
            json.loads(out.split("\n", 1)[1])
            self.assertNotIn(TOKEN, out)
        self.assertIn("codex-notify", self.sender("snippet", "codex").stdout)


if __name__ == "__main__":
    unittest.main()
