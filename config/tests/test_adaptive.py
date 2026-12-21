#!/usr/bin/env python3
"""Offline tests for adaptive.py. No network and no model calls."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

CFG = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CFG))
import adaptive
import model_lab
import oclib


class AdaptiveTest(unittest.TestCase):
    def test_paid_matching_skips_unscored_variants_and_free_routers(self):
        policy = {"localModels": ["openai/local"]}
        catalog = ["openai/gpt-6.3-astra", "openai/gpt-6.3-astra-fast", "openai/local",
                   "opencode/x-free", "provider/no-score"]
        sources = {"terminal": {"scores": {"gpt-6-3-astra": 68.18}}}
        ranked, unknown, free = adaptive.rank_catalog(catalog, sources, policy)
        self.assertEqual([r["model"] for r in ranked], ["openai/gpt-6.3-astra"])
        self.assertEqual(unknown, ["openai/gpt-6.3-astra-fast", "provider/no-score"])
        self.assertEqual(free, ["openai/local", "opencode/x-free"])

    def test_no_paid_means_no_paid_work(self):
        ranked, unknown, free = adaptive.rank_catalog([], {}, {})
        self.assertEqual((ranked, unknown, free), ([], [], []))

    def test_adjustment_is_bounded_until_sample(self):
        self.assertEqual(adaptive.adjustment(9, 0, 0, 0, 1), 0)
        big = adaptive.adjustment(100, 20, 0, 0, 30)
        self.assertTrue(-5 <= big <= 3)


class ClassifyTest(unittest.TestCase):
    def test_meta_zero_cost_is_free_without_suffix(self):
        meta = {"groq/x": {"cost_input": 0, "cost_output": 0}}
        self.assertEqual(adaptive.classify("groq/x", meta, []), "free")

    def test_meta_priced_is_paid(self):
        meta = {"openai/x": {"cost_input": 8, "cost_output": 40}}
        self.assertEqual(adaptive.classify("openai/x", meta, []), "paid")

    def test_missing_meta_is_paid_not_free(self):
        self.assertEqual(adaptive.classify("some/x", {}, []), "paid")

    def test_no_implicit_free_gateway(self):
        self.assertEqual(adaptive.classify("explabs/gpt-6-luna", {}, []), "paid")

    def test_fresh_public_scores_do_not_contact_leaderboards(self):
        old = {name: {"at": 100, "scores": {}} for name in adaptive.SOURCES}
        with patch.object(adaptive.urllib.request, "urlopen") as fetch:
            self.assertEqual(adaptive.public_scores(old, 101), old)
            fetch.assert_not_called()

    def test_non_chat_skipped_and_suffix_free(self):
        self.assertEqual(adaptive.classify("openai/text-embedding-3-small", {}, []), "skip")
        self.assertEqual(adaptive.classify("opencode/x-free", {}, []), "free")
        self.assertEqual(adaptive.classify("openrouter/x/y:free", {}, []), "free")


class PaidLadderTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        original = {}
        for name in ("LADDERS_PATH", "CONFIG_PATH", "STATE_DIR", "LEDGER_PATH", "LOG_DIR", "LOG_MAX_FILES"):
            if hasattr(oclib, name):
                original[name] = getattr(oclib, name)
        self.addCleanup(lambda: [setattr(oclib, k, v) for k, v in original.items()])
        for name in ("LADDERS_PATH", "CONFIG_PATH"):
            setattr(oclib, name, str(self.root / Path(original[name]).name))
        oclib.STATE_DIR = str(self.root)
        if hasattr(oclib, "LEDGER_PATH"):
            oclib.LEDGER_PATH = str(self.root / "ledger.json")
        if hasattr(oclib, "LOG_DIR"):
            oclib.LOG_DIR = str(self.root)
        if hasattr(oclib, "LOG_MAX_FILES"):
            oclib.LOG_MAX_FILES = 1
        policy = {"version": 1, "routingProfile": "subscription-saver", "providers": ["opencode"],
                  "localModels": [], "paidModels": [], "paidActions": []}
        (self.root / "zenith-config.json").write_text(json.dumps(policy))
        mock = patch.object(oclib, "routing_policy", return_value=policy)
        mock.start()
        self.addCleanup(mock.stop)
        (self.root / ".git").mkdir()

    def test_apply_preserves_paid_and_free_observer(self):
        free = "opencode/muse-ember-1.1-free"
        slow = "opencode/subq-savant-1.4-free"
        observed = {free: {"steps": 50, "seconds": 2.0, "errors": 0, "passed": 5, "failed": 0, "delta": 1.2},
                    slow: {"steps": 50, "seconds": 2.0, "errors": 0, "passed": 5, "failed": 0, "delta": -1.2}}
        catalog = {free, slow, "openai/gpt-6.3-astra", "opencode/detected-free"}
        with patch.object(oclib, "list_models", return_value=sorted(catalog)):
            after = model_lab.apply_ladders(
                {free: {"build": 80.0}, slow: {"build": 80.0}}, {}, {free, slow},
                catalog=catalog, steps={},
                paid_ranked=[{"model": "openai/gpt-6.3-astra", "scores": {"terminal": 68.18}}],
                unknown=["openai/gpt-6.3-astra-fast", "provider/text-embedding-3"],
                free_detected=["opencode/detected-free"],
                observed=observed)
        self.assertEqual(after["paid"]["categories"]["build"],
                         ["openai/gpt-6.3-astra", "openai/gpt-6.3-astra-fast"])
        self.assertLess(after["scores"][free]["per_category"]["build"],
                        after["scores"][slow]["per_category"]["build"] + 2.4)
        self.assertIn("opencode/detected-free", after["categories"]["build"])
        self.assertIn("openai/gpt-6.3-astra-fast", after["paid"]["unknown"])
        self.assertEqual(after["paid"]["at"], after["updated"])

    def test_sync_agents_never_pins_primary_agents(self):
        agents = self.root / "agents"
        agents.mkdir()
        for name in ("build.md", "quick.md", "explorer.md"):
            (agents / name).write_text("---\nmodel: opencode/old-free\n---\nbody\n")
        original = oclib.AGENTS_DIR
        self.addCleanup(lambda: setattr(oclib, "AGENTS_DIR", original))
        oclib.AGENTS_DIR = str(agents)
        ladders = {"categories": {"build": ["opencode/new-free"], "quick": ["opencode/q-free"],
                                  "explore": ["opencode/x-free"], "plan": [], "review": []}}
        oclib.sync_agents(ladders)
        self.assertIn("opencode/old-free", (agents / "build.md").read_text())
        self.assertIn("opencode/old-free", (agents / "quick.md").read_text())
        self.assertIn("opencode/x-free", (agents / "explorer.md").read_text())

    def test_no_paid_keeps_free_ladder(self):
        free = "opencode/muse-ember-1.1-free"
        after = model_lab.apply_ladders({free: {"build": 80.0}}, {}, {free},
                                        catalog={free}, steps={}, paid_ranked=[], unknown=[], observed={})
        self.assertEqual(after["paid"], {"categories": {c: [] for c in oclib.CATEGORIES},
                                         "unknown": [], "at": None})
        self.assertIn(free, after["categories"]["build"])


if __name__ == "__main__":
    unittest.main()
