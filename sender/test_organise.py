"""Pins, the archive, muted senders and quiet hours, against a throwaway copy of the server."""

import datetime
import gzip
import json
import os
import time
import unittest
import urllib.request

from harness import PAIR, ServerCase


class Organise(ServerCase):
    def post(self, path, code=PAIR, **fields):
        status, _, body = self.request(path, dict(fields, pairCode=code))
        return status, json.loads(body)

    def forget_wrong_codes(self):
        if os.path.exists(self.data_file("lockouts.json")):
            os.remove(self.data_file("lockouts.json"))

    def ok(self, path, **fields):
        status, reply = self.post(path, **fields)
        self.assertEqual(status, 200, reply)
        return reply

    def listed(self, path):
        status, _, body = self.request(path, headers={"x-pair-code": PAIR})
        self.assertEqual(status, 200, body)
        return json.loads(body)["messages"]

    def ids(self, *titles):
        found = {m["title"]: m["id"] for m in self.inbox()["messages"]}
        return [found[t] for t in titles]

    def titles(self, messages=None):
        return [m["title"] for m in (self.inbox()["messages"] if messages is None else messages)]

    def fill(self, name, messages):
        """Writes a data file directly, to reach a limit without thousands of requests."""
        self.notify(title="creates the folder")
        with open(self.data_file(name), "w") as f:
            json.dump(messages, f)

    @staticmethod
    def stored(number, **extra):
        return dict({"id": "id-{}".format(number), "title": str(number), "body": "", "acked": True,
                     "createdAt": "2026-01-01T00:00:{:09.3f}Z".format(number / 1000)}, **extra)


class CountTest(Organise):
    """The inbox reply says how many messages are put away. The server remembers those numbers."""

    def counts(self):
        reply = self.inbox()
        return reply["archive"], reply["trash"]

    @staticmethod
    def deleted(number, ago):
        when = datetime.datetime.now(datetime.timezone.utc) - ago
        return Organise.stored(number, deletedAt=when.strftime("%Y-%m-%dT%H:%M:%S.%fZ"))

    def test_counts_follow_every_change(self):
        self.notify(title="One")
        self.notify(title="Two")
        self.assertEqual(self.counts(), (0, 0))
        self.ok("/api/messages/archive", ids=self.ids("One"))
        self.assertEqual(self.counts(), (1, 0))
        self.ok("/api/archive/delete", ids=[m["id"] for m in self.listed("/api/archive")])
        self.assertEqual(self.counts(), (0, 1))

    def test_counts_follow_a_file_changed_behind_the_server(self):
        self.fill("archive.json", [self.stored(1)])
        self.assertEqual(self.counts()[0], 1)
        self.fill("archive.json", [self.stored(1), self.stored(2), self.stored(3)])
        self.assertEqual(self.counts()[0], 3)
        os.remove(self.data_file("archive.json"))
        self.assertEqual(self.counts()[0], 0)

    def test_a_message_that_expires_leaves_the_count(self):
        almost = datetime.timedelta(days=30) - datetime.timedelta(seconds=3)
        self.fill("trash.json", [self.deleted(1, almost), self.deleted(2, datetime.timedelta(days=1))])
        self.assertEqual(self.counts()[1], 2)
        time.sleep(4)
        self.assertEqual(self.counts()[1], 1)


class PinTest(Organise):
    def test_pin_and_unpin(self):
        self.notify(title="Keep")
        self.assertEqual(self.ok("/api/messages/pin", ids=self.ids("Keep"), pinned=True)["changed"], 1)
        self.assertIs(self.inbox()["messages"][0]["pinned"], True)
        self.assertEqual(self.ok("/api/messages/pin", ids=self.ids("Keep"), pinned=False)["changed"], 1)
        self.assertNotIn("pinned", self.inbox()["messages"][0])

    # Acknowledge with a list of ids changes only those messages, never the others.
    def test_ack_only_marks_the_named_messages(self):
        # Store a message titled Read in the inbox.
        self.notify(title="Read")
        # Store a second message titled Unread, which stays unacknowledged.
        self.notify(title="Unread")
        # Both messages start unacknowledged, so the count is 2.
        self.assertEqual(self.inbox()["unacked"], 2)
        # Acknowledge only the message titled Read, by its id.
        reply = self.ok("/api/messages/ack", ids=self.ids("Read"))
        # Exactly one message is still unacknowledged after that.
        self.assertEqual(reply["unacked"], 1)
        # Build a map from title to acknowledged flag, using the inbox as the server now shows it.
        acked = {m["title"]: m["acked"] for m in self.inbox()["messages"]}
        # Only Read changed; Unread is untouched.
        self.assertEqual(acked, {"Read": True, "Unread": False})

    def test_clear_all_leaves_pins_but_a_named_pin_goes(self):
        self.notify(title="Pinned")
        self.notify(title="Plain")
        self.ok("/api/messages/pin", ids=self.ids("Pinned"), pinned=True)
        self.ok("/api/messages/clear")
        self.assertEqual(self.titles(), ["Pinned"])
        self.ok("/api/messages/clear", ids=self.ids("Pinned"))
        self.assertEqual(self.titles(), [])
        self.assertTrue(all("pinned" not in m for m in self.listed("/api/trash")))

    def test_pins_are_never_pushed_out_of_a_full_inbox(self):
        self.notify(title="Oldest")
        self.ok("/api/messages/pin", ids=self.ids("Oldest"), pinned=True)
        for number in range(201):
            self.notify(title=str(number))
        titles = self.titles()
        self.assertEqual((len(titles), "Oldest" in titles, "0" in titles), (201, True, False))

    def test_at_most_50_pins(self):
        for number in range(52):
            self.notify(title=str(number))
        everything = [m["id"] for m in self.inbox()["messages"]]
        reply = self.ok("/api/messages/pin", ids=everything, pinned=True)
        self.assertEqual((reply["changed"], reply["refused"]), (50, 2))

    def test_unpinning_into_a_full_inbox_sends_the_overflow_to_trash(self):
        self.fill("messages.json", [self.stored(0, pinned=True)] + [self.stored(n) for n in range(1, 201)])
        reply = self.ok("/api/messages/pin", ids=["id-0"], pinned=False)
        self.assertEqual(reply["trashed"], 1)
        self.assertEqual((len(self.inbox()["messages"]), self.titles(self.listed("/api/trash"))), (200, ["0"]))


class ArchiveTest(Organise):
    def test_archive_and_move_back(self):
        for name in ("One", "Two", "Three"):
            self.notify(title=name)
        self.ok("/api/messages/pin", ids=self.ids("One"), pinned=True)
        chosen = self.ids("One", "Three")
        self.assertEqual(self.ok("/api/messages/archive", ids=chosen)["archived"], 2)
        self.assertEqual((self.titles(), self.inbox()["archive"]), (["Two"], 2))
        archived = self.listed("/api/archive")
        self.assertEqual(self.titles(archived), ["Three", "One"])
        self.assertTrue(all(m["archivedAt"] and "pinned" not in m for m in archived))
        self.assertEqual(self.ok("/api/archive/restore", ids=chosen)["restored"], 2)
        self.assertEqual((self.titles(), self.inbox()["archive"]), (["Three", "Two", "One"], 0))
        self.assertTrue(all("archivedAt" not in m for m in self.inbox()["messages"]))

    # Archive with a list of ids moves only those messages to the archive.
    def test_archive_acts_only_on_the_named_messages(self):
        # Store three messages: One, Two and Three.
        for name in ("One", "Two", "Three"):
            # Store one message with this title.
            self.notify(title=name)
        # Archive One and Two by id; the server reports that it archived 2.
        self.assertEqual(self.ok("/api/messages/archive", ids=self.ids("One", "Two"))["archived"], 2)
        # Only Three is left in the inbox, and the archive count is 2.
        self.assertEqual((self.titles(), self.inbox()["archive"]), (["Three"], 2))
        # The archive list holds exactly One and Two.
        self.assertEqual(sorted(self.titles(self.listed("/api/archive"))), ["One", "Two"])

    # Trash restore and delete with a list of ids change only those messages.
    def test_trash_restore_and_delete_act_only_on_the_named_messages(self):
        # Store three messages: One, Two and Three.
        for name in ("One", "Two", "Three"):
            # Store one message with this title.
            self.notify(title=name)
        # Clear all three to Trash.
        self.ok("/api/messages/clear", ids=self.ids("One", "Two", "Three"))
        # The inbox is now empty.
        self.assertEqual(self.titles(), [])
        # Map each trashed title to its id, so the test can pick one message.
        trash = {m["title"]: m["id"] for m in self.listed("/api/trash")}
        # Restore only One; the server reports 1 restored.
        self.assertEqual(self.ok("/api/trash/restore", ids=[trash["One"]])["restored"], 1)
        # One is back in the inbox.
        self.assertEqual(self.titles(), ["One"])
        # Two and Three are still in Trash.
        self.assertEqual(sorted(self.titles(self.listed("/api/trash"))), ["Three", "Two"])
        # Delete only Two from Trash for good; the server reports 1 deleted.
        self.assertEqual(self.ok("/api/trash/delete", ids=[trash["Two"]])["deleted"], 1)
        # Only Three remains in Trash.
        self.assertEqual(self.titles(self.listed("/api/trash")), ["Three"])
        # The inbox still holds only One, so the other actions changed nothing else.
        self.assertEqual(self.titles(), ["One"])

    def test_deleting_from_the_archive_goes_to_trash(self):
        self.notify(title="Old news")
        chosen = self.ids("Old news")
        self.ok("/api/messages/archive", ids=chosen)
        self.assertEqual(self.ok("/api/archive/delete", ids=chosen)["trashed"], 1)
        self.assertEqual(self.listed("/api/archive"), [])
        trash = self.listed("/api/trash")
        self.assertEqual(self.titles(trash), ["Old news"])
        self.assertTrue(trash[0]["deletedAt"] and "archivedAt" not in trash[0])

    def test_a_full_archive_refuses_and_drops_nothing(self):
        self.fill("archive.json", [self.stored(n, archivedAt="2026-01-01T00:00:00.000Z") for n in range(4999)])
        self.notify(title="Fits")
        self.notify(title="Does not")
        reply = self.ok("/api/messages/archive", ids=self.ids("Fits", "Does not"))
        self.assertEqual((reply["archived"], reply["kept"]), (1, 1))
        self.assertEqual(len(self.listed("/api/archive")), 5000)
        self.assertEqual(len(self.titles()), 2)  # The one that did not fit, and the filler.

    def test_a_full_inbox_keeps_the_rest_in_the_archive(self):
        self.notify(title="Waiting")
        chosen = self.ids("Waiting")
        self.ok("/api/messages/archive", ids=chosen)
        for number in range(200):
            self.notify(title=str(number))
        reply = self.ok("/api/archive/restore", ids=chosen)
        self.assertEqual((reply["restored"], reply["kept"]), (0, 1))
        self.assertEqual(len(self.listed("/api/archive")), 1)

    def test_everything_needs_the_code_and_names_its_messages(self):
        self.notify(title="Safe")
        self.assertEqual(self.request("/api/archive", headers={"x-pair-code": "wrong"})[0], 403)
        for path in ("/api/messages/pin", "/api/messages/archive", "/api/archive/restore", "/api/archive/delete",
                     "/api/mute", "/api/quiet"):
            # Five wrong codes would block this address, which is tested elsewhere, so forget each try.
            self.forget_wrong_codes()
            self.assertEqual(self.post(path, code="wrong", ids=[])[0], 403, path)
        self.forget_wrong_codes()
        for path in ("/api/messages/pin", "/api/messages/archive", "/api/archive/restore", "/api/archive/delete"):
            self.assertEqual(self.post(path)[0], 400, path)


class CompressionTest(Organise):
    def fetch(self, **headers):
        request = urllib.request.Request(self.url + "/api/messages", headers=dict(headers, **{"x-pair-code": PAIR}))
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.headers.get("content-encoding"), response.read()

    def test_long_replies_are_compressed_only_for_those_who_ask(self):
        for number in range(40):
            self.notify(title="Task {}".format(number), body="All tests passed. " * 10)
        encoding, plain = self.fetch()
        self.assertIsNone(encoding)
        encoding, packed = self.fetch(**{"accept-encoding": "gzip, deflate, br"})
        self.assertEqual(encoding, "gzip")
        self.assertLess(len(packed), len(plain) // 3)
        self.assertEqual(len(json.loads(gzip.decompress(packed))["messages"]), 40)

    def test_short_replies_are_left_alone(self):
        self.assertIsNone(self.fetch(**{"accept-encoding": "gzip"})[0])


def clock(minutes):
    """The time that many minutes from now, UTC, as HH:MM."""
    return (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=minutes)).strftime("%H:%M")


class SilenceTest(Organise):
    def silent(self, **fields):
        reply = self.notify(**fields)
        return reply.get("silent"), self.inbox()["messages"][0].get("silent")

    def test_a_muted_sender_arrives_silently_even_with_an_error(self):
        self.ok("/api/mute", sender="Mac - Noisy", muted=True)
        self.assertEqual(self.inbox()["muting"]["senders"], ["Mac - Noisy"])
        self.assertEqual(self.silent(title="a", source="Mac - Noisy"), ("muted", "muted"))
        self.assertEqual(self.silent(title="b", source="Mac - Noisy", status="error"), ("muted", "muted"))
        self.assertEqual(self.silent(title="c", source="Mac - Other"), (None, None))
        self.assertEqual(self.inbox()["unacked"], 3)
        self.ok("/api/mute", sender="Mac - Noisy", muted=False)
        self.assertEqual(self.silent(title="d", source="Mac - Noisy"), (None, None))

    def test_quiet_hours_let_only_errors_through(self):
        self.ok("/api/quiet", on=True, start=clock(-60), end=clock(60), timeZone="UTC")
        self.assertEqual(self.silent(title="a"), ("quiet", "quiet"))
        self.assertEqual(self.silent(title="b", source="Bot", status="error"), (None, None))
        self.ok("/api/quiet", on=True, start=clock(60), end=clock(120), timeZone="UTC")
        self.assertEqual(self.silent(title="c"), (None, None))
        self.ok("/api/quiet", on=False, start=clock(-60), end=clock(60), timeZone="UTC")
        self.assertEqual(self.silent(title="d"), (None, None))

    def test_quiet_hours_across_midnight_and_in_a_time_zone(self):
        # A window that wraps round the clock: everything except the two hours after next hour.
        self.ok("/api/quiet", on=True, start=clock(120), end=clock(60), timeZone="UTC")
        self.assertEqual(self.silent(title="a")[0], "quiet")
        # The same wall clock times in a zone 14 hours ahead are not now.
        self.ok("/api/quiet", on=True, start=clock(-60), end=clock(60), timeZone="Pacific/Kiritimati")
        self.assertIsNone(self.silent(title="b")[0])

    def test_bad_settings_are_refused(self):
        good = {"on": True, "start": "22:00", "end": "07:00", "timeZone": "America/Chicago"}
        for change in ({"start": "24:00"}, {"end": "7"}, {"end": "22:00"}, {"timeZone": "Mars/Base"}, {"on": "yes"}):
            self.assertEqual(self.post("/api/quiet", **dict(good, **change))[0], 400, change)
        self.assertEqual(self.post("/api/mute", sender="  ", muted=True)[0], 400)
        self.assertEqual(self.post("/api/mute", sender="x", muted="yes")[0], 400)
        self.assertEqual(self.inbox()["muting"], {"senders": [], "quiet": {"on": False, "start": "22:00", "end": "07:00",
                                                                           "timeZone": "UTC"}})
        self.ok("/api/quiet", **good)
        self.assertEqual(self.inbox()["muting"]["quiet"], good)


if __name__ == "__main__":
    unittest.main()
