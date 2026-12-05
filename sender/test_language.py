"""English and Simplified Chinese: what people read, and that Chinese text arrives unchanged."""

import gzip
import json
import os
import subprocess
import sys
import unittest
import urllib.request

from harness import PAIR, ROOT, TOKEN, ServerCase

SENDER = os.path.join(ROOT, "sender", "si_notify.py")


class ChineseTextTest(ServerCase):
    def test_chinese_arrives_unchanged_even_compressed(self):
        for number in range(20):  # Enough for the reply to be compressed.
            self.notify(title="构建完成 {}".format(number), body="所有检查都通过了，没有错误。" * 3, source="电脑 - 小明")
        request = urllib.request.Request(self.url + "/api/messages",
                                         headers={"x-pair-code": PAIR, "accept-encoding": "gzip"})
        with urllib.request.urlopen(request, timeout=10) as response:
            self.assertEqual(response.headers["content-encoding"], "gzip")
            inbox = json.loads(gzip.decompress(response.read()).decode("utf-8"))
        first = inbox["messages"][0]
        self.assertEqual((first["title"], first["body"], first["source"]),
                         ("构建完成 19", "所有检查都通过了，没有错误。" * 3, "电脑 - 小明"))

    def test_a_chinese_sender_can_be_muted(self):
        self.assertEqual(self.request("/api/mute", {"pairCode": PAIR, "sender": "电脑 - 小明", "muted": True})[0], 200)
        self.assertEqual(self.notify(title="静音", source="电脑 - 小明").get("silent"), "muted")

    def test_the_web_page_ships_its_words(self):
        status, _, body = self.request("/words.js")
        self.assertEqual(status, 200)
        self.assertIn("开启通知", body if isinstance(body, str) else body.decode("utf-8"))

    def hook(self, **env):
        base = {key: value for key, value in os.environ.items() if key not in ("LANG", "LC_ALL", "LC_MESSAGES")}
        base.update(SI_NOTIFY_URL=self.url, SI_NOTIFY_TOKEN=TOKEN, HOME=self.dir, **env)
        event = json.dumps({"hook_event_name": "Stop", "cwd": "/tmp/演示"})
        subprocess.run([sys.executable, SENDER, "hook", "claude-code"], input=event, env=base, text=True,
                       capture_output=True, timeout=30, check=True)
        message = self.inbox()["messages"][0]
        return message["title"], message["body"]

    def test_hooks_write_in_the_computers_language(self):
        self.assertEqual(self.hook(LANG="zh_CN.UTF-8"), ("任务完成", "目录：演示"))
        self.assertEqual(self.hook(LANG="en_US.UTF-8"), ("Task finished", "In 演示"))
        self.assertEqual(self.hook(LANG="en_US.UTF-8", SI_NOTIFY_LANG="zh"), ("任务完成", "目录：演示"))


class ChineseServerTest(ServerCase):
    @classmethod
    def start_server(cls):
        super().start_server(SI_LANG="zh")

    def test_a_message_without_a_title_gets_a_chinese_one(self):
        self.notify(title="  ")
        self.assertEqual(self.inbox()["messages"][0]["title"], "任务完成")


class WordsTest(unittest.TestCase):
    def test_both_languages_have_every_sentence(self):
        code = ("global.navigator={language:'en'};global.document={documentElement:{},querySelectorAll:()=>[]};"
                "const fs=require('fs');eval(fs.readFileSync('public/words.js','utf8')+';console.log(JSON.stringify(WORDS))')")
        words = json.loads(subprocess.check_output(["node", "-e", code], cwd=ROOT).decode("utf-8"))
        english, chinese = words["en"], words["zh-Hans"]
        self.assertEqual(set(english), set(chinese))
        for name in english:
            self.assertEqual("{0}" in english[name], "{0}" in chinese[name], name)
        with open(os.path.join(ROOT, "public", "index.html"), encoding="utf-8") as f:
            page = f.read()
        import re
        for name in re.findall(r"data-i18n(?:-html|-placeholder)?=\"(\w+)\"", page) + re.findall(r"\bt\('(\w+)'", page):
            self.assertIn(name, english)

    # Every label the action bar uses must exist in English and Simplified Chinese, so no button is blank in either.
    def test_the_message_action_labels_exist_in_both_languages(self):
        # Fake the two browser globals that words.js reads, so it can run in node.
        code = ("global.navigator={language:'en'};global.document={documentElement:{},querySelectorAll:()=>[]};"
                # Run words.js in node and print its WORDS table as JSON.
                "const fs=require('fs');eval(fs.readFileSync('public/words.js','utf8')+';console.log(JSON.stringify(WORDS))')")
        # Run that node script from the repo root and parse the JSON it prints.
        words = json.loads(subprocess.check_output(["node", "-e", code], cwd=ROOT).decode("utf-8"))
        # Labels that are plain text, with no number placeholder.
        plain = ["selectMode", "selectAll", "cancel", "archive", "clear", "acknowledge", "pin", "unpin", "share",
                 # (continued) the rest of the plain-label list.
                 "copy", "delete", "restore", "deleteForever", "undo", "tabMessages", "tabArchive", "tabTrash",
                 "emptyArchive", "emptyTrash"]
        # Labels that contain a {0} number placeholder.
        with_number = ["selectedCount", "confirmDeleteForever", "movedToTrash", "copied", "notAcked", "daysLeft"]
        # Check English and Simplified Chinese in turn.
        for language in ("en", "zh-Hans"):
            # Every label must exist in this language.
            for name in plain + with_number:
                # Fail with the language and label name if one is missing.
                self.assertIn(name, words[language], (language, name))
            # Plain labels must not contain a leftover placeholder.
            for name in plain:
                # Fail if a plain label still has {0}.
                self.assertNotIn("{0}", words[language][name], (language, name))
            # Numbered labels must contain exactly one {0}.
            for name in with_number:
                # Fail unless the label has exactly one {0}.
                self.assertEqual(words[language][name].count("{0}"), 1, (language, name))


if __name__ == "__main__":
    unittest.main()
