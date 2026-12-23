#!/usr/bin/env python3
"""Offline tests for sentinel.tick: per-category failover, free-cap routing,
probe-verified failback and probe throttling. No model calls."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

CFG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CFG)
import oclib  # noqa: E402
import sentinel  # noqa: E402

F1, F2 = "opencode/a-free", "opencode/b-free"
GW, OR = "omniroute/omni-code", "openrouter/x/y:free"
LADDERS = {"categories": {
    "build": [F1, F2, GW], "plan": [F2, F1, GW], "explore": [F1, GW],
    "review": [F2, GW], "quick": [F1, OR, GW]}}


def fixture_policy(tc: unittest.TestCase) -> dict:
    policy = {"version": 1, "routingProfile": "subscription-saver",
              "providers": ["opencode", "openrouter", "omniroute"],
              "localModels": [GW, "omniroute/agy/claude-sonnet-4-6"],
              "nonFreeModels": [], "paidModels": [], "paidActions": [],
              "excludedModels": [], "weakModels": []}
    mock = patch.object(oclib, "routing_policy", return_value=policy)
    mock.start()
    tc.addCleanup(mock.stop)
    return policy


class Env:
    def __init__(self):
        self.ledger: dict = {}
        self.cap = False
        self.probe_results: dict[str, str] = {}
        self.probed: list[str] = []
        self.agents: dict = {}
        self.config: dict = {"model": F1, "small_model": F1}
        self.steps: dict[str, float] = {}

    def install(self, tc: unittest.TestCase):
        fixture_policy(tc)
        saved = {n: getattr(oclib, n) for n in (
            "load_ladders", "load_json", "load_ledger", "free_limit_since",
            "sync_agents", "sync_config_models", "log", "ledger_record", "step_latency")}
        saved_probe = sentinel.probe
        tc.addCleanup(lambda: [setattr(oclib, n, f) for n, f in saved.items()])
        tc.addCleanup(lambda: setattr(sentinel, "probe", saved_probe))
        oclib.load_ladders = lambda: {"categories": {k: list(v) for k, v in LADDERS["categories"].items()}}
        oclib.load_json = lambda path, default=None: dict(self.config)
        oclib.load_ledger = lambda: dict(self.ledger)
        oclib.free_limit_since = lambda since: self.cap

        def fake_sync_agents(lad: dict | None = None) -> int:
            cats = (lad or {}).get("categories") or {}
            self.agents.update({c: ch[0] for c, ch in cats.items() if ch})
            return 0

        def fake_sync_models(lad: dict | None = None) -> None:
            cats = (lad or {}).get("categories") or {}
            for key, cat in (("model", "build"), ("small_model", "quick")):
                if cats.get(cat):
                    self.config[key] = cats[cat][0]

        def fake_ledger_record(model: str, ok: bool, error: str = "", retry_after: int | None = None) -> None:
            if ok:
                self.ledger.pop(model, None)

        oclib.sync_agents = fake_sync_agents
        self.sync_models = saved["sync_config_models"]
        oclib.sync_config_models = fake_sync_models
        oclib.ledger_record = fake_ledger_record
        oclib.log = lambda *a, **k: None
        self.steps = {}
        oclib.step_latency = lambda since, min_steps=6, until_s=None: dict(self.steps)

        def fake_probe(model: str) -> str:
            self.probed.append(model)
            res = self.probe_results.get(model, "ok")
            if res == "ok":
                self.ledger.pop(model, None)
            return res

        sentinel.probe = fake_probe


class SentinelTest(unittest.TestCase):
    def setUp(self):
        self.env = Env()
        self.env.install(self)
        self.st = sentinel.State()

    def test_all_healthy_uses_every_head(self):
        eff = sentinel.tick(self.st, now=1000)
        self.assertEqual(eff, {c: ch[0] for c, ch in LADDERS["categories"].items()})
        self.assertEqual(self.env.probed, [])
        self.assertEqual(self.env.config["model"], F1)

    def test_failed_model_is_skipped_in_every_category(self):
        self.env.ledger[F1] = {"cooldown_until": 5000}
        eff = sentinel.tick(self.st, now=1000)
        self.assertEqual(eff["build"], F2)
        self.assertEqual(eff["explore"], GW)
        self.assertEqual(eff["quick"], OR)
        self.assertEqual(eff["plan"], F2)
        self.assertEqual(self.env.probed, [], "no probe while still inside the backoff")
        self.assertEqual(self.env.agents["build"], F2)

    def test_slow_head_is_passed_over_then_tried_again(self):
        self.env.steps = {F1: 31.0, F2: 3.0}
        eff = sentinel.tick(self.st, now=1000)
        self.assertEqual(eff["build"], F2, "31 s/step: new sessions go to the next model")
        self.assertEqual(self.env.config["model"], F2)
        self.env.steps = {F2: 3.0}  # no new steps on F1 while it is passed over
        eff = sentinel.tick(self.st, now=1000 + sentinel.SLOW_HOLD + 1)
        self.assertEqual(eff["build"], F1, "after the hold it is tried again")
        self.env.steps = {F1: 25.0, F2: 30.0}
        eff = sentinel.tick(sentinel.State(), now=1000)
        self.assertEqual(eff["build"], GW, "both free models slow: the next one in the chain")
        self.env.steps = {F1: 25.0, F2: 30.0, GW: 40.0}
        eff = sentinel.tick(sentinel.State(), now=1000)
        self.assertEqual(eff["build"], F1, "everything slow: the head, never none")

    def test_recovers_only_after_a_successful_probe(self):
        self.env.ledger[F1] = {"cooldown_until": 5000}
        sentinel.tick(self.st, now=1000)
        self.env.probe_results[F1] = "fail"
        eff = sentinel.tick(self.st, now=6000)  # backoff over, probe fails
        self.assertEqual(self.env.probed, [F1])
        self.assertEqual(eff["build"], F2)
        self.env.probe_results[F1] = "ok"
        eff = sentinel.tick(self.st, now=6000 + sentinel.PROBE_INTERVAL + 1)
        self.assertEqual(eff["build"], F1, "back to the head once it probes healthy (affinity window expired)")
        self.assertEqual(self.env.config["model"], F1)

    def test_pick_affinity_holds_briefly_then_releases(self):
        st = sentinel.State()
        chain = [F1, F2]
        self.assertEqual(sentinel.pick(chain, st, {}, now=1000, current=F2, since=900), F2)
        self.assertEqual(sentinel.pick(chain, st, {}, now=1000, current=F2, since=0), F1)
        self.assertEqual(sentinel.pick(chain, st, {F2: {}}, now=1000, current=F2, since=900), F1)

    def test_probe_throttled_per_model(self):
        self.env.ledger[F1] = {"cooldown_until": 0}
        self.env.probe_results[F1] = "fail"
        sentinel.tick(self.st, now=1000)
        sentinel.tick(self.st, now=1060)
        self.assertEqual(self.env.probed, [F1])

    def test_free_cap_routes_every_category_past_opencode_free(self):
        self.env.cap = True
        self.env.probe_results = {F1: "capped", F2: "capped"}
        eff = sentinel.tick(self.st, now=1000)
        for cat, m in eff.items():
            self.assertFalse(sentinel.is_opencode_free(m), (cat, m))
        self.assertEqual(len(self.env.probed), 1, "one probe answers for the whole account-wide cap")
        self.assertEqual(self.env.config["model"], GW)

    def test_capped_probes_are_throttled_account_wide(self):
        self.env.cap = True
        self.env.probe_results = {F1: "capped", F2: "capped"}
        for minute in range(10):
            sentinel.tick(self.st, now=1000 + 60 * minute)
        self.assertEqual(len(self.env.probed), 1, self.env.probed)
        sentinel.tick(self.st, now=1000 + sentinel.PROBE_INTERVAL + 1)
        self.assertEqual(len(self.env.probed), 2)

    def test_cap_lifts_and_clears_all_opencode_free_account_limits(self):
        other_free = "opencode/c-free"
        self.env.ledger = {
            F1: {"cooldown_until": 500, "last_error": "account limit"},
            F2: {"cooldown_until": 500, "last_error": "account limit"},
            other_free: {"cooldown_until": 500, "last_error": "account limit"},
            "opencode/d-free": {"cooldown_until": 5000, "last_error": "ECONNRESET"},
            OR: {"cooldown_until": 5000, "last_error": "account limit"},
        }
        self.env.cap = True
        self.env.probe_results = {F1: "capped"}
        sentinel.tick(self.st, now=1000)
        self.env.cap = False
        self.env.probe_results = {F1: "ok"}
        eff = sentinel.tick(self.st, now=1000 + sentinel.PROBE_INTERVAL + 1)
        self.assertEqual(eff["build"], F1)
        self.assertEqual(eff["plan"], F2)
        self.assertFalse(self.st.capped)
        self.assertNotIn(F1, self.env.ledger)
        self.assertNotIn(F2, self.env.ledger)
        self.assertNotIn(other_free, self.env.ledger)
        self.assertIn("opencode/d-free", self.env.ledger)
        self.assertIn(OR, self.env.ledger)

    def test_usable_uses_ledger_available_with_now(self):
        st = sentinel.State()
        ledger = {F1: {"cooldown_until": 2000}}
        self.assertFalse(sentinel.usable(F1, st, ledger, now=1500))
        self.assertTrue(sentinel.usable(F1, st, ledger, now=2500))

    def test_only_one_provider_recovers_without_a_working_fallback(self):
        oclib.routing_policy()["providers"] = ["opencode"]
        self.env.cap = True
        self.env.probe_results = {F1: "capped", F2: "capped"}
        sentinel.tick(self.st, now=1000)
        sentinel.tick(self.st, now=1060)
        self.assertEqual(len(self.env.probed), 1)
        self.env.probe_results.clear()
        sentinel.tick(self.st, now=2000)
        self.assertFalse(self.st.capped)
        self.assertEqual(len(self.env.probed), 2)

    def test_all_down_respects_backoff_and_recovers_one_route(self):
        oclib.routing_policy()["providers"] = ["opencode"]
        self.env.ledger = {F1: {"cooldown_until": 3000}, F2: {"cooldown_until": 1500}}
        sentinel.tick(self.st, now=1000)
        self.assertEqual(self.env.probed, [])
        eff = sentinel.tick(self.st, now=1600)
        self.assertEqual(self.env.probed, [F2])
        self.assertEqual(eff["build"], F2)

    def test_slow_healthy_head_needs_no_probe(self):
        self.env.steps = {F1: 40}
        sentinel.tick(self.st, now=1000)
        self.assertEqual(self.env.probed, [])

    def test_paid_fallback_must_not_become_global_default(self):
        paid = "openai/example"
        policy = oclib.routing_policy()
        policy.update(routingProfile="maximum-quality", paidModels=[paid], paidActions=["fallback"])
        policy["providers"].append("openai")
        self.assertTrue(oclib.route_allowed(paid, "fallback", policy))
        with patch.object(oclib, "update_config", side_effect=lambda f: f(self.env.config)):
            self.env.sync_models({"categories": {"build": [paid, F1], "quick": [paid, F2]}})
        self.assertEqual(self.env.config, {"model": F1, "small_model": F2})

    def test_pin_freezes_routing(self):
        self.env.config["pin_model"] = True
        self.env.ledger[F1] = {"cooldown_until": 5000}
        sentinel.tick(self.st, now=1000)
        self.assertEqual(self.env.agents, {})


class RoutingPolicyTest(unittest.TestCase):
    def test_direct_probe_rechecks_background_consent(self):
        with patch.object(oclib, "routing_policy", return_value={}), \
                patch.object(oclib, "run_model") as run, patch.object(oclib, "ledger_record") as record:
            self.assertEqual(sentinel.probe("other/model"), "blocked")
            run.assert_not_called()
            record.assert_not_called()

    def test_routing_policy_follows_redirected_config_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            custom_pol = {
                "version": 1, "routingProfile": "free-only",
                "providers": ["opencode"], "localModels": [],
                "paidModels": [], "paidActions": [],
                "excludedModels": ["opencode/bad-free"],
            }
            with open(os.path.join(tmp, "zenith-config.json"), "w", encoding="utf-8") as f:
                json.dump(custom_pol, f)
            with patch.object(oclib, "CONFIG_DIR", tmp):
                loaded = oclib.routing_policy()
            self.assertEqual(loaded.get("routingProfile"), "free-only")
            self.assertEqual(loaded.get("excludedModels"), ["opencode/bad-free"])

    def test_ledger_prune_removes_entries_expired_over_24h(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger_file = os.path.join(tmp, ".cooldown_state.json")
            now = 200_000.0
            initial = {
                "old/expired": {"cooldown_until": now - 90_000, "failures": 2},
                "recent/expired": {"cooldown_until": now - 3600, "failures": 1},
                "active/cooling": {"cooldown_until": now + 600, "failures": 1},
            }
            oclib.atomic_write_json(ledger_file, initial)
            with patch.object(oclib, "LEDGER_PATH", ledger_file):
                removed = oclib.ledger_prune(now=now)
                after = oclib.load_ledger()
            self.assertEqual(removed, 1)
            self.assertNotIn("old/expired", after)
            self.assertIn("recent/expired", after)
            self.assertIn("active/cooling", after)

    def test_update_config_skips_rewrite_when_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg_file = os.path.join(tmp, "opencode.json")
            oclib.atomic_write_json(cfg_file, {"model": "openai/manual", "theme": "dark"})
            with patch.object(oclib, "CONFIG_PATH", cfg_file), \
                    patch.object(oclib, "atomic_write_json", wraps=oclib.atomic_write_json) as writer:
                oclib.update_config(lambda c: None)
                self.assertEqual(writer.call_count, 0)
                oclib.update_config(lambda c: c.update(theme="light"))
                self.assertEqual(writer.call_count, 1)

    def test_sync_config_models_supports_v2_agents_title_model(self):
        cfg = {"model": F1, "agents": {"title": {"model": "opencode/old-free"}}}
        policy = {"version": 1, "routingProfile": "subscription-saver",
                  "providers": ["opencode"], "localModels": [], "paidModels": [], "paidActions": []}
        with patch.object(oclib, "routing_policy", return_value=policy), \
                patch.object(oclib, "update_config", side_effect=lambda f: f(cfg)):
            oclib.sync_config_models({"categories": {"build": [F2, F1], "quick": [F2, F1]}})
        self.assertEqual(cfg["model"], F2)
        self.assertEqual(cfg["agents"]["title"]["model"], F2)
        self.assertNotIn("small_model", cfg)

    def test_local_profile_never_uses_free_cloud(self):
        policy = {"version": 1, "routingProfile": "subscription-saver",
                  "providers": ["local"], "localModels": ["local/test"]}
        for action in ("fallback", "subagent", "background", "default"):
            self.assertFalse(oclib.route_allowed(F1, action, policy))
            self.assertFalse(oclib.route_allowed(OR, action, policy))
            self.assertTrue(oclib.route_allowed("local/test", action, policy))

    def test_saver_blocks_unknown_and_paid_even_when_requested(self):
        policy = {"version": 1, "routingProfile": "subscription-saver", "providers": ["opencode", "other"],
                  "paidModels": ["other/model"], "paidActions": ["background"], "localModels": []}
        self.assertTrue(oclib.route_allowed(F1, "background", policy))
        for model in ("other/model", "other/fake-free", OR, GW):
            self.assertFalse(oclib.route_allowed(model, "background", policy))
        self.assertFalse(oclib.route_allowed(F1, "background", {}))

    def test_free_named_fallback_allowed_without_provider_listing(self):
        policy = {"version": 1, "routingProfile": "subscription-saver", "providers": ["opencode"],
                  "paidModels": [], "paidActions": [], "localModels": []}
        self.assertTrue(oclib.route_allowed("openrouter/nvidia/nemotron-3.5-super-vl:free", "fallback", policy))
        self.assertFalse(oclib.route_allowed("openrouter/nvidia/nemotron-3.5-super-vl:free", "background", policy))
        self.assertFalse(oclib.route_allowed("explabs/gpt-6-luna", "fallback", policy))

    def test_omniroute_free_by_default_unless_non_free(self):
        policy = {"version": 1, "routingProfile": "subscription-saver", "providers": ["opencode", "omniroute"],
                  "paidModels": [], "paidActions": [], "localModels": [],
                  "nonFreeModels": ["omniroute/openai/gpt-6.3-astra", "omniroute/antigravity/claude-opus-4-6-thinking"]}
        for action in ("fallback", "subagent", "background"):
            self.assertTrue(oclib.route_allowed("omniroute/omni-quick", action, policy))
            self.assertTrue(oclib.route_allowed("omniroute/any-future-model", action, policy))
            self.assertFalse(oclib.route_allowed("omniroute/openai/gpt-6.3-astra", action, policy))
            self.assertFalse(oclib.route_allowed("omniroute/antigravity/claude-opus-4-6-thinking", action, policy))
        self.assertTrue(oclib.is_free("omniroute/omni-quick", policy))
        self.assertFalse(oclib.is_free("omniroute/openai/gpt-6.3-astra", policy))
        without = {**policy, "providers": ["opencode"]}
        self.assertFalse(oclib.route_allowed("omniroute/omni-quick", "fallback", without))

    def test_free_limit_since_detects_opencode_go_active(self):
        orig_log = oclib.OPENCODE_LOG
        with tempfile.NamedTemporaryFile("w", delete=False) as tf:
            tf.write('timestamp=2026-12-22T04:05:00.000Z level=ERROR cause="OpenCode Go is active. Switch to an OpenCode Go model to keep going."\n')
            path = tf.name
        try:
            oclib.OPENCODE_LOG = path
            from datetime import datetime, timezone
            t0 = datetime(2026, 12, 22, 4, 4, 0, tzinfo=timezone.utc).timestamp()
            self.assertTrue(oclib.free_limit_since(t0))
        finally:
            oclib.OPENCODE_LOG = orig_log
            os.unlink(path)


class StrongAlertTest(unittest.TestCase):
    """Every strong route failing for STRONG_DOWN_ALERT_S -> one alert with the gateway's own words;
    one working again -> one 'back' note. 2026-11-07: 11 h on weak models without a word."""
    def setUp(self):
        fixture_policy(self)
        self.sent: list[tuple[str, str]] = []
        self.logs: list[str] = []
        saved = (sentinel.notify, sentinel.gateway_says, sentinel.strong_routes, oclib.log)
        self.addCleanup(lambda: setattr(sentinel, "notify", saved[0]) or setattr(sentinel, "gateway_says", saved[1])
                        or setattr(sentinel, "strong_routes", saved[2]) or setattr(oclib, "log", saved[3]))
        sentinel.notify = lambda summary, body, urgency="critical": self.sent.append((summary, body))
        sentinel.gateway_says = lambda m: "answered: This version of Antigravity is no longer supported."
        self.real_routes = saved[2]
        sentinel.strong_routes = lambda cfg: ["omniroute/agy/claude-sonnet-4-6", GW]
        oclib.log = lambda name, msg, *a, **k: self.logs.append(msg)

    def test_alert_after_threshold_once_then_back(self):
        st, down = sentinel.State(), {"omniroute/agy/claude-sonnet-4-6": {}, GW: {}}
        sentinel.check_strong(st, {}, down, 1000.0)
        sentinel.check_strong(st, {}, down, 1000.0 + sentinel.STRONG_DOWN_ALERT_S - 1)
        self.assertEqual(self.sent, [])
        sentinel.check_strong(st, {}, down, 1000.0 + sentinel.STRONG_DOWN_ALERT_S)
        sentinel.check_strong(st, {}, down, 1000.0 + sentinel.STRONG_DOWN_ALERT_S + 60)
        self.assertEqual(len(self.sent), 1)
        self.assertIn("no longer supported", self.sent[0][1])
        sentinel.check_strong(st, {}, {GW: {}}, 9999.0)
        self.assertEqual(len(self.sent), 2)
        self.assertIn("back", self.sent[1][0])

    def test_expired_strong_entries_are_retested_not_alerted(self):
        """2026-11-18 review: entries 14 h past their cooldown kept raising 'every strong route failing'."""
        cleared, saved = [], oclib.ledger_record
        self.addCleanup(lambda: setattr(oclib, "ledger_record", saved))
        oclib.ledger_record = lambda m, ok, *a, **k: cleared.append((m, ok))
        sentinel.gateway_says = lambda m: "answered: OK"
        st, down = sentinel.State(), {"omniroute/agy/claude-sonnet-4-6": {"cooldown_until": 10.0}, GW: {"cooldown_until": 10.0}}
        for t in range(1000, 1000 + 2 * sentinel.STRONG_DOWN_ALERT_S, 60):
            sentinel.check_strong(st, {}, down, float(t))
        self.assertEqual(self.sent, [])
        self.assertEqual(cleared[0], ("omniroute/agy/claude-sonnet-4-6", True))

    def test_one_route_working_means_no_alert(self):
        st = sentinel.State()
        for t in range(0, 7200, 60):
            sentinel.check_strong(st, {}, {GW: {}}, float(t))
        self.assertEqual(self.sent, [])

    def test_strong_routes_pool(self):
        cfg = {"providers": {"omniroute": {"models": {"omni-code": {}, "agy/claude-sonnet-4-6": {},
               "omni-quick": {}, "antigravity/claude-opus-4-6-thinking": {}}}}}
        saved = oclib.load_json
        self.addCleanup(lambda: setattr(oclib, "load_json", saved))
        oclib.load_json = lambda path, default=None: {"ranking": []}
        self.assertEqual(self.real_routes(cfg), ["omniroute/agy/claude-sonnet-4-6",
                         "omniroute/antigravity/claude-opus-4-6-thinking", "omniroute/omni-code"])


if __name__ == "__main__":
    unittest.main(verbosity=1)
