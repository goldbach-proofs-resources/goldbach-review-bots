"""Offline R1 reconciliation tests. All GitHub and Discord traffic stays in memory."""
import contextlib
import io
import json
import os
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from bot import goldbach_engine as eng


BASE = "2026-12-06T06:26:38Z"
NOW = "2026-12-25T00:00:00Z"
REPO = eng.MONITORED_REPOS[0][0]


def pull(num, draft=False, outcome=None):
    result = {"number": num, "head": {"sha": f"{num:040x}"}, "updated_at": NOW, "draft": draft}
    if outcome:
        result["closed_at"] = NOW
        if outcome == "merged":
            result["merged_at"] = NOW
    return result


def card(n, archived=False):
    return {
        "id": str(n), "parent_id": eng.CH_FORUM_BOARD, "name": f"[toolkit#{n}]",
        "thread_metadata": {"archived": archived}, "applied_tags": [eng.TAG_OPEN],
    }


class Board:
    def __init__(self):
        self.pulls = {"open": [], "closed": []}
        self.active = {}
        self.archive = []
        self.messages = {}
        self.reads = []
        self.writes = []
        self.previous = BASE
        self.fail = None

    def github(self, path, **kwargs):
        self.reads.append(path)
        if self.fail and self.fail in path:
            return 503, None
        url = urlsplit(path)
        query = parse_qs(url.query)
        if "/actions/workflows/" in path:
            return 200, {"workflow_runs": [{"created_at": self.previous}]}
        if url.path.endswith("/pulls"):
            if not path.startswith(f"/repos/{REPO}/"):
                return 200, []
            page = int(query.get("page", ["1"])[0])
            size = int(query["per_page"][0])
            return 200, self.pulls[query["state"][0]][(page - 1) * size:page * size]
        if url.path.endswith("/issues"):
            return 200, []
        if url.path.endswith("/files"):
            return 200, [{"filename": "README.md"}]
        if url.path.endswith("/check-runs"):
            return 200, {"check_runs": []}
        assert kwargs.get("expect_text"), path
        return 200, "+documentation"

    def discord(self, method, path, body=None):
        if self.fail and self.fail in f"{method} {path}":
            return 503, None
        if method == "GET":
            self.reads.append(path)
            if path.endswith("/threads/active"):
                return 200, {"threads": list(self.active.values())}
            url = urlsplit(path)
            query = parse_qs(url.query)
            limit = int(query["limit"][0])
            cursor = query.get("before", [""])[0]
            if "/archived/public" in path:
                rows = [t for t in self.archive if not cursor or t["thread_metadata"]["archive_timestamp"] < cursor]
                return 200, {"threads": rows[:limit], "has_more": len(rows) > limit}
            assert url.path.endswith("/messages"), path
            messages = self.messages[url.path.split("/")[2]]
            return 200, [m for m in messages if not cursor or int(m["id"]) < int(cursor)][:limit]

        self.writes.append((method, path, body))
        tid = path.split("/")[2]
        if path.endswith("/threads"):
            tid = body["name"].split("#")[1].split("]")[0]
            self.active[tid] = dict(card(tid), name=body["name"], applied_tags=body["applied_tags"])
            self.messages[tid] = []
            body = body["message"]
        if method == "PATCH":
            self.active[tid].update(body)
        elif tid in self.messages:
            self.messages[tid].insert(0, {
                "id": str(1 + len(self.messages[tid])), "author": {"id": eng.XIAOMI_BOT_ID},
                "content": body["content"],
            })
        return 200, {"id": tid}


def sync(board, budget=8):
    env = {"GITHUB_EVENT_NAME": "schedule", "GITHUB_REPOSITORY": "goldbach-proofs-resources/goldbach-review-bots"}
    with patch.dict(os.environ, env), contextlib.redirect_stdout(io.StringIO()) as output:
        stats = eng.run_sync_github_r1(board, BASE, budget)
    return stats, [json.loads(line) for line in output.getvalue().splitlines()]


class TestR1Sync(unittest.TestCase):
    def setUp(self):
        self.board = Board()

    def test_paginate_before_filtering_and_drain_with_existing_budget(self):
        b = self.board
        b.pulls["open"] = [pull(n, draft=True) for n in range(100)] + [pull(n) for n in range(101, 122)]
        self.assertEqual([sync(b)[0]["prs_created"] for _ in range(4)], [8, 8, 5, 0])
        self.assertEqual(set(b.active), {str(n) for n in range(101, 122)})
        self.assertEqual(len(b.writes), 3 * 21)

    def test_late_closures_are_reported_without_reopening_and_even_at_cap(self):
        b = self.board
        b.pulls["closed"] = [pull(n, outcome="merged") for n in range(1, 103)]
        b.pulls["closed"] += [pull(102, outcome="merged"), pull(103, outcome="closed"), pull(104, draft=True, outcome="closed")]
        b.active["101"] = card(101)
        stats, gaps = sync(b, 0)
        self.assertFalse(any(stats.values()))
        self.assertFalse(b.writes)
        self.assertEqual(len(gaps), 102)
        self.assertEqual(gaps[-2]["outcome"], "merged")
        self.assertEqual(gaps[-1]["outcome"], "closed")
        self.assertEqual(gaps[-1]["number"], 103)
        b.previous = "2026-12-26T00:00:00Z"
        stats, gaps = sync(b)
        self.assertEqual(gaps, [])
        self.assertEqual(stats["prs_closed"], 1)
        self.assertIn(eng.TAG_DONE, b.active["101"]["applied_tags"])
        self.assertFalse(any(sync(b)[0].values()))

    def test_archived_cards_beyond_first_page_are_not_recreated(self):
        b = self.board
        b.pulls["open"] = [pull(1)]
        for n in range(51, 0, -1):
            row = card(n, archived=True)
            row["thread_metadata"]["archive_timestamp"] = f"2026-12-22T00:00:{n:02d}.000000+00:00"
            b.archive.append(row)
        self.assertFalse(any(sync(b)[0].values()))
        self.assertFalse(b.writes)

    def test_recheck_full_head_once_even_after_many_unrelated_messages(self):
        b = self.board
        b.pulls["open"] = [pull(1)]
        sync(b)
        b.messages["1"][:0] = [{"id": str(n)} for n in range(102, 1, -1)]
        self.assertFalse(any(sync(b)[0].values()))
        # These two heads have the same seven-character abbreviation.
        b.pulls["open"][0]["head"] = pull(2)["head"]
        self.assertEqual(sync(b)[0]["prs_rechecked"], 1)
        self.assertFalse(any(sync(b)[0].values()))

    def test_existing_short_receipt_remains_valid(self):
        b = self.board
        b.pulls["open"] = [pull(1)]
        sync(b)
        receipt = b.messages["1"][0]
        receipt["content"] = "\n".join(l for l in receipt["content"].splitlines() if not l.startswith("[R1-HEAD:"))
        self.assertFalse(any(sync(b)[0].values()))
        receipt["author"] = {"id": "someone-else"}
        self.assertEqual(sync(b)[0]["prs_rechecked"], 1)

    def test_partial_reads_do_not_create_or_duplicate_cards(self):
        b = self.board
        b.pulls["open"] = [pull(n) for n in range(101)]
        for failure in ("/threads/active", "/archived/public", "&page=2"):
            b.fail = failure
            with self.assertRaises(RuntimeError):
                sync(b)
            self.assertFalse(b.writes)
        b.active["0"] = card(0)
        b.fail = "/channels/0/messages"
        with self.assertRaises(RuntimeError):
            sync(b)
        self.assertFalse(b.writes)

    def test_closed_between_reads_and_failed_done_patch(self):
        b = self.board
        b.pulls["open"] = [pull(1)]
        b.pulls["closed"] = [pull(1, outcome="merged")]
        self.assertEqual(len(sync(b)[1]), 1)
        self.assertFalse(b.writes)
        b.active["1"] = card(1)
        b.fail = "/channels/1"
        with self.assertRaises(RuntimeError):
            sync(b)
        self.assertFalse(b.writes)
        self.assertNotIn(eng.TAG_DONE, b.active["1"]["applied_tags"])

    def test_title_mentions_do_not_own_another_card(self):
        b = self.board
        b.active["1"] = dict(card(1), name="[toolkit#1] See also [toolkit#2]")
        b.pulls["open"] = [pull(2)]
        self.assertEqual(sync(b)[0]["prs_created"], 1)
        self.assertIn("2", b.active)

    def test_coverage_cursor_falls_back_to_cutover_when_access_is_missing(self):
        b = self.board
        b.previous = "2026-12-26T00:00:00Z"
        b.pulls["closed"] = [pull(1, outcome="merged")]
        self.assertEqual(sync(b)[1], [])
        b.fail = "/actions/workflows/"
        self.assertEqual(sync(b)[1][0]["number"], 1)
        self.assertFalse(b.writes)

    def test_failed_create_does_not_count_as_a_completed_receipt(self):
        b = self.board
        b.pulls["open"] = [pull(1)]
        b.fail = f"POST /channels/{eng.CH_FORUM_BOARD}/threads"
        with self.assertRaisesRegex(RuntimeError, "Cannot save R1 receipt"):
            sync(b)
        self.assertFalse(b.active)

    def test_dry_run_uses_only_read_requests(self):
        b = self.board
        b.pulls["open"] = [pull(1)]
        client = eng.HttpClient("", "", dry_run=True)

        def request(method, url, headers, **kwargs):
            self.assertEqual(method, "GET")
            if url.startswith("https://api.github.com/"):
                return b.github(url[len("https://api.github.com"):], **kwargs)
            self.assertTrue(url.startswith("https://discord.com/api/v10/"))
            return b.discord(method, url[len("https://discord.com/api/v10"):])

        with patch.object(client, "_request", side_effect=request), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(eng.run_sync_github_r1(client, BASE)["prs_created"], 1)
        self.assertFalse(b.writes)
