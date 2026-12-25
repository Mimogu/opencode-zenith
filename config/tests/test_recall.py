#!/usr/bin/env python3
"""Offline tests for lib/agy_recall.py, lib/agy_memory_engine.py, and memory_mcp.py."""
import contextlib
import json
import math
import os
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

CFG_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(CFG_DIR, "lib"))
sys.path.insert(1, CFG_DIR)
os.environ["OLLAMA_HOST"] = "127.0.0.1:9"  # no embeddings: exercise the keyword paths
import agy_memory_engine as E
import agy_recall as r
import memory_mcp


def source_db() -> sqlite3.Connection:
    con = sqlite3.connect(":memory:")
    con.execute("CREATE TABLE session_message (session_id TEXT, type TEXT, seq INTEGER, data TEXT)")
    return con


def add(con, sid, seq, typ, data):
    con.execute("INSERT INTO session_message VALUES (?,?,?,?)", (sid, typ, seq, json.dumps(data)))


class RedactTest(unittest.TestCase):
    def test_credentials_are_redacted(self):
        text = ('export FAL_KEY="fal_sk_00000000fakefake0000000000000000:fakefakefakefake0000000000000000" '
                "hf_FAKEfakeFAKEfakeFAKEfake0123456789 sk-abcdefghijklmnopqrstuv AKIAABCDEFGHIJKLMNOP "
                "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456 token: Zx9QwErTy7UiOp3AsDfGh5JkLz8XcVbN")
        out = r.redact(text)
        for leaked in ("fal_sk_0000", "hf_FAKE", "sk-abcdef", "AKIAABCD", "abcdefghijklmnopqrstuvwxyz123456", "Zx9QwErTy7"):
            self.assertNotIn(leaked, out)
        self.assertIn("FAL_KEY=[REDACTED]", out)

    def test_non_secrets_survive(self):
        text = ("/home/user/.config/opencode/plugins/context-engine/index.js commit 8b579d4 "
                "sha 9454ad1b9489daa57ab0a9f4ebe2faaf4dc82b8a0f26c9e5135151abd7c9378d ses_e5f854df2ffehYb2YU5sVWmlJr")
        self.assertEqual(r.redact(text), text)


class GistTest(unittest.TestCase):
    def test_real_session_with_summary(self):
        con = source_db()
        self.addCleanup(con.close)
        add(con, "s", 1, "user", {"text": "Fix the waybar volume module, it stopped showing percent"})
        add(con, "s", 2, "compaction", {"summary": "## Objective\n- fixed waybar; key=sk-abcdefghijklmnopqrstuv"})
        gist = r.build_gist(con, "s", "Waybar volume fix")
        assert gist is not None
        self.assertIn("Summary:", gist)
        self.assertNotIn("sk-abcdef", gist)

    def test_probes_are_skipped(self):
        con = source_db()
        self.addCleanup(con.close)
        add(con, "a", 1, "user", {"text": "say OK in 1 word"})
        for i in range(5):
            add(con, "a", i + 2, "assistant", {"content": [{"type": "text", "text": "OK"}]})
        self.assertIsNone(r.build_gist(con, "a", "Single-word test"))      # tiny request, no summary
        add(con, "b", 1, "user", {"text": "Investigate why my laptop shuts down when the charger is unplugged"})
        add(con, "b", 2, "assistant", {"content": [{"type": "text", "text": "Looking."}]})
        self.assertIsNone(r.build_gist(con, "b", "Laptop shutdown"))        # under 4 assistant steps
        self.assertIsNone(r.build_gist(con, "b", ""))                       # untitled = bench/probe run
        add(con, "c", 1, "user", {"text": "Reply with exactly: OK, nothing else please thanks"})
        add(con, "c", 2, "compaction", {"summary": "  "})
        self.assertIsNone(r.build_gist(con, "c", "x"))                      # empty summary counts as none

    def test_long_single_request_task_is_kept(self):
        con = source_db()
        self.addCleanup(con.close)
        add(con, "d", 1, "user", {"text": "Investigate why my laptop shuts down when the charger is unplugged"})
        for i in range(5):
            add(con, "d", i + 2, "assistant", {"content": [{"type": "text", "text": f"step {i}: checked upower logs"}]})
        gist = r.build_gist(con, "d", "Laptop shutdown on unplug")
        assert gist is not None
        self.assertIn("Outcome: step 4", gist)


class SearchTest(unittest.TestCase):
    def test_keyword_fallback_needs_query_coverage(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.executescript("""
            CREATE TABLE facts (id INTEGER PRIMARY KEY, domain TEXT, title TEXT, content TEXT, origin TEXT,
              verified INT, superseded_by INT, deleted INT DEFAULT 0, access_count INT DEFAULT 0);
            CREATE VIRTUAL TABLE facts_fts USING fts5(title, content, domain, content='facts', content_rowid='id');
            CREATE TRIGGER facts_ai AFTER INSERT ON facts BEGIN
              INSERT INTO facts_fts(rowid, title, content, domain) VALUES (new.id, new.title, new.content, new.domain); END;
            INSERT INTO facts(id, domain, title, content) VALUES (1, 'general', 'omniroute gateway', 'port 20128 on localhost');
        """)
        self.assertEqual([f["id"] for f in r.hybrid_facts(con, "omniroute gateway port")], [1])
        self.assertEqual(r.hybrid_facts(con, "omniroute weather forecast"), [])

    def test_in_memory_kw_cache_never_bleeds_across_separate_connections(self):
        con1 = sqlite3.connect(":memory:")
        con2 = sqlite3.connect(":memory:")
        self.addCleanup(con1.close)
        self.addCleanup(con2.close)
        schema = """
            CREATE TABLE facts (id INTEGER PRIMARY KEY, domain TEXT, title TEXT, content TEXT, origin TEXT,
              verified INT, superseded_by INT, deleted INT DEFAULT 0, access_count INT DEFAULT 0);
        """
        con1.executescript(schema)
        con2.executescript(schema)
        # Same row count, same id, same title/content byte lengths!
        con1.execute("INSERT INTO facts(id, domain, title, content) VALUES (1, 'coding', 'alpha key', 'port 20128 on localhost')")
        con2.execute("INSERT INTO facts(id, domain, title, content) VALUES (1, 'coding', 'bravo key', 'host 11434 on loopback!')")
        self.assertEqual([f["id"] for f in r.hybrid_facts(con1, "alpha port 20128")], [1])
        self.assertEqual(r.hybrid_facts(con2, "alpha port 20128"), [])
        self.assertEqual([f["id"] for f in r.hybrid_facts(con2, "bravo host 11434")], [1])


class GatewayExtractionAndPprTest(unittest.TestCase):
    def test_extraction_gating_url_v1_normalization_and_free_models_env_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "free-models.env"), "w", encoding="utf-8") as fh:
                fh.write("OMNIROUTE_API_KEY=sk-from-env-file\nOMNIROUTE_URL=http://127.0.0.1:20128\n")
            # Without "omniroute" in providers, extraction_allowed() is False
            with open(os.path.join(tmp, "zenith-config.json"), "w", encoding="utf-8") as fh:
                json.dump({
                    "version": 1, "routingProfile": "subscription-saver",
                    "providers": ["opencode", "nvidia"],
                    "localModels": [], "paidModels": [], "paidActions": [],
                }, fh)
            with patch.dict(os.environ, {
                "OPENCODE_CONFIG_DIR": tmp,
                "OMNIROUTE_API_KEY": "",
                "OMNIROUTE_URL": "http://127.0.0.1:20128",
                "MEMORY_EXTRACT_MODEL": "omniroute/omni-quick",
            }, clear=False):
                self.assertFalse(r.extraction_allowed())
                self.assertIsNone(r._chat("hello"))

                # Enabling "omniroute" in providers unlocks extraction, reads key from free-models.env,
                # strips "omniroute/" wire prefix, and normalizes OMNIROUTE_URL to /v1/chat/completions
                with open(os.path.join(tmp, "zenith-config.json"), "w", encoding="utf-8") as fh:
                    json.dump({
                        "version": 1, "routingProfile": "subscription-saver",
                        "providers": ["opencode", "omniroute"],
                        "localModels": [], "paidModels": [], "paidActions": [],
                    }, fh)
                self.assertTrue(r.extraction_allowed())

                captured: dict[str, str] = {}

                class FakeResp:
                    def __enter__(self):
                        return self

                    def __exit__(self, *exc):
                        return False

                    def read(self):
                        return json.dumps({"choices": [{"message": {"content": '{"facts":[]}'}}]}).encode()

                def fake_open(req, timeout=180):
                    captured["url"] = req.full_url
                    captured["auth"] = req.get_header("Authorization")
                    captured["model"] = json.loads(req.data.decode())["model"]
                    return FakeResp()

                with patch("urllib.request.urlopen", side_effect=fake_open):
                    ans = r._chat("extract")
                self.assertEqual(ans, '{"facts":[]}')
                self.assertEqual(captured["url"], "http://127.0.0.1:20128/v1/chat/completions")
                self.assertEqual(captured["auth"], "Bearer sk-from-env-file")
                self.assertEqual(captured["model"], "omni-quick")

    def test_ppr_expand_handles_nan_inf_self_loops_empty_and_max_nodes(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.execute("CREATE TABLE memory_edges (src_id TEXT, dst_id TEXT, weight REAL, valid_until TEXT)")
        # Self-loops and invalid weights only -> empty dict, no NaN
        con.executemany(
            "INSERT INTO memory_edges VALUES (?,?,?,NULL)",
            [("1", "1", 1.0), ("1", "2", 0.0), ("1", "3", -5.0), ("1", "4", float("nan")), ("1", "5", float("inf"))],
        )
        self.assertEqual(r.ppr_expand(con, {"1": 1.0}), {})
        self.assertEqual(r.ppr_expand(con, {"1": float("nan"), "2": float("inf")}), {})

        # Star graph with max_nodes=3 strictly caps adjacency size and produces finite positive ranks
        con.executemany(
            "INSERT INTO memory_edges VALUES (?,?,?,NULL)",
            [("1", "10", 1.0), ("1", "11", 1.0), ("1", "12", 1.0), ("1", "13", 1.0)],
        )
        scores = r.ppr_expand(con, {"1": 1.0}, max_nodes=3)
        self.assertLessEqual(len(scores), 3)
        self.assertTrue(all(math.isfinite(v) and v > 0 for v in scores.values()))

    def test_fts5_injection_bitemporal_invalidation_and_fresh_memory_mcp(self):
        with tempfile.TemporaryDirectory() as tmp:
            fallback_db = os.path.join(tmp, "legacy.db")
            with contextlib.closing(sqlite3.connect(fallback_db)) as fcon:
                fcon.execute("CREATE VIRTUAL TABLE search_index USING fts5(id, title, content_snippet)")
                fcon.execute("INSERT INTO search_index VALUES ('1', 'C++ & OmniRoute', 'Runs on port 20128')")
                fcon.commit()

            eng = E.AGYMemoryEngine(os.path.join(tmp, "mem"), fallback_db_path=fallback_db)
            # Hostile FTS5 syntax characters never raise sqlite3.OperationalError
            for hostile in ('port:20128 "unclosed', 'omniroute -c++ (test)*', 'AND OR NOT NEAR ^ :', '""'):
                hits = eng._fallback_search(hostile, 5)
                self.assertIsInstance(hits, list)
            self.assertEqual(len(eng._fallback_search('omniroute "port:20128" (c++)*', 5)), 1)

            # Bi-temporal self-cycle guard & non-existent FK safety on l1_promotion_queue
            fid = eng.add_fact("coding", "Preferred runtime", "Uses Bun for JS tests", origin="user-statement", verified=1)
            with eng._get_connection() as con:
                con.execute("INSERT INTO l1_promotion_queue (fact_id, access_count, status) VALUES (?, 6, 'approved')", (fid,))
                con.commit()
            with self.assertRaises(ValueError):
                eng.invalidate_memory(fid, superseded_by=fid)
            # External/non-existent superseded_by does not crash with FOREIGN KEY IntegrityError
            self.assertTrue(eng.invalidate_memory(fid, superseded_by=999999))
            self.assertFalse(eng.invalidate_memory(fid))

            # Soft-delete is idempotent (second call returns False) and lone surrogates don't crash hashing
            fid2 = eng.add_fact("coding", "Surrogate safe", "Terminal chunk \ud83d ok", origin="verified-fact", verified=1)
            self.assertTrue(eng.soft_delete_fact(fid2))
            self.assertFalse(eng.soft_delete_fact(fid2))
            self.assertIsNone(r.unpack(b"12345"))  # misaligned 5-byte blob

            # Fresh install where OPENCODE_MEMORY_DB does not exist yet never crashes memory_sessions / memory_audit
            missing_db = os.path.join(tmp, "nonexistent", "l2_memory.db")
            with patch.dict(os.environ, {"OPENCODE_MEMORY_DB": missing_db}, clear=False):
                self.assertEqual(memory_mcp.call("memory_sessions", {"query": "waybar"}), "(no matching past session)")
                self.assertEqual(memory_mcp.call("memory_audit", {"limit": 10}), "(audit log empty)")


if __name__ == "__main__":
    unittest.main()
