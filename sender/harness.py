"""Shared setup for the tests: a throwaway copy of the server with a temporary HOME and made-up secrets.

The real secrets, messages, phones and the server on port 8787 are not touched.
"""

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
SENDER = os.path.join(ROOT, "sender", "si_notify.py")
TOKEN, PAIR = "test-token", "test-pair-code"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


# For tests that run the bash helpers or the shell script that stands in for cloudflared.
unix_only = unittest.skipIf(os.name == "nt", "needs a Unix shell")


class ServerCase(unittest.TestCase):
    LAN = "0"

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp()
        shutil.copy(os.path.join(ROOT, "server.js"), cls.dir)
        shutil.copy(os.path.join(ROOT, "package.json"), cls.dir)
        shutil.copy(os.path.join(ROOT, "host.js"), cls.dir)
        shutil.copy(os.path.join(ROOT, "logtime.js"), cls.dir)
        shutil.copy(os.path.join(ROOT, "language.js"), cls.dir)
        shutil.copytree(os.path.join(ROOT, "public"), os.path.join(cls.dir, "public"))
        os.symlink(os.path.join(ROOT, "node_modules"), os.path.join(cls.dir, "node_modules"))
        cls.home = os.path.join(cls.dir, "home")
        secrets = os.path.join(cls.home, ".config", "secrets")
        os.makedirs(secrets)
        cls.keys = json.loads(subprocess.check_output(
            ["node", "-e", "console.log(JSON.stringify(require('web-push').generateVAPIDKeys()))"], cwd=cls.dir))
        with open(os.path.join(secrets, "si-notify.json"), "w") as f:
            json.dump({"vapidPublic": cls.keys["publicKey"], "vapidPrivate": cls.keys["privateKey"],
                       "vapidSubject": "mailto:test@example.com", "notifyToken": TOKEN, "pairCode": PAIR}, f)
        cls.port = free_port()
        cls.url = "http://127.0.0.1:{}".format(cls.port)
        cls.env = {k: v for k, v in os.environ.items() if not k.startswith("SI_NOTIFY_")}
        cls.env.update(HOME=cls.home, USERPROFILE=cls.home, TMPDIR=cls.dir, SI_NOTIFY_URL=cls.url,
                       SI_NOTIFY_COMPUTER="Test")
        cls.log = os.path.join(cls.dir, "server.log")
        cls.start_server()

    @classmethod
    def start_server(cls, **extra):
        """extra: more environment variables for the server."""
        with open(cls.log, "a") as log:
            cls.server = subprocess.Popen(["node", "server.js"], cwd=cls.dir, stdout=log, stderr=log,
                                          env=dict(cls.env, PORT=str(cls.port), LAN=cls.LAN, **extra))
        for _ in range(100):
            try:
                urllib.request.urlopen(cls.url + "/api/health", timeout=1).close()
                return
            except OSError:
                time.sleep(0.1)
        cls.server.kill()
        raise RuntimeError("server did not start")

    @classmethod
    def stop_server(cls):
        cls.server.terminate()
        cls.server.wait()

    @classmethod
    def tearDownClass(cls):
        cls.stop_server()
        shutil.rmtree(cls.dir)

    def setUp(self):
        for name in os.listdir(self.dir):
            if name.startswith("si-notify-"):
                os.remove(os.path.join(self.dir, name))
        shutil.rmtree(os.path.join(self.dir, "data"), ignore_errors=True)

    def sender(self, *args, stdin="", **env):
        return subprocess.run([sys.executable, SENDER] + list(args), input=stdin, capture_output=True,
                              text=True, timeout=30, env=dict(self.env, **env), start_new_session=True, check=False)

    def request(self, path, data=None, headers=None, method=None, url=None):
        """Returns (status, headers, body text)."""
        if isinstance(data, (dict, list)):
            data = json.dumps(data)
            headers = dict({"content-type": "application/json"}, **(headers or {}))
        request = urllib.request.Request((url or self.url) + path, method=method,
                                         data=None if data is None else data.encode(), headers=headers or {})
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, response.headers, response.read().decode()
        except urllib.error.HTTPError as err:
            with err:
                return err.code, err.headers, err.read().decode()

    def notify(self, **fields):
        status, _, body = self.request("/api/notify", fields, {"x-notify-token": TOKEN})
        self.assertEqual(status, 200, body)
        return json.loads(body)

    def inbox(self):
        status, _, body = self.request("/api/messages", headers={"x-pair-code": PAIR})
        self.assertEqual(status, 200, body)
        return json.loads(body)

    def assertPrivate(self, path):
        """Only the owner may read it. Windows has no such mode; there the user folder protects it."""
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600, path)

    def data_file(self, name):
        return os.path.join(self.dir, "data", name)
