"""Offline tests for sentinel.tick: per-category failover, free-cap routing,
probe-verified failback and probe throttling. No model calls."""

from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import unittest
from datetime import UTC, datetime
from unittest.mock import patch

CFG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CFG)
import oclib
import sentinel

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
        self.baselines: dict[str, float] = {}
        self.completions: dict[str, float] = {}
        self.ladders_meta: dict = {}

    def install(self, tc: unittest.TestCase):
        fixture_policy(tc)
        saved = {n: getattr(oclib, n) for n in (
            "load_ladders", "load_json", "load_ledger", "free_limit_since",
            "sync_agents", "sync_config_models", "log", "ledger_record",
            "step_latency", "baseline_step_latency", "recent_model_completions")}
        saved_probe = sentinel.probe
        tc.addCleanup(lambda: [setattr(oclib, n, f) for n, f in saved.items()])
        tc.addCleanup(lambda: setattr(sentinel, "probe", saved_probe))
        oclib.load_ladders = lambda: {
            "categories": {k: list(v) for k, v in LADDERS["categories"].items()},
            "meta": dict(self.ladders_meta),
        }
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
        self.baselines = {}
        self.completions = {}
        oclib.step_latency = lambda since, min_steps=6, until_s=None: dict(self.steps)
        oclib.baseline_step_latency = lambda *a, **k: dict(self.baselines)
        oclib.recent_model_completions = lambda *a, **k: dict(self.completions)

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
        self.assertEqual(eff["build"], GW, "gateway reasoning model at 40 s/step (< 90 s) is not slow")
        self.env.steps = {F1: 25.0, F2: 30.0, GW: 95.0}
        eff = sentinel.tick(sentinel.State(), now=1000)
        self.assertEqual(eff["build"], F1, "everything slow: the head, never none")

    def test_recovers_only_after_two_consecutive_healthy_probes(self):
        self.env.ledger[F1] = {"cooldown_until": 5000}
        sentinel.tick(self.st, now=1000)
        self.env.probe_results[F1] = "fail"
        eff = sentinel.tick(self.st, now=6000)  # backoff over, probe fails
        self.assertEqual(self.env.probed, [F1])
        self.assertEqual(eff["build"], F2)
        self.env.probe_results[F1] = "ok"
        t1 = 6000 + sentinel.PROBE_INTERVAL + 1
        eff = sentinel.tick(self.st, now=t1)
        self.assertEqual(eff["build"], F2, "single healthy probe must not flip lead back while F2 is healthy")
        self.assertEqual(self.st.probe_passes.get(F1), 1)
        t2 = t1 + sentinel.PROBE_INTERVAL + 1
        eff = sentinel.tick(self.st, now=t2)
        self.assertEqual(eff["build"], F1, "back to head after 2 consecutive healthy probes")
        self.assertEqual(self.env.config["model"], F1)

    def test_hysteresis_resets_on_flapping_probe_or_new_ledger_failure(self):
        self.env.ledger[F1] = {"cooldown_until": 5000}
        sentinel.tick(self.st, now=1000)  # demotes F1, switches build to F2
        # Probe 1 passes (1/2) -> stays on F2
        self.env.probe_results[F1] = "ok"
        t1 = 6000
        eff = sentinel.tick(self.st, now=t1)
        self.assertEqual(eff["build"], F2)
        # Probe 2 fails -> resets streak to 0, stays on F2
        self.env.probe_results[F1] = "fail"
        t2 = t1 + sentinel.PROBE_INTERVAL + 1
        eff = sentinel.tick(self.st, now=t2)
        self.assertEqual(eff["build"], F2)
        self.assertNotIn(F1, self.st.probe_passes)
        # Probe 3 passes (1/2 again) -> still stays on F2
        self.env.probe_results[F1] = "ok"
        t3 = t2 + sentinel.PROBE_INTERVAL + 1
        eff = sentinel.tick(self.st, now=t3)
        self.assertEqual(eff["build"], F2)
        # Real-session failure re-adds F1 to ledger before probe 4 -> resets streak to 0
        self.env.ledger[F1] = {"cooldown_until": t3 + 100}
        t4 = t3 + 200
        sentinel.tick(self.st, now=t4)
        self.assertNotIn(F1, self.st.probe_passes)
        # Needs 2 fresh consecutive healthy probes after the re-failure
        t5 = t3 + sentinel.PROBE_INTERVAL + 1
        eff = sentinel.tick(self.st, now=t5)
        self.assertEqual(eff["build"], F2, "1/2 after re-failure holds F2")
        t6 = t5 + sentinel.PROBE_INTERVAL + 1
        eff = sentinel.tick(self.st, now=t6)
        self.assertEqual(eff["build"], F1, "2/2 consecutive healthy probes promotes F1")

    def test_sticky_affinity_holds_healthy_lead_until_window_expires(self):
        st = sentinel.State()
        chain = [F1, F2]
        # Inside AFFINITY_S (1200s): holds healthy F2 even when F1 is usable
        self.assertEqual(sentinel.pick(chain, st, {}, now=2000, current=F2, since=1000), F2)
        # After AFFINITY_S expires: promotes F1
        self.assertEqual(sentinel.pick(chain, st, {}, now=2000 + sentinel.AFFINITY_S, current=F2, since=2000), F1)
        # If current F2 fails inside affinity window: immediately switches to F1
        self.assertEqual(sentinel.pick(chain, st, {F2: {"cooldown_until": 5000}}, now=2000, current=F2, since=1000), F1)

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

    def test_free_cap_routes_every_category_past_opencode_free_without_wasted_probes(self):
        self.env.cap = True
        self.env.probe_results = {F1: "capped", F2: "capped"}
        eff = sentinel.tick(self.st, now=1000)
        for cat, m in eff.items():
            self.assertFalse(sentinel.is_opencode_free(m), (cat, m))
        self.assertEqual(self.env.probed, [], "active free-tier cap must not waste probes on opencode/*-free")
        self.assertEqual(self.env.config["model"], GW)

    def test_capped_probes_skip_when_active_and_backoff_exponentially_when_still_capped(self):
        # While free_limit_since is active, zero probes are dispatched
        self.env.cap = True
        self.env.probe_results = {F1: "capped", F2: "capped"}
        for minute in range(10):
            sentinel.tick(self.st, now=1000 + 60 * minute)
        self.assertEqual(self.env.probed, [], self.env.probed)

        # Once active log marker ages out, one account-wide recovery probe runs;
        # a "capped" answer triggers exponential backoff (CAP_PROBE_INTERVAL -> 2x -> CAP_PROBE_MAX_S).
        self.env.cap = False
        t1 = 1000 + sentinel.PROBE_INTERVAL + 1
        sentinel.tick(self.st, now=t1)
        self.assertEqual(len(self.env.probed), 1)
        self.assertEqual(self.st.cap_probe_backoff, sentinel.CAP_PROBE_INTERVAL)

        # Still throttled after PROBE_INTERVAL (15 min) — no 15-min probe spam
        sentinel.tick(self.st, now=t1 + sentinel.PROBE_INTERVAL + 1)
        self.assertEqual(len(self.env.probed), 1)

        # Second recovery probe allowed after CAP_PROBE_INTERVAL (1 h), doubles backoff to 2 h
        t2 = t1 + sentinel.CAP_PROBE_INTERVAL + 1
        sentinel.tick(self.st, now=t2)
        self.assertEqual(len(self.env.probed), 2)
        self.assertEqual(self.st.cap_probe_backoff, sentinel.CAP_PROBE_INTERVAL * 2)

        # Still skipped after 1 h (needs 2 h now)
        sentinel.tick(self.st, now=t2 + sentinel.CAP_PROBE_INTERVAL + 1)
        self.assertEqual(len(self.env.probed), 2)

    def test_go_active_ledger_error_skips_opencode_free_probes(self):
        self.env.cap = False
        self.env.ledger = {
            F1: {"cooldown_until": 500, "last_error": "OpenCode Go is active. Switch to an OpenCode Go model."},
        }
        eff = sentinel.tick(self.st, now=1000)
        self.assertTrue(self.st.capped)
        self.assertEqual(self.env.probed, [], "Go-active ledger entry must skip opencode/*-free probes")
        self.assertFalse(sentinel.is_opencode_free(eff["build"]))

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
        self.assertEqual(self.env.probed, [], "no probe while active cap log marker is fresh")
        self.env.cap = False
        self.env.probe_results = {F1: "ok"}
        eff = sentinel.tick(self.st, now=1000 + max(sentinel.PROBE_INTERVAL, sentinel.AFFINITY_S) + 1)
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
        self.assertEqual(self.env.probed, [], "skip probes while free-limit log marker is active")
        self.env.cap = False
        self.env.probe_results.clear()
        sentinel.tick(self.st, now=2000)
        self.assertFalse(self.st.capped)
        self.assertEqual(len(self.env.probed), 1)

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

    def test_direct_probe_short_circuits_when_free_limit_active(self):
        policy = {"version": 1, "routingProfile": "subscription-saver",
                  "providers": ["opencode"], "localModels": [],
                  "nonFreeModels": [], "paidModels": [], "paidActions": []}
        with patch.object(oclib, "routing_policy", return_value=policy), \
                patch.object(oclib, "subscription_free_capped", return_value=False), \
                patch.object(oclib, "free_limit_since", return_value=True), \
                patch.object(oclib, "run_model") as run:
            self.assertEqual(sentinel.probe(F1), "capped")
            run.assert_not_called()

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
            t0 = datetime(2026, 12, 22, 4, 4, 0, tzinfo=UTC).timestamp()
            self.assertTrue(oclib.free_limit_since(t0))
        finally:
            oclib.OPENCODE_LOG = orig_log
            os.unlink(path)

    def test_dynamic_connected_providers_from_sqlite_and_auth_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = os.path.join(tmp, "opencode.db")
            con = sqlite3.connect(db_path)
            con.execute(
                "create table credential ("
                "id text primary key, integration_id text, method_id text, value text, active integer)"
            )
            con.execute(
                "insert into credential values (?,?,?,?,?)",
                ("c1", "future-oauth", "oauth", '{"type":"oauth"}', 1),
            )
            con.execute(
                "insert into credential values (?,?,?,?,?)",
                ("c2", "inactive-prov", "oauth", '{"type":"oauth"}', 0),
            )
            con.commit()
            con.close()
            oclib.atomic_write_json(
                os.path.join(tmp, "auth.json"),
                {"custom-sub": {"type": "api"}},
            )
            with patch.object(oclib, "CONFIG_DIR", tmp), \
                    patch.object(oclib, "DATA_DIR", tmp), \
                    patch.object(oclib, "OPENCODE_DB", db_path), \
                    patch.object(oclib, "routing_policy", return_value={
                        "version": 1, "routingProfile": "subscription-saver",
                        "providers": ["opencode", "omniroute"], "localModels": [],
                        "nonFreeModels": [], "paidModels": [], "paidActions": [],
                    }):
                oclib._CONNECTED_DB_CACHE["path"] = ""
                connected = oclib.connected_providers({})
                self.assertIn("future-oauth", connected)
                self.assertEqual(connected["future-oauth"]["auth"], "oauth")
                self.assertIn("custom-sub", connected)
                self.assertNotIn("inactive-prov", connected)
                self.assertTrue(oclib.is_paid_model("future-oauth/frontier-1", cfg={}))
                self.assertIsNone(sentinel.slow_threshold_s("future-oauth/frontier-1", {}))
                # Zero-cost declared free NIM stays free, not paid
                nim_cfg = {"providers": {"nvidia": {"models": {"free-nim": {"name": "Free NIM (NVIDIA free)"}}}}}
                self.assertFalse(oclib.is_paid_model("nvidia/free-nim", cfg=nim_cfg))
                self.assertEqual(sentinel.slow_threshold_s("nvidia/free-nim", nim_cfg), 25.0)

    def test_sync_config_models_and_sync_agents_skip_capped_opencode_free(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = os.path.join(tmp, "opencode.json")
            ledger_path = os.path.join(tmp, ".cooldown_state.json")
            log_path = os.path.join(tmp, "opencode.log")
            agents_dir = os.path.join(tmp, "agents")
            os.makedirs(agents_dir)
            with open(os.path.join(agents_dir, "explorer.md"), "w", encoding="utf-8") as f:
                f.write("---\nmodel: opencode/muse-ember-1.1-free\n---\nbody\n")
            with open(log_path, "w", encoding="utf-8") as f:
                f.write(
                    'timestamp=2026-12-25T11:50:55.163Z level=WARN cause="AI.Error: Free usage limit reached. '
                    'This workspace has OpenCode Go"\n'
                )
            oclib.atomic_write_json(
                cfg_path,
                {"model": "opencode/muse-ember-1.1-free", "small_model": "opencode/muse-ember-1.1-free"},
            )
            oclib.atomic_write_json(
                ledger_path,
                {"opencode/muse-ember-1.1-free": {"cooldown_until": 9999999999.0, "last_error": "account limit"}},
            )
            ladders = {
                "categories": {
                    "build": ["opencode/muse-ember-1.1-free", "opencode/b-free", GW],
                    "explore": ["opencode/muse-ember-1.1-free", GW],
                    "quick": ["opencode/muse-ember-1.1-free", OR, GW],
                    "plan": [GW],
                    "review": [GW],
                }
            }
            policy = {
                "version": 1,
                "routingProfile": "subscription-saver",
                "providers": ["opencode", "openrouter", "omniroute"],
                "localModels": [],
                "nonFreeModels": [],
                "paidModels": [],
                "paidActions": [],
            }
            with patch.object(oclib, "CONFIG_DIR", tmp), \
                    patch.object(oclib, "CONFIG_PATH", cfg_path), \
                    patch.object(oclib, "LEDGER_PATH", ledger_path), \
                    patch.object(oclib, "AGENTS_DIR", agents_dir), \
                    patch.object(oclib, "OPENCODE_LOG", log_path), \
                    patch.object(oclib, "routing_policy", return_value=policy):
                oclib.sync_config_models(ladders)
                oclib.sync_agents(ladders)
            with open(cfg_path, encoding="utf-8") as fh:
                disk_cfg = json.load(fh)
            with open(os.path.join(agents_dir, "explorer.md"), encoding="utf-8") as fh:
                explorer_md = fh.read()
            self.assertEqual(disk_cfg["model"], GW)
            self.assertEqual(disk_cfg["small_model"], OR)
            self.assertIn(f"model: {GW}", explorer_md)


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


class DynamicCapabilityAndThresholdTest(unittest.TestCase):
    def setUp(self):
        self.env = Env()
        self.env.install(self)
        self.st = sentinel.State()

    def test_paid_and_oauth_plan_models_are_exempt_from_slow_benching(self):
        neon = "google-ai-plan/gemini-4-neon"
        paid_models = [
            neon,
            "anthropic/claude-opus-4-6",
            "openai/gpt-6.3-astra",
            "google/gemini-4-carbon",
            "opencode-go/kimi-k3.1-pro",
            "future-ai-plan/hyper-reasoner-1",
            "openrouter/anthropic/claude-opus-4.6",
            "opencode/paid-enterprise",
        ]
        for m in paid_models:
            self.assertTrue(oclib.is_paid_model(m, cfg={}), m)
            self.assertIsNone(sentinel.slow_threshold_s(m, {}), m)

        # Free-tier direct providers (nvidia/*, explabs/*, opencode/big-pickle) without ladders are FREE, not paid!
        self.assertFalse(oclib.is_paid_model("nvidia/meta/llama-3.3-70b-instruct", cfg={}))
        self.assertEqual(sentinel.slow_threshold_s("nvidia/meta/llama-3.3-70b-instruct", {}), 25.0)
        self.assertFalse(oclib.is_paid_model("explabs/deepseek-v4.1-flash", cfg={}))
        self.assertEqual(sentinel.slow_threshold_s("explabs/deepseek-v4.1-flash", {}), 90.0)
        self.assertFalse(oclib.is_paid_model("opencode/big-pickle", cfg={}))
        self.assertEqual(sentinel.slow_threshold_s("opencode/big-pickle", {}), 25.0)
        # Unless explicitly priced > 0 or listed in ladders["paid"] / paidModels / nonFreeModels
        self.assertTrue(
            oclib.is_paid_model(
                "explabs/gpt-6-luna",
                cfg={},
                ladders={"paid": {"categories": {"build": ["explabs/gpt-6-luna"]}}},
            )
        )
        self.assertTrue(
            oclib.is_paid_model(
                "nvidia/pro-endpoint",
                cfg={"providers": {"nvidia": {"models": {"pro-endpoint": {"cost": {"input": 2.0, "output": 8.0}}}}}},
            )
        )
        # Unknown unconnected non-paid route falls back to False
        self.assertFalse(oclib.is_paid_model("unconnected-free-gw/model-1", cfg={}))

        # Even at 21s, 47s, 120s, and 240s per step, Gemini 4 Neon is NEVER benched by sentinel.
        self.st.slow_until[neon] = 9999.0  # stale slow state is actively cleared
        for latency in (21.0, 47.0, 120.0, 240.0):
            self.env.steps = {neon: latency, F1: 4.0}
            sentinel.tick(self.st, now=1000)
            self.assertNotIn(neon, self.st.slow_until, f"{neon} benched at {latency}s")

    def test_check_strong_forwards_ladders_paid_rankings_to_strong_routes(self):
        cfg = {
            "model": "custom-oauth/novel-frontier-x",
            "providers": {
                "omniroute": {"models": {"omni-code": {}}},
            },
        }
        ladders = {"paid": {"categories": {"build": ["custom-oauth/novel-frontier-x"]}}}
        self.assertIn("custom-oauth/novel-frontier-x", sentinel.strong_routes(cfg, ladders=ladders))
        alerts: list[tuple[str, str]] = []
        with patch.object(sentinel, "notify", side_effect=lambda s, b, u="critical": alerts.append((s, b))), \
                patch.object(sentinel, "gateway_says", side_effect=AssertionError("must not hit gateway")):
            st = sentinel.State()
            for t in range(1000, 1000 + 2 * sentinel.STRONG_DOWN_ALERT_S, 60):
                sentinel.check_strong(
                    st, cfg, {"omniroute/omni-code": {"cooldown_until": 99999.0}}, float(t), ladders=ladders
                )
        self.assertEqual(alerts, [])

    def test_free_and_gateway_reasoning_thresholds_scale_dynamically(self):
        ladders = {
            "categories": {"build": ["opencode/custom-thinker-free", F1]},
            "meta": {
                "opencode/custom-thinker-free": {"reasoning": True, "cost_input": 0, "cost_output": 0},
                "openrouter/scaledown/toolcall:free": {"reasoning": False, "cost_input": 0, "cost_output": 0},
            },
        }
        cfg = {
            "providers": {
                "omniroute": {
                    "models": {
                        "custom-declared-reasoner": {"capabilities": {"reasoning": True}},
                        "omni-code-fast-override": {"capabilities": {"reasoning": False}},
                    }
                }
            }
        }
        # Detected via ladders.json meta.reasoning
        self.assertEqual(sentinel.slow_threshold_s("opencode/custom-thinker-free", cfg, ladders), 90.0)
        self.assertEqual(
            sentinel.slow_threshold_s(
                "opencode/custom-thinker-free", cfg, ladders,
                history_medians={"opencode/custom-thinker-free": 48.0},
            ),
            120.0,
        )
        # Detected via opencode.json capabilities.reasoning
        self.assertEqual(sentinel.slow_threshold_s("omniroute/custom-declared-reasoner", cfg, ladders), 90.0)
        self.assertEqual(sentinel.slow_threshold_s("omniroute/omni-code-fast-override", cfg, ladders), 25.0)
        # Detected via reasoning model family patterns
        for rm in ("opencode/muse-ember-1.1-free", "opencode/deepseek-v4.1-flash-free", GW):
            self.assertEqual(sentinel.slow_threshold_s(rm, cfg, ladders), 90.0, rm)
        # Explicit reasoning=False in ladders.meta stays fast threshold (25s)
        self.assertEqual(sentinel.slow_threshold_s("openrouter/scaledown/toolcall:free", cfg, ladders), 25.0)
        self.assertEqual(
            sentinel.slow_threshold_s(
                "openrouter/scaledown/toolcall:free", cfg, ladders,
                history_medians={"openrouter/scaledown/toolcall:free": 14.0},
            ),
            35.0,
        )

    def test_free_reasoning_tolerates_60s_while_slow_non_reasoning_rotates(self):
        reason_free = "opencode/muse-ember-1.1-free"
        fast_free = "opencode/fast-chat-free"
        oclib.load_ladders = lambda: {
            "categories": {c: [reason_free, fast_free, GW] for c in oclib.CATEGORIES},
            "meta": {
                reason_free: {"reasoning": True, "cost_input": 0, "cost_output": 0},
                fast_free: {"reasoning": False, "cost_input": 0, "cost_output": 0},
            },
        }
        # 60s/step on a free reasoning model is normal thinking -> NOT benched
        self.env.steps = {reason_free: 60.0, fast_free: 4.0}
        eff = sentinel.tick(sentinel.State(), now=1000)
        self.assertEqual(eff["build"], reason_free)

        # 95s/step on free reasoning (>90s) + 30s/step on non-reasoning (>=25s) -> rotates to GW
        self.env.steps = {reason_free: 95.0, fast_free: 30.0, GW: 18.0}
        eff2 = sentinel.tick(sentinel.State(), now=2000)
        self.assertEqual(eff2["build"], GW)

    def test_strong_routes_and_check_strong_recognize_oauth_primary_models(self):
        cfg = {
            "model": "google-ai-plan/gemini-4-neon",
            "providers": {
                "omniroute": {
                    "models": {
                        "omni-code": {},
                        "omni-quick": {},
                        "openrouter/recursive/flint-v1.1:free": {},
                    }
                },
                "nvidia": {
                    "models": {
                        "nvidia/nemotron-3.5-super-vl-120b-a12b": {},
                    }
                },
                "anthropic": {
                    "models": {
                        "claude-fable-5.2": {},
                        "claude-haiku-4.5": {},
                    }
                },
            },
        }
        with patch.object(
            oclib, "load_json",
            return_value={"ranking": [{"model": "nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b", "score": 0.88}]},
        ):
            routes = sentinel.strong_routes(cfg)
        self.assertEqual(
            routes,
            [
                "anthropic/claude-fable-5.2",
                "google-ai-plan/gemini-4-neon",
                "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                "omniroute/omni-code",
            ],
        )
        # While google-ai-plan/gemini-4-neon is healthy as active primary model, check_strong never alerts
        alerts: list[tuple[str, str]] = []
        with patch.object(sentinel, "notify", side_effect=lambda s, b, u="critical": alerts.append((s, b))), \
                patch.object(sentinel, "gateway_says", side_effect=AssertionError("must not hit gateway")):
            st = sentinel.State()
            for t in range(1000, 1000 + 2 * sentinel.STRONG_DOWN_ALERT_S, 60):
                sentinel.check_strong(st, cfg, {"omniroute/omni-code": {"cooldown_until": 99999.0}}, float(t))
        self.assertEqual(alerts, [])

    def test_free_cap_persists_from_ledger_across_restart(self):
        # Sentinel restart (>30m idle so free_limit_since is False) still detects account limit from ledger
        # and does NOT waste probes on sibling opencode/*-free models while the account cap backoff is active.
        self.env.cap = False
        self.env.ledger = {"opencode/muse-ember-1.1-free": {"cooldown_until": 5000, "last_error": "account limit"}}
        eff = sentinel.tick(self.st, now=1000)
        self.assertTrue(self.st.capped)
        self.assertEqual(self.env.probed, [], "no cap probe while account-limit backoff is still active")
        for cat, m in eff.items():
            self.assertFalse(sentinel.is_opencode_free(m), (cat, m))

        # Once the account-limit backoff expires, one probe checks recovery and clears the cap on success
        self.env.probe_results[F1] = "ok"
        eff_recovered = sentinel.tick(self.st, now=6000)
        self.assertFalse(self.st.capped)
        self.assertEqual(self.env.probed, [F1])
        self.assertEqual(eff_recovered["build"], F1)
        self.assertNotIn("opencode/muse-ember-1.1-free", self.env.ledger)

    def test_manual_oauth_primary_model_does_not_thrash_sync_and_clears_expired_ledger(self):
        neon = "google-ai-plan/gemini-4-neon"
        self.env.config = {"model": neon, "small_model": F1}
        sync_calls = 0

        def counting_sync(lad=None):
            nonlocal sync_calls
            sync_calls += 1

        oclib.sync_config_models = counting_sync
        # First tick syncs categories once; second tick with unchanged effective & manual primary must not re-sync!
        sentinel.tick(self.st, now=1000)
        first_calls = sync_calls
        sentinel.tick(self.st, now=1060)
        self.assertEqual(sync_calls, first_calls, "manual primary model must not trigger sync every tick")

        # Expired cooldown entry on non-background-probed OAuth model clears once a real turn succeeds
        self.env.ledger[neon] = {"cooldown_until": 900.0, "backoff": 300, "failures": 4}
        self.env.completions[neon] = 950.0
        sentinel.tick(self.st, now=1120)
        self.assertNotIn(neon, self.env.ledger)

    def test_ledger_record_decays_stale_backoff_after_long_healthy_period(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger_file = os.path.join(tmp, ".cooldown_state.json")
            oclib.atomic_write_json(
                ledger_file,
                {"google-ai-plan/gemini-4-neon": {"failures": 8, "backoff": 900, "cooldown_until": 1000.0}},
            )
            with patch.object(oclib, "LEDGER_PATH", ledger_file):
                # 2 hours after previous cooldown expired, a single new failure starts fresh at 60s, not 900s!
                self.addCleanup(lambda: None)
                sentinel._ORIG_LEDGER_RECORD(
                    "google-ai-plan/gemini-4-neon", False, "transient 503", now=10_000.0
                )
            with open(ledger_file, encoding="utf-8") as fh:
                updated = json.load(fh)["google-ai-plan/gemini-4-neon"]
            self.assertEqual(updated["failures"], 1)
            self.assertEqual(updated["backoff"], 60)
            self.assertEqual(updated["cooldown_until"], 10_060.0)


class PackageVersionAndParityTest(unittest.TestCase):
    def test_package_version_info_supports_all_pacman_variants_and_cli_fallback(self):
        import subprocess

        # 1. Official Arch/CachyOS `opencode` package + `checkupdates`
        def run_arch_official(cmd, **kw):
            if cmd == ["pacman", "-Q", "opencode"]:
                return subprocess.CompletedProcess(cmd, 0, "opencode 2.6.6-1\n", "")
            if cmd == ["checkupdates"]:
                return subprocess.CompletedProcess(cmd, 0, "linux 6.14.1-1 -> 6.14.2-1\nopencode 2.6.6-1 -> 2.6.7-1\n", "")
            return subprocess.CompletedProcess(cmd, 1, "", "")

        with patch.object(oclib.shutil, "which", side_effect=lambda b: f"/usr/bin/{b}" if b in ("pacman", "checkupdates") else None), \
                patch.object(oclib.subprocess, "run", side_effect=run_arch_official):
            info = oclib.package_version_info()
        self.assertEqual(info, {
            "installed": "2.6.6-1",
            "available": "2.6.7-1",
            "behind": True,
            "method": "pacman",
            "package": "opencode",
        })

        # 2. AUR `opencode-bin` package + `paru` fallback when `opencode` is absent
        def run_aur_bin(cmd, **kw):
            if cmd == ["pacman", "-Q", "opencode"]:
                return subprocess.CompletedProcess(cmd, 1, "", "error: package 'opencode' was not found\n")
            if cmd == ["pacman", "-Q", "opencode-bin"]:
                return subprocess.CompletedProcess(cmd, 0, "opencode-bin 2.6.5-1\n", "")
            if cmd == ["paru", "-Qu", "opencode-bin"]:
                return subprocess.CompletedProcess(cmd, 0, "opencode-bin 2.6.5-1 -> 2.6.7-1\n", "")
            return subprocess.CompletedProcess(cmd, 1, "", "")

        with patch.object(oclib.shutil, "which", side_effect=lambda b: f"/usr/bin/{b}" if b in ("pacman", "paru") else None), \
                patch.object(oclib.subprocess, "run", side_effect=run_aur_bin):
            info_bin = oclib.package_version_info()
        self.assertEqual(info_bin["package"], "opencode-bin")
        self.assertEqual(info_bin["installed"], "2.6.5-1")
        self.assertEqual(info_bin["available"], "2.6.7-1")
        self.assertTrue(info_bin["behind"])

        # 3. Non-pacman distro (Ubuntu/Fedora/Windows/npm) falls back to `opencode --version` (`method: "cli"`)
        def run_cli_only(cmd, **kw):
            if "--version" in cmd:
                return subprocess.CompletedProcess(cmd, 0, "opencode v2.6.7\n", "")
            return subprocess.CompletedProcess(cmd, 1, "", "")

        with patch.object(oclib.shutil, "which", side_effect=lambda b: "/usr/local/bin/opencode" if b == "opencode" else None), \
                patch.object(oclib.subprocess, "run", side_effect=run_cli_only):
            info_cli = oclib.package_version_info()
        self.assertEqual(info_cli, {
            "installed": "2.6.7",
            "available": None,
            "behind": False,
            "method": "cli",
            "package": None,
        })

    def test_python_js_free_paid_wildcard_and_env_secret_parity(self):
        policy = {
            "version": 1,
            "routingProfile": "subscription-saver",
            "providers": ["opencode", "nvidia", "explabs"],
            "localModels": [],
            "nonFreeModels": [],
            "paidModels": [],
            "paidActions": [],
            "excludedModels": list(oclib.DEFAULT_EXCLUDED_MODELS) + ["openai/excluded-paid"],
        }
        # Direct free tiers enabled in zenith-config.example.json are free & allowed in Python too
        for m in ("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "explabs/gpt-6-luna", "opencode/big-pickle"):
            self.assertTrue(oclib.is_free(m, policy), m)
            self.assertTrue(oclib.route_allowed(m, "fallback", policy), m)
            self.assertTrue(oclib.route_allowed(m, "background", policy), m)
        # Retired 404 & dead ddgw/* models are blocked even with wildcard entries
        for retired in (
            "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
            "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
            "ddgw/gpt-4o-mini",
            "omniroute/ddgw/claude-3-haiku",
        ):
            self.assertFalse(oclib.is_free(retired, policy), retired)
            self.assertFalse(oclib.is_paid_model(retired, policy=policy, cfg={}), retired)
            self.assertFalse(oclib.route_allowed(retired, "fallback", policy), retired)
        self.assertFalse(oclib.is_paid_model("openai/excluded-paid", policy=policy, cfg={}))

        # env_secret reads free-models.env, strips comments/quotes, ignores placeholders, and normalizes /v1
        with tempfile.TemporaryDirectory() as tmp:
            env_path = os.path.join(tmp, "free-models.env")
            with open(env_path, "w", encoding="utf-8") as fh:
                fh.write(
                    "export OMNIROUTE_API_KEY='sk-real-local-key'\n"
                    "NVIDIA_API_KEY=nvapi-your-placeholder\n"
                    "OMNIROUTE_URL=http://127.0.0.1:29999 # custom port\n"
                )
            with patch.dict(os.environ, {"OMNIROUTE_API_KEY": "", "NVIDIA_API_KEY": "", "OMNIROUTE_URL": ""}, clear=False):
                self.assertEqual(oclib.env_secret("OMNIROUTE_API_KEY", config_dir=tmp), "sk-real-local-key")
                self.assertEqual(oclib.env_secret("NVIDIA_API_KEY", config_dir=tmp), "")
                self.assertEqual(oclib.omniroute_v1_url(config_dir=tmp), "http://127.0.0.1:29999/v1")


if __name__ == "__main__":
    unittest.main(verbosity=1)
