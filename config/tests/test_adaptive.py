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
    # canonical signature: classify(model, meta, local_models, non_free_models)
    KW = dict(local_models=set(), non_free_models=[])

    def test_meta_zero_cost_is_free_without_suffix(self):
        meta = {"groq/x": {"cost_input": 0, "cost_output": 0}}
        self.assertEqual(adaptive.classify("groq/x", meta, **self.KW), "free")

    def test_meta_priced_is_paid(self):
        meta = {"openai/x": {"cost_input": 8, "cost_output": 40}}
        self.assertEqual(adaptive.classify("openai/x", meta, **self.KW), "paid")

    def test_missing_meta_is_paid_not_free(self):
        self.assertEqual(adaptive.classify("some/x", {}, **self.KW), "paid")

    def test_missing_or_one_sided_price_is_not_zero(self):
        self.assertEqual(adaptive.classify("groq/x", {"groq/x": {"cost_input": 0}}, **self.KW), "paid")
        self.assertEqual(adaptive.classify("groq/x", {"groq/x": {"cost_input": 0, "cost_output": None}}, **self.KW), "paid")
        self.assertEqual(adaptive.classify("groq/x", {"groq/x": {}}, **self.KW), "paid")

    def test_declared_or_budgeted_route_alone_is_not_free(self):
        # being declared in opencode.json / belonging to a budgeted provider
        # is not evidence of free; pick the model up as a localModels entry
        # (or have an explicit zero-cost meta entry) to classify it free
        self.assertEqual(adaptive.classify("explabs/gpt-6-luna", {}, **self.KW), "paid")
        kw = dict(local_models={"explabs/gpt-6-luna"}, non_free_models=[])
        self.assertEqual(adaptive.classify("explabs/gpt-6-luna", {}, **kw), "free")

    def test_non_chat_skipped_and_suffix_free(self):
        self.assertEqual(adaptive.classify("openai/text-embedding-3-small", {}, **self.KW), "skip")
        self.assertEqual(adaptive.classify("opencode/x-free", {}, **self.KW), "free")
        self.assertEqual(adaptive.classify("openrouter/x/y:free", {}, **self.KW), "free")

    def test_omniroute_default_free_but_nonfree_exception_wins(self):
        self.assertEqual(adaptive.classify("omniroute/omni-code", {}, **self.KW), "free")
        kw = dict(self.KW, non_free_models=["omniroute/omni-code"])
        self.assertEqual(adaptive.classify("omniroute/omni-code", {}, **kw), "paid")
        # a base-id exception covers every #variant of that route
        self.assertEqual(adaptive.classify("omniroute/omni-code#high", {}, **kw), "paid")

    def test_nonfree_exact_variant_blocks_only_that_variant(self):
        kw = dict(self.KW, non_free_models=["omniroute/omni-code#high"])
        self.assertEqual(adaptive.classify("omniroute/omni-code#high", {}, **kw), "paid")
        self.assertEqual(adaptive.classify("omniroute/omni-code", {}, **kw), "free")
        self.assertEqual(adaptive.classify("omniroute/omni-code#low", {}, **kw), "free")

    def test_nonfree_wins_over_local_and_zero_cost(self):
        kw = dict(local_models={"omniroute/x"}, non_free_models=["omniroute/x"])
        meta = {"omniroute/x": {"cost_input": 0, "cost_output": 0}}
        self.assertEqual(adaptive.classify("omniroute/x", meta, **kw), "paid")

    def test_rank_catalog_honours_policy_nonfree(self):
        policy = {"localModels": [], "nonFreeModels": ["omniroute/blocked"]}
        ranked, unknown, free = adaptive.rank_catalog(
            ["omniroute/blocked", "omniroute/ok", "opencode/x-free"], {}, policy)
        self.assertEqual(free, ["omniroute/ok", "opencode/x-free"])
        self.assertEqual(unknown, ["omniroute/blocked"])
        self.assertEqual(ranked, [])


def custom_policy(**over):
    policy = {"version": 1, "routingProfile": "custom",
              "providers": ["opencode", "openrouter", "omniroute", "openai"],
              "localModels": [], "nonFreeModels": [], "paidModels": ["openai/paid"],
              "paidActions": ["subagent", "fallback", "background"]}
    policy.update(over)
    return policy


class RouteAllowedTest(unittest.TestCase):
    def test_paid_never_background_or_default_even_custom(self):
        policy = custom_policy()
        self.assertFalse(oclib.route_allowed("openai/paid", "background", policy))
        self.assertFalse(oclib.route_allowed("openai/paid", "default", policy))
        self.assertFalse(oclib.route_allowed("openai/paid#high", "background", policy))

    def test_paid_fallback_and_subagent_rescue_preserved(self):
        policy = custom_policy()
        self.assertTrue(oclib.route_allowed("openai/paid", "fallback", policy))
        self.assertTrue(oclib.route_allowed("openai/paid", "subagent", policy))

    def test_omniroute_free_default_but_nonfree_exception_wins(self):
        policy = custom_policy(nonFreeModels=["omniroute/blocked", "omniroute/variant#high"])
        self.assertTrue(oclib.is_free("omniroute/omni-code", policy))
        self.assertTrue(oclib.route_allowed("omniroute/omni-code", "background", policy))
        self.assertFalse(oclib.is_free("omniroute/blocked", policy))
        self.assertFalse(oclib.is_free("omniroute/blocked#high", policy))
        self.assertFalse(oclib.is_free("omniroute/variant#high", policy))
        self.assertTrue(oclib.is_free("omniroute/variant", policy))
        self.assertTrue(oclib.is_free("omniroute/variant#low", policy))
        self.assertFalse(oclib.route_allowed("omniroute/blocked", "background", policy))


class ModelMetaTest(unittest.TestCase):
    def test_missing_cost_is_none_not_zero(self):
        payload = {"prov": {"models": {
            "free1": {"cost": {"input": 0, "output": 0}, "limit": {"context": 10}},
            "unpriced": {"limit": {"context": 10}},
            "half": {"cost": {"input": 0}},
        }}}

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self):
                return json.dumps(payload).encode()

        with patch("urllib.request.urlopen", return_value=FakeResponse()):
            meta = oclib.fetch_model_meta()
        self.assertEqual(meta["prov/free1"]["cost_input"], 0)
        self.assertEqual(meta["prov/free1"]["cost_output"], 0)
        self.assertIsNone(meta["prov/unpriced"]["cost_input"])
        self.assertIsNone(meta["prov/unpriced"]["cost_output"])
        self.assertEqual(meta["prov/half"]["cost_input"], 0)
        self.assertIsNone(meta["prov/half"]["cost_output"])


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
        orig_pol = oclib.routing_policy
        self.addCleanup(lambda: setattr(oclib, "AGENTS_DIR", original))
        self.addCleanup(lambda: setattr(oclib, "routing_policy", orig_pol))
        oclib.AGENTS_DIR = str(agents)
        oclib.routing_policy = lambda: {"version": 1, "routingProfile": "subscription-saver",
            "providers": ["opencode", "omniroute", "openrouter"], "localModels": [], "nonFreeModels": [],
            "paidModels": [], "paidActions": []}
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

    def test_free_detected_cannot_readd_nonfree_or_paid_models(self):
        free = "opencode/muse-ember-1.1-free"
        policy = custom_policy(nonFreeModels=["omniroute/blocked"])
        catalog = {free, "omniroute/blocked", "omniroute/ok", "openai/paid"}
        with patch.object(oclib, "routing_policy", return_value=policy), \
                patch.object(oclib, "list_models", return_value=sorted(catalog)):
            after = model_lab.apply_ladders(
                {free: {"build": 80.0}, "openai/paid": {"build": 99.0}}, {},
                {free, "openai/paid"}, catalog=catalog, steps={},
                paid_ranked=[{"model": "openai/paid", "scores": {"terminal": 90.0}}],
                unknown=[], free_detected=["omniroute/blocked", "openai/paid", "omniroute/ok"])
        chain = after["categories"]["build"]
        self.assertNotIn("omniroute/blocked", chain)
        self.assertNotIn("openai/paid", chain)
        self.assertIn("omniroute/ok", chain)
        self.assertIn(free, chain)

    def test_sync_agents_skips_paid_and_nonfree_heads(self):
        agents = self.root / "agents"
        agents.mkdir(exist_ok=True)
        for name in ("explorer.md",):
            (agents / name).write_text("---\nmodel: opencode/old-free\n---\nbody\n")
        original = oclib.AGENTS_DIR
        orig_pol = oclib.routing_policy
        self.addCleanup(lambda: setattr(oclib, "AGENTS_DIR", original))
        self.addCleanup(lambda: setattr(oclib, "routing_policy", orig_pol))
        oclib.AGENTS_DIR = str(agents)
        oclib.routing_policy = lambda: {"version": 1, "routingProfile": "subscription-saver",
            "providers": ["opencode", "omniroute", "openrouter"], "localModels": [], "nonFreeModels": [],
            "paidModels": [], "paidActions": []}
        policy = custom_policy(nonFreeModels=["omniroute/blocked"])
        ladders = {"categories": {"build": [], "quick": [], "plan": [], "review": [],
                                   "explore": ["openai/paid", "omniroute/blocked", "opencode/x-free"]}}
        with patch.object(oclib, "routing_policy", return_value=policy):
            oclib.sync_agents(ladders)
        self.assertIn("opencode/x-free", (agents / "explorer.md").read_text())

    def test_sync_config_never_picks_paid_but_preserves_manual_model(self):
        cfg = {"model": "openai/manual-choice", "small_model": "opencode/q-free"}
        policy = custom_policy()
        ladders = {"categories": {"build": ["openai/paid", "opencode/new-free"],
                                   "quick": ["openai/paid", "opencode/q2-free"],
                                   "plan": [], "explore": [], "review": []}}
        with patch.object(oclib, "routing_policy", return_value=policy), \
                patch.object(oclib, "update_config", lambda mutator: mutator(cfg)):
            oclib.sync_config_models(ladders)
        # a manual model outside the ladder is preserved, never overwritten
        self.assertEqual(cfg["model"], "openai/manual-choice")
        # the small model syncs automatically, so it must skip the paid head
        self.assertEqual(cfg["small_model"], "opencode/q2-free")


if __name__ == "__main__":
    unittest.main()
