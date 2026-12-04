#!/usr/bin/env python3
"""Connect an AI assistant, agent or script to SI Notify. Standard library only; macOS, Windows, Linux.

  si_notify.py setup                      save the server address and notify token for this computer
  si_notify.py send TITLE [BODY]          send one notification
  si_notify.py status STATE               update the bubble only (ok, working, waiting, error)
  si_notify.py run -- COMMAND ...         run a command, notify when it ends
  si_notify.py hook claude-code|gemini-cli    lifecycle hook, event JSON on stdin
  si_notify.py codex-notify JSON          Codex "notify" program
  si_notify.py mcp                        MCP server on stdio
  si_notify.py snippet TOOL               print the configuration to paste into a tool

Options for every command except setup and snippet: --from "Tool name".
Prompts, replies and the notify token are never sent in a message or printed.
"""

import getpass
import json
import os
import shlex
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

HOME = os.path.expanduser("~")
SENDER_CONFIG = os.path.join(HOME, ".config", "secrets", "si-notify-sender.json")
SERVER_SECRETS = os.path.join(HOME, ".config", "secrets", "si-notify.json")
STATUSES = ("ok", "working", "waiting", "error")
HEARTBEAT_SECONDS = 30
TIMEOUT_SECONDS = 8
VERSION = "0.1.0"


def computer_name():
    return {"darwin": "Mac", "win32": "Windows"}.get(sys.platform, "Linux")


def read_json_file(path):
    try:
        with open(path, encoding="utf-8") as f:
            value = json.load(f)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def load_config():
    """Environment first, then this computer's sender file, then the server's own secrets."""
    own = read_json_file(SENDER_CONFIG)
    server = read_json_file(SERVER_SECRETS)
    url = os.environ.get("SI_NOTIFY_URL") or own.get("url") or ("http://127.0.0.1:8787" if server else "")
    token = os.environ.get("SI_NOTIFY_TOKEN") or own.get("token") or server.get("notifyToken") or ""
    computer = os.environ.get("SI_NOTIFY_COMPUTER") or own.get("computer") or computer_name()
    return url.rstrip("/"), token, computer


# The sentences this script writes into messages, in English and Simplified Chinese. Anything you pass in
# yourself (titles, text, names) is sent exactly as written.
CHINESE = {
    "Task finished": "任务完成",
    "Task failed": "任务失败",
    "In {}": "目录：{}",
    "{} exited with {}": "{} 退出，代码 {}",
}


def uses_chinese():
    """SI_NOTIFY_LANG, then "language" in the sender file, then this computer's locale."""
    names = (os.environ.get("SI_NOTIFY_LANG"), read_json_file(SENDER_CONFIG).get("language"),
             os.environ.get("LC_ALL"), os.environ.get("LC_MESSAGES"), os.environ.get("LANG"))
    return str(next((name for name in names if name), "")).lower().startswith("zh")


def say(english, *values):
    return (CHINESE[english] if uses_chinese() else english).format(*values)


def sender_name(tool):
    # The server keeps 40 characters.
    return "{} - {}".format(load_config()[2], tool)[:40]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    # Following a redirect would hand the token to another address.
    def redirect_request(self, *args, **kwargs):
        return None


def post(path, payload):
    url, token, _ = load_config()
    if not url or not token:
        raise RuntimeError("Not set up. Run: si_notify.py setup")
    if not url.lower().startswith(("http://", "https://")):
        raise RuntimeError("The server address must start with http:// or https://")
    request = urllib.request.Request(  # noqa: S310 - the scheme was checked just above
        url + path,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "content-type": "application/json",
            "x-notify-token": token,
            "user-agent": "si-notify-sender/" + VERSION,
        },
        method="POST",
    )
    opener = urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(request, timeout=TIMEOUT_SECONDS) as response:
            return json.load(response)
    except urllib.error.HTTPError as err:
        try:
            reason = json.load(err).get("error", "")
        except (ValueError, AttributeError):
            reason = ""
        raise RuntimeError("Server answered {} {}".format(err.code, reason).strip()) from err
    except (urllib.error.URLError, OSError, ValueError) as err:
        raise RuntimeError("Cannot reach the server: {}".format(getattr(err, "reason", err))) from err


def notify(tool, title, body="", status="ok"):
    return post("/api/notify", {"title": title, "body": body, "source": sender_name(tool), "status": status})


def set_status(tool, status):
    return post("/api/status", {"source": sender_name(tool), "status": status})


def heartbeat(tool, status):
    """Status only. Repeats of the same status are limited to one per HEARTBEAT_SECONDS."""
    name = "".join(c if c.isalnum() else "-" for c in sender_name(tool))
    user = str(os.getuid()) if hasattr(os, "getuid") else "user"
    stamp = os.path.join(tempfile.gettempdir(), "si-notify-{}-{}".format(user, name))
    try:
        if time.time() - os.lstat(stamp).st_mtime < HEARTBEAT_SECONDS:
            with open_stamp(stamp, os.O_RDONLY, "r") as f:
                if f.read() == status:
                    return
    except OSError:
        pass
    set_status(tool, status)
    remember(stamp, status)


def open_stamp(stamp, flags, mode):
    # The temporary folder may be shared: a link another user planted there is refused, not followed.
    return os.fdopen(os.open(stamp, flags | getattr(os, "O_NOFOLLOW", 0), 0o600), mode, encoding="utf-8")


def remember(stamp, status):
    try:
        with open_stamp(stamp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, "w") as f:
            f.write(status)
    except OSError:
        pass


def folder(path):
    name = os.path.basename(str(path or "").replace("\\", "/").rstrip("/"))
    return say("In {}", name) if name else ""


# Lifecycle events of tools that run a command and pass the event as JSON on stdin.
HOOK_TOOLS = {"claude-code": "Claude Code", "gemini-cli": "Gemini CLI"}
WORKING_EVENTS = ("UserPromptSubmit", "PostToolUse", "BeforeAgent", "AfterTool")
DONE_EVENTS = ("Stop", "AfterAgent")


def handle_event(tool, event):
    name = event.get("hook_event_name")
    where = folder(event.get("cwd"))
    if name in WORKING_EVENTS:
        heartbeat(tool, "working")
    elif name in DONE_EVENTS:
        notify(tool, say("Task finished"), where, "ok")
    elif name == "StopFailure":
        error = event.get("error")
        notify(tool, say("Task failed"), " · ".join(x for x in (str(error or "")[:80], where) if x), "error")
    elif name == "Notification" and event.get("notification_type") in ("permission_prompt", "ToolPermission"):
        # Waiting turns the bubble yellow. Alerts are for finished or failed work.
        set_status(tool, "waiting")


def hook(tool_key, tool):
    try:
        event = json.loads(sys.stdin.read() or "{}")
        if isinstance(event, dict):
            handle_event(tool or HOOK_TOOLS[tool_key], event)
    except Exception as err:  # A hook must never stop the tool it reports on.
        print("si-notify: {}".format(err), file=sys.stderr)
    # Both tools read stdout as JSON. An empty object changes nothing.
    print("{}")
    return 0


def codex_notify(argument, tool):
    try:
        event = json.loads(argument)
        if event.get("type") == "agent-turn-complete":
            notify(tool or "Codex", say("Task finished"), folder(event.get("cwd")), "ok")
    except Exception as err:
        print("si-notify: {}".format(err), file=sys.stderr)
    return 0


def run(command, tool):
    if not command:
        print("Usage: si_notify.py run -- COMMAND ...", file=sys.stderr)
        return 2
    label = os.path.basename(command[0])
    tool = tool or label

    def report(action):
        try:
            action()
        except RuntimeError as err:
            print("si-notify: {}".format(err), file=sys.stderr)

    report(lambda: set_status(tool, "working"))
    try:
        code = subprocess.call(command)
    except OSError as err:
        print("si-notify: cannot run {}: {}".format(label, err), file=sys.stderr)
        code = 127
    except KeyboardInterrupt:
        code = 130
    if code == 0:
        report(lambda: notify(tool, say("Task finished"), label, "ok"))
    else:
        report(lambda: notify(tool, say("Task failed"), say("{} exited with {}", label, code), "error"))
    return code


# Model Context Protocol over stdio: one JSON-RPC message per line.
MCP_TOOLS = [
    {
        "name": "send_notification",
        "description": "Send a notification to the user's phone through SI Notify. Call it once, when a job "
                       "is finished or has failed. Write the title and body in the user's language "
                       "(for example English or Simplified Chinese). Do not include passwords, tokens or other secrets.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Short title"},
                "body": {"type": "string", "description": "One line saying the result"},
                "status": {"type": "string", "enum": list(STATUSES), "description": "ok unless it failed"},
            },
            "required": ["title"],
        },
    },
    {
        "name": "set_status",
        "description": "Update this tool's status bubble in SI Notify without sending a notification.",
        "inputSchema": {
            "type": "object",
            "properties": {"status": {"type": "string", "enum": list(STATUSES)}},
            "required": ["status"],
        },
    },
]


def mcp_call(tool, name, args):
    status = str(args.get("status") or "ok")
    if name == "send_notification":
        title = str(args.get("title") or "").strip()
        if not title:
            raise RuntimeError("title is required")
        result = notify(tool, title, str(args.get("body") or ""), status)
        return "Sent. It is in the SI Notify message list; {} web push subscription(s) were alerted.".format(
            result.get("sent", 0))
    set_status(tool, status)
    return "Status set to " + status


def mcp(tool):
    for stream in (sys.stdin, sys.stdout):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    client = ""

    def reply(message):
        sys.stdout.write(json.dumps(message) + "\n")
        sys.stdout.flush()

    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
            method, ident = request.get("method"), request.get("id")
            params = request.get("params") or {}
        except (ValueError, AttributeError):
            reply({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}})
            continue
        if ident is None or method is None:
            continue  # Notifications and responses need no answer.
        result = None
        if method == "initialize":
            info = params.get("clientInfo") or {}
            client = str(info.get("title") or info.get("name") or "")
            result = {
                "protocolVersion": params.get("protocolVersion") or "2025-06-18",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "si-notify", "title": "SI Notify", "version": VERSION},
            }
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": MCP_TOOLS}
        elif method == "tools/call" and params.get("name") in [t["name"] for t in MCP_TOOLS]:
            try:
                text = mcp_call(tool or client or "AI app", params["name"], params.get("arguments") or {})
                result = {"content": [{"type": "text", "text": text}]}
            except RuntimeError as err:
                result = {"content": [{"type": "text", "text": str(err)}], "isError": True}
        if result is None:
            reply({"jsonrpc": "2.0", "id": ident, "error": {"code": -32601, "message": "not supported"}})
        else:
            reply({"jsonrpc": "2.0", "id": ident, "result": result})
    return 0


def setup():
    url = input("Server address (https://... or http://...): ").strip().rstrip("/")
    if not url.lower().startswith(("http://", "https://")):
        print("The address must start with http:// or https://", file=sys.stderr)
        return 1
    if url.lower().startswith("http://") and not url.lower().startswith(("http://127.", "http://localhost")):
        print("Warning: http is not encrypted. Others on the network can read the token and messages.")
    token = getpass.getpass("Notify token (hidden): ").strip()
    if not token:
        print("No token entered.", file=sys.stderr)
        return 1
    computer = input("Name for this computer [{}]: ".format(computer_name())).strip() or computer_name()
    os.makedirs(os.path.dirname(SENDER_CONFIG), mode=0o700, exist_ok=True)
    handle = os.open(SENDER_CONFIG, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(handle, "w", encoding="utf-8") as f:
        json.dump({"url": url, "token": token, "computer": computer}, f, indent=2)
    os.chmod(SENDER_CONFIG, 0o600)
    print("Saved " + SENDER_CONFIG)
    return 0


def snippet(tool):
    """Prints configuration only. It never edits another tool's files."""
    python, script = sys.executable, os.path.abspath(__file__)

    def command(*args):
        parts = [python, script] + list(args)
        return subprocess.list2cmdline(parts) if os.name == "nt" else " ".join(shlex.quote(p) for p in parts)

    def hooks(key, events):
        entry = [{"hooks": [{"type": "command", "command": command("hook", key)}]}]
        return json.dumps({"hooks": {event: entry for event in events}}, indent=2)

    if tool == "claude-code":
        print("# Merge into ~/.claude/settings.json")
        print(hooks(tool, ("UserPromptSubmit", "PostToolUse", "Notification", "Stop", "StopFailure")))
    elif tool == "gemini-cli":
        print("# Merge into ~/.gemini/settings.json")
        print(hooks(tool, ("BeforeAgent", "AfterTool", "Notification", "AfterAgent")))
    elif tool == "codex":
        print("# Add near the top of ~/.codex/config.toml, above any [section]")
        print("notify = " + json.dumps([python, script, "codex-notify"]))
    elif tool == "mcp":
        print("# For apps that take MCP servers as JSON (for example under \"mcpServers\")")
        print(json.dumps({"mcpServers": {"si-notify": {"command": python, "args": [script, "mcp"]}}}, indent=2))
    else:
        print("Choose one of: claude-code, gemini-cli, codex, mcp", file=sys.stderr)
        return 2
    return 0


def main(argv):
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return 0
    action, rest = argv[0], argv[1:]
    tool = None
    # --from belongs to us only before "--", so a wrapped command keeps its own options.
    end = rest.index("--") if "--" in rest else len(rest)
    if "--from" in rest[:end]:
        i = rest.index("--from")
        if i + 1 >= end:
            print("--from needs a name", file=sys.stderr)
            return 2
        tool = rest[i + 1]
        del rest[i:i + 2]
    if action == "setup":
        return setup()
    if action == "snippet":
        return snippet(rest[0] if rest else "")
    if action == "hook" and rest and rest[0] in HOOK_TOOLS:
        return hook(rest[0], tool)
    if action == "codex-notify" and rest:
        return codex_notify(rest[-1], tool)
    if action == "mcp":
        return mcp(tool)
    if action == "run":
        return run(rest[1:] if rest[:1] == ["--"] else rest, tool)
    try:
        if action == "send" and rest:
            status = rest[2] if len(rest) > 2 else "ok"
            notify(tool or "Script", rest[0], rest[1] if len(rest) > 1 else "", status)
            print("Sent")
            return 0
        if action == "status" and rest:
            set_status(tool or "Script", rest[0])
            print("Status set")
            return 0
    except RuntimeError as err:
        print("si-notify: {}".format(err), file=sys.stderr)
        return 1
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
