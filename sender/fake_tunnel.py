"""Stand-ins for cloudflared and the finder mailbox, so tests need no internet.

As a program this file acts as cloudflared: it announces the next address listed in FAKE_TUNNEL_PLAN
(comma separated; "self" and "self2" are two names for the local server, "exit" quits at once)
and then stays running.
"""

import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PATTERN = r"fake-address=(http://[a-z0-9.:]+)"


class Mailbox:
    """Behaves like the parts of ntfy.sh the finder uses."""

    def __init__(self):
        self.posts = []  # (topic, body)
        box = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = self.rfile.read(int(self.headers["content-length"])).decode()
                box.posts.append((self.path.strip("/"), body))
                self.send_response(200)
                self.end_headers()

            def do_GET(self):
                topic = self.path.split("?")[0].strip("/").rsplit("/", 1)[0]
                lines = [json.dumps({"event": "message", "message": body}) for t, body in box.posts if t == topic]
                self.send_response(200)
                self.end_headers()
                self.wfile.write("\n".join(lines).encode())

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:{}".format(self.server.server_address[1])
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def install(directory):
    """Puts a runnable fake cloudflared in the directory and returns its path."""
    path = os.path.join(directory, "cloudflared")
    with open(path, "w") as f:
        f.write('#!/bin/sh\nexec "{}" "{}" "$@"\n'.format(sys.executable, os.path.abspath(__file__)))
    os.chmod(path, 0o755)
    return path


def act_as_cloudflared():
    port = sys.argv[sys.argv.index("--url") + 1].rsplit(":", 1)[1]
    state = os.environ["FAKE_TUNNEL_STATE"]
    plan = os.environ.get("FAKE_TUNNEL_PLAN", "self").split(",")
    try:
        with open(state) as f:
            runs = json.load(f)
    except OSError:
        runs = []
    step = plan[min(len(runs), len(plan) - 1)]
    runs.append(os.getpid())
    with open(state, "w") as f:
        json.dump(runs, f)
    if step == "exit":
        sys.exit(1)
    address = {"self": "http://127.0.0.1:" + port, "self2": "http://localhost:" + port}.get(step, step)
    print("fake-address=" + address, file=sys.stderr, flush=True)
    # The exec in the shell wrapper keeps one process, so ending it ends the "tunnel".
    while True:
        time.sleep(60)


if __name__ == "__main__":
    act_as_cloudflared()
