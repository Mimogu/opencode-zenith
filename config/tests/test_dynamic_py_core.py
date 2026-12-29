"""Regression tests for dynamic Python core fixes:
- opencode_free_capped reading state/subscription.json + sync_agents + dynamic ladder_head
- normalized fetch_model_meta / enrich_model_meta vision & context enrichment
- fast cached package_version_info
- sentinel skipping subscription-capped free probes & Windows notify guard
- oc-status & model_lab filtering retired/blocked models + preserving enriched metadata
- zenith_race & zenith_swarm using oclib.OPENCODE_CMD & dynamic health/cap-aware ladder selection
"""

from __future__ import annotations

import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

CFG_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = CFG_DIR / "scripts"
for p in (str(CFG_DIR), str(SCRIPTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import model_lab
import oclib
import sentinel
import subscription
import zenith_race
import zenith_swarm


def _load_oc_status():
    spec = importlib.util.spec_from_file_location("oc_status_dyn_test", str(CFG_DIR / "oc-status.py"))
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class OpencodeFreeCappedAndSyncTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="dyn-py-cap-")
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        (self.root / "state").mkdir()
        (self.root / "agents").mkdir()

        self._saved = {
            k: getattr(oclib, k)
            for k in (
                "CONFIG_DIR",
                "STATE_DIR",
                "AGENTS_DIR",
                "LADDERS_PATH",
                "CONFIG_PATH",
                "LEDGER_PATH",
                "OPENCODE_LOG",
            )
        }
        self.addCleanup(lambda: [setattr(oclib, k, v) for k, v in self._saved.items()])
        oclib.CONFIG_DIR = str(self.root)
        oclib.STATE_DIR = str(self.root / "state")
        oclib.AGENTS_DIR = str(self.root / "agents")
        oclib.LADDERS_PATH = str(self.root / "ladders.json")
        oclib.CONFIG_PATH = str(self.root / "opencode.json")
        oclib.LEDGER_PATH = str(self.root / ".cooldown_state.json")
        oclib.OPENCODE_LOG = str(self.root / "missing-opencode.log")

        policy = {
            "version": 1,
            "routingProfile": "balanced",
            "providers": ["opencode", "omniroute", "nvidia", "explabs"],
            "localModels": ["omniroute/omni-review"],
            "nonFreeModels": [],
            "paidModels": [],
            "paidActions": [],
            "excludedModels": list(oclib.DEFAULT_EXCLUDED_MODELS),
            "weakModels": [],
        }
        (self.root / "zenith-config.json").write_text(json.dumps(policy), encoding="utf-8")

    def test_subscription_json_go_models_marks_opencode_free_capped(self):
        now = 1_798_367_000.0
        sub = {
            "checked": int(now * 1000),
            "models": ["opencode-go/kimi-k3.1-pro", "opencode-go/deepseek-v4-pro"],
            "meters": [{"name": "rolling", "percent": 10, "resetsAt": int((now + 3600) * 1000), "limited": False}],
        }
        (self.root / "state" / "subscription.json").write_text(json.dumps(sub), encoding="utf-8")
        self.assertTrue(oclib.subscription_free_capped(now=now))
        self.assertTrue(oclib.opencode_free_capped(now=now, ledger={}))

        # Explicit cap flags work even without models/meters
        (self.root / "state" / "subscription.json").write_text(
            json.dumps({"goActive": True}),
            encoding="utf-8",
        )
        self.assertTrue(oclib.opencode_free_capped(now=now, ledger={}))

        # Non-Go workspace snapshot with empty models/meters is NOT capped
        (self.root / "state" / "subscription.json").write_text(
            json.dumps({"checked": int(now * 1000), "models": [], "meters": []}),
            encoding="utf-8",
        )
        self.assertFalse(oclib.subscription_free_capped(now=now))
        self.assertFalse(oclib.opencode_free_capped(now=now, ledger={}))

        # Stale (>24h) Go snapshot without explicit cap flag does not trigger
        (self.root / "state" / "subscription.json").write_text(
            json.dumps({"checked": int((now - 90_000) * 1000), "models": ["opencode-go/glm-5.4"], "meters": []}),
            encoding="utf-8",
        )
        self.assertFalse(oclib.subscription_free_capped(now=now))

    def test_sync_agents_skips_dead_opencode_free_when_go_active(self):
        now = time.time()
        (self.root / "state" / "subscription.json").write_text(
            json.dumps({"checked": int(now * 1000), "models": ["opencode-go/glm-5.4"], "meters": []}),
            encoding="utf-8",
        )
        (self.root / "opencode.json").write_text(
            json.dumps({"model": "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"}),
            encoding="utf-8",
        )
        ladders = {
            "schema_version": 2,
            "categories": {
                "build": ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
                "plan": ["opencode/hy4-flash-free", "explabs/gpt-6-luna"],
                "explore": ["opencode/hy4-flash-free", "explabs/deepseek-v4.1-flash"],
                "review": [
                    "opencode/hy4-flash-free",
                    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                    "omniroute/omni-review",
                ],
                "quick": ["opencode/mimo-v2.6-flash-free", "explabs/deepseek-v4.1-flash"],
            },
        }
        (self.root / "ladders.json").write_text(json.dumps(ladders), encoding="utf-8")
        review_agent = self.root / "agents" / "code-reviewer.md"
        review_agent.write_text("---\nname: code-reviewer\nmodel: opencode/hy4-flash-free\n---\nbody\n", encoding="utf-8")

        changed = oclib.sync_agents(ladders)
        self.assertEqual(changed, 1)
        updated = review_agent.read_text(encoding="utf-8")
        self.assertIn("model: omniroute/omni-review", updated)
        self.assertNotIn("opencode/hy4-flash-free", updated)

    def test_ladder_head_is_dynamic_and_avoids_capped_or_cooling_models(self):
        now = time.time()
        (self.root / "state" / "subscription.json").write_text(
            json.dumps({"checked": int(now * 1000), "models": ["opencode-go/glm-5.4"], "meters": []}),
            encoding="utf-8",
        )
        ladders = {
            "schema_version": 2,
            "categories": {
                "build": [
                    "opencode/muse-ember-1.1-free",
                    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                    "explabs/gpt-6-luna",
                ],
                "plan": ["explabs/gpt-6-luna"],
                "explore": ["explabs/deepseek-v4.1-flash"],
                "review": ["omniroute/omni-review"],
                "quick": ["explabs/deepseek-v4.1-flash"],
            },
        }
        (self.root / "ladders.json").write_text(json.dumps(ladders), encoding="utf-8")
        (self.root / ".cooldown_state.json").write_text(
            json.dumps({"nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": {"cooldown_until": now + 600}}),
            encoding="utf-8",
        )

        # Skips capped opencode/*-free AND cooling nvidia model -> lands on healthy explabs/gpt-6-luna
        self.assertEqual(oclib.ladder_head("build"), "explabs/gpt-6-luna")

        # Unknown category falls back dynamically to healthy non-capped ladder/config model (not hardcoded deepseek-free)
        head_unknown = oclib.ladder_head("nonexistent")
        self.assertEqual(head_unknown, "explabs/gpt-6-luna")
        self.assertNotEqual(head_unknown, "opencode/deepseek-v4.1-flash-free")


class ModelMetaEnrichmentTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="dyn-py-meta-")
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        (self.root / "state").mkdir()

        self._saved = {
            k: getattr(oclib, k)
            for k in ("CONFIG_DIR", "STATE_DIR", "LADDERS_PATH", "CONFIG_PATH", "LEDGER_PATH")
        }
        self.addCleanup(lambda: [setattr(oclib, k, v) for k, v in self._saved.items()])
        oclib.CONFIG_DIR = str(self.root)
        oclib.STATE_DIR = str(self.root / "state")
        oclib.LADDERS_PATH = str(self.root / "ladders.json")
        oclib.CONFIG_PATH = str(self.root / "opencode.json")
        oclib.LEDGER_PATH = str(self.root / ".cooldown_state.json")

        cfg = {
            "providers": {
                "omniroute": {
                    "models": {
                        "gemini/gemini-3-flash-preview": {
                            "limit": {"context": 1048576, "output": 65536},
                        },
                        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": {
                            "limit": {"context": 1048576, "output": 32768},
                        },
                        "openrouter/nvidia/nemotron-3.5-lightning:free": {
                            "limit": {"context": 1000000, "output": 32768},
                        },
                        "antigravity/claude-sonnet-4-6": {
                            "limit": {"context": 200000, "output": 64000},
                        },
                    }
                },
                "nvidia": {
                    "models": {
                        "nvidia/nemotron-3.5-super-vl-120b-a12b": {
                            "limit": {"context": 1048576, "output": 32768},
                        },
                        "nvidia/nemotron-3.5-lightning-30b-a3b": {
                            "limit": {"context": 1048576, "output": 32768},
                        },
                    }
                },
                "explabs": {
                    "models": {
                        "gpt-6-luna": {
                            "limit": {"context": 922000, "output": 128000},
                        },
                    }
                },
            }
        }
        (self.root / "opencode.json").write_text(json.dumps(cfg), encoding="utf-8")
        vision_state = {
            "models": {
                "antigravity/claude-sonnet-4-6": {
                    "kind": "vision",
                    "runs": [{"score": 1.0, "latency": 3.0, "at": 1794949813}],
                },
                "agy/gemini-pro-agent": {
                    "kind": "vision",
                    "runs": [{"score": 0.0, "latency": 0.02, "at": 1793781425}],
                },
            }
        }
        (self.root / "state" / "vision-models.json").write_text(json.dumps(vision_state), encoding="utf-8")

    def test_fetch_model_meta_enriches_aliases_and_fixes_super_vl_and_lightning(self):
        payload = {
            "google": {
                "models": {
                    "gemini-3-flash-preview": {
                        "limit": {"context": 1048576, "output": 65536},
                        "cost": {"input": 0.1, "output": 0.4},
                        "reasoning": True,
                        "tool_call": True,
                        "attachment": True,
                    }
                }
            },
            "openai": {
                "models": {
                    "gpt-6-luna": {
                        "limit": {"context": 922000, "output": 128000},
                        "cost": {"input": 1.0, "output": 2.0},
                        "reasoning": True,
                        "tool_call": True,
                        "modalities": {"input": ["text", "image"]},
                    }
                }
            },
            "opencode": {
                "models": {
                    "nemotron-3.5-super-vl-free": {
                        "limit": {"context": 1048576, "output": 32768},
                        "cost": {"input": 0, "output": 0},
                        "reasoning": True,
                        "tool_call": True,
                        "attachment": False,  # buggy upstream metadata
                    },
                    "nemotron-3.5-lightning-free": {
                        "limit": {"context": 1048576, "output": 32768},  # buggy 1M upstream
                        "cost": {"input": 0, "output": 0},
                        "reasoning": True,
                        "tool_call": True,
                        "attachment": False,
                    },
                }
            },
        }

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self):
                return json.dumps(payload).encode("utf-8")

        with patch("urllib.request.urlopen", return_value=FakeResponse()):
            meta = oclib.fetch_model_meta()

        # Bug fix 1: super-vl MUST have attachment=True across opencode, nvidia, omniroute
        self.assertTrue(meta["opencode/nemotron-3.5-super-vl-free"]["attachment"])
        self.assertTrue(meta["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]["attachment"])
        self.assertTrue(meta["omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]["attachment"])
        self.assertEqual(meta["omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]["context"], 1048576)

        # Bug fix 2: nemotron-3.5-lightning MUST have context=262144 (NOT 1M) and attachment=False
        self.assertEqual(meta["opencode/nemotron-3.5-lightning-free"]["context"], 262144)
        self.assertEqual(meta["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"]["context"], 262144)
        self.assertEqual(meta["omniroute/openrouter/nvidia/nemotron-3.5-lightning:free"]["context"], 262144)
        self.assertFalse(meta["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"]["attachment"])

        # Cross-provider normalized inheritance: omniroute/gemini & explabs/gpt-6-luna & vision-models.json
        self.assertTrue(meta["omniroute/gemini/gemini-3-flash-preview"]["attachment"])
        self.assertEqual(meta["omniroute/gemini/gemini-3-flash-preview"]["context"], 1048576)
        self.assertTrue(meta["explabs/gpt-6-luna"]["attachment"])
        self.assertEqual(meta["explabs/gpt-6-luna"]["context"], 922000)
        self.assertTrue(meta["omniroute/antigravity/claude-sonnet-4-6"]["attachment"])

    def test_fetch_model_meta_offline_still_enriches_local_sources(self):
        with patch("urllib.request.urlopen", side_effect=OSError("offline")), \
                patch.object(oclib.subprocess, "run", side_effect=OSError("no curl")):
            meta = oclib.fetch_model_meta()

        self.assertTrue(meta["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]["attachment"])
        self.assertEqual(meta["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"]["context"], 262144)
        self.assertEqual(meta["omniroute/openrouter/nvidia/nemotron-3.5-lightning:free"]["context"], 262144)
        self.assertTrue(meta["omniroute/antigravity/claude-sonnet-4-6"]["attachment"])

    def test_apply_ladders_preserves_enriched_meta_and_filters_retired_scores(self):
        policy = {
            "version": 1,
            "routingProfile": "subscription-saver",
            "providers": ["opencode", "nvidia", "omniroute", "explabs"],
            "localModels": [],
            "nonFreeModels": [],
            "paidModels": [],
            "paidActions": [],
            "excludedModels": list(oclib.DEFAULT_EXCLUDED_MODELS),
            "weakModels": [],
        }
        (self.root / "zenith-config.json").write_text(json.dumps(policy), encoding="utf-8")
        seed = {
            "schema_version": 2,
            "categories": {
                cat: [
                    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                    "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
                    "omniroute/gemini/gemini-3-flash-preview",
                ]
                for cat in oclib.CATEGORIES
            },
            "scores": {},
            "meta": {},
        }
        (self.root / "ladders.json").write_text(json.dumps(seed), encoding="utf-8")
        scores = {
            "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": {c: 88.0 for c in oclib.CATEGORIES},
            "nvidia/nvidia/nemotron-3-ultra-550b-a55b": {c: 99.0 for c in oclib.CATEGORIES},
        }
        offered = [
            "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
            "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
            "omniroute/gemini/gemini-3-flash-preview",
        ]
        with patch.object(oclib, "list_models", return_value=offered):
            out = model_lab.apply_ladders(scores, {}, set(offered), set(offered), meta={}, steps={})

        self.assertNotIn("nvidia/nvidia/nemotron-3-ultra-550b-a55b", out["scores"])
        self.assertTrue(out["meta"]["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]["attachment"])
        self.assertEqual(out["meta"]["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"]["context"], 262144)
        self.assertIn("omniroute/gemini/gemini-3-flash-preview", out["meta"])


class PackageVersionCacheTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="dyn-py-pkg-")
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        (self.root / "state").mkdir()
        self._saved = (oclib.CONFIG_DIR, oclib.STATE_DIR)
        self.addCleanup(lambda: (setattr(oclib, "CONFIG_DIR", self._saved[0]), setattr(oclib, "STATE_DIR", self._saved[1])))
        oclib.CONFIG_DIR = str(self.root)
        oclib.STATE_DIR = str(self.root / "state")

    def test_package_version_info_caches_for_ttl_and_skips_when_check_updates_false(self):
        calls: list[list[str]] = []

        def fake_run(cmd, **kw):
            calls.append(list(cmd))
            if cmd == ["pacman", "-Q", "opencode"]:
                return subprocess.CompletedProcess(cmd, 0, "opencode 2.6.6-1\n", "")
            if cmd == ["checkupdates"]:
                return subprocess.CompletedProcess(cmd, 0, "opencode 2.6.6-1 -> 2.6.8-1\n", "")
            return subprocess.CompletedProcess(cmd, 1, "", "")

        with patch.object(oclib.shutil, "which", side_effect=lambda b: f"/usr/bin/{b}" if b in ("pacman", "checkupdates") else None), \
                patch.object(oclib.subprocess, "run", side_effect=fake_run):
            # Cold cache with check_updates=False: skips slow checkupdates completely!
            fast = oclib.package_version_info(check_updates=False)
            self.assertEqual(fast["installed"], "2.6.6-1")
            self.assertFalse(fast["behind"])
            self.assertEqual([c for c in calls if c == ["checkupdates"]], [])

            # First check_updates=True populates state/pkg-version-cache.json
            first = oclib.package_version_info(check_updates=True)
            self.assertTrue(first["behind"])
            self.assertEqual(first["available"], "2.6.8-1")
            self.assertEqual(len([c for c in calls if c == ["checkupdates"]]), 1)
            self.assertTrue((self.root / "state" / "pkg-version-cache.json").is_file())

            # Second call within TTL hits cache -> 0 new checkupdates calls, even with check_updates=False
            second = oclib.package_version_info(check_updates=True)
            third = oclib.package_version_info(check_updates=False)
            self.assertEqual(second, first)
            self.assertEqual(third, first)
            self.assertEqual(len([c for c in calls if c == ["checkupdates"]]), 1)


class SentinelCappedFreeAndNotifyTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="dyn-py-sent-")
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        (self.root / "state").mkdir()
        self._saved = {
            k: getattr(oclib, k)
            for k in ("CONFIG_DIR", "STATE_DIR", "LADDERS_PATH", "CONFIG_PATH", "LEDGER_PATH", "OPENCODE_LOG")
        }
        self.addCleanup(lambda: [setattr(oclib, k, v) for k, v in self._saved.items()])
        oclib.CONFIG_DIR = str(self.root)
        oclib.STATE_DIR = str(self.root / "state")
        oclib.LADDERS_PATH = str(self.root / "ladders.json")
        oclib.CONFIG_PATH = str(self.root / "opencode.json")
        oclib.LEDGER_PATH = str(self.root / ".cooldown_state.json")
        oclib.OPENCODE_LOG = str(self.root / "missing.log")

    def test_sentinel_skips_probing_opencode_free_when_subscription_capped(self):
        now = 1_798_367_000.0
        (self.root / "state" / "subscription.json").write_text(
            json.dumps({
                "checked": int(now * 1000),
                "models": ["opencode-go/kimi-k3.1-pro"],
                "meters": [{"name": "weekly", "percent": 100, "resetsAt": int((now + 3600) * 1000), "limited": True}],
            }),
            encoding="utf-8",
        )
        policy = {
            "version": 1,
            "routingProfile": "balanced",
            "providers": ["opencode", "omniroute", "nvidia"],
            "localModels": ["omniroute/omni-code"],
            "nonFreeModels": [],
            "paidModels": [],
            "paidActions": [],
            "excludedModels": [],
            "weakModels": [],
        }
        ladders = {
            "categories": {
                cat: ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]
                for cat in oclib.CATEGORIES
            }
        }
        (self.root / "zenith-config.json").write_text(json.dumps(policy), encoding="utf-8")
        (self.root / "ladders.json").write_text(json.dumps(ladders), encoding="utf-8")
        (self.root / "opencode.json").write_text(json.dumps({"model": "opencode/muse-ember-1.1-free"}), encoding="utf-8")

        probed: list[str] = []
        st = sentinel.State()
        with patch.object(sentinel, "probe", side_effect=lambda m: (probed.append(m), "capped")[1]), \
                patch.object(oclib, "sync_agents", return_value=0), \
                patch.object(oclib, "sync_config_models", return_value=None), \
                patch.object(oclib, "step_latency", return_value={}), \
                patch.object(oclib, "baseline_step_latency", return_value={}), \
                patch.object(oclib, "log"):
            eff = sentinel.tick(st, now=now)
            # Even after PROBE_INTERVAL passes, still 0 probes on subscription-capped free models
            eff2 = sentinel.tick(st, now=now + sentinel.PROBE_INTERVAL + 10)

        self.assertTrue(st.capped)
        self.assertEqual(probed, [])
        for cat in oclib.CATEGORIES:
            self.assertEqual(eff[cat], "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b")
            self.assertEqual(eff2[cat], "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b")

        # Direct probe() also short-circuits to "capped" without spawning run_model
        with patch.object(oclib.time, "time", return_value=now), \
                patch.object(oclib, "run_model", side_effect=AssertionError("must not invoke run_model")):
            self.assertEqual(sentinel.probe("opencode/muse-ember-1.1-free"), "capped")

    def test_notify_guarded_on_windows(self):
        with patch.object(sentinel.sys, "platform", "win32"), \
                patch.object(sentinel.subprocess, "run", side_effect=AssertionError("must not call notify-send on win32")):
            sentinel.notify("title", "body")
        with patch.object(model_lab.sys, "platform", "win32"), \
                patch.object(model_lab.subprocess, "run", side_effect=AssertionError("must not call notify-send on win32")):
            model_lab.notify("title", "body")


class OcStatusFilteringTest(unittest.TestCase):
    def test_oc_status_filters_retired_and_blocked_models_and_skips_slow_update_check(self):
        oc_status = _load_oc_status()
        with tempfile.TemporaryDirectory(prefix="dyn-py-status-") as tmp:
            root = Path(tmp)
            (root / "state").mkdir()
            sub_state = str(root / "state" / "subscription.json")
            oclib.atomic_write_json(sub_state, {"checked": 100, "models": [], "meters": []})
            lab_res = str(root / "state" / "lab_results.json")
            oclib.atomic_write_json(
                lab_res,
                {
                    "ts": "2026-12-27T04:00:00",
                    "spent": 12,
                    "quota_hit": False,
                    "scores": {
                        "nvidia/nvidia/nemotron-3-ultra-550b-a55b": {"build": 99.0},
                        "omniroute/ddgw/gpt-4o": {"build": 95.0},
                        "omniroute/auto/best-reasoning": {"build": 92.0},
                        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": {"build": 85.0},
                    },
                },
            )
            policy = {
                "version": 1,
                "routingProfile": "balanced",
                "providers": ["nvidia", "omniroute"],
                "localModels": [],
                "nonFreeModels": [],
                "paidModels": [],
                "paidActions": [],
                "excludedModels": list(oclib.DEFAULT_EXCLUDED_MODELS),
                "weakModels": ["omniroute/auto/best-reasoning"],
            }
            pkg_calls: list[dict] = []

            def fake_pkg(**kwargs):
                pkg_calls.append(kwargs)
                return {"installed": "2.6.7", "available": None, "behind": False, "method": "pacman", "package": "opencode"}

            buf = io.StringIO()
            with patch.object(oclib, "LAB_RESULTS", lab_res), \
                    patch.object(oclib, "routing_policy", return_value=policy), \
                    patch.object(oclib, "package_version_info", side_effect=fake_pkg), \
                    patch.object(subscription, "STATE", sub_state), \
                    patch.object(oc_status, "sh", return_value=""), \
                    patch.object(oc_status, "memory_status", return_value=None), \
                    patch("urllib.request.urlopen", side_effect=OSError("offline")), \
                    patch("sys.stdout", buf):
                rc = oc_status.main()

            out = buf.getvalue()
            self.assertEqual(rc, 0)
            self.assertEqual(pkg_calls, [{"check_updates": False}])
            self.assertIn("models=1", out)
            self.assertIn("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", out)
            self.assertNotIn("nemotron-3-ultra-550b-a55b", out)
            self.assertNotIn("ddgw/gpt-4o", out)
            self.assertNotIn("auto/best-reasoning", out)


class ZenithRaceAndSwarmDynamicModelsTest(unittest.TestCase):
    def test_scripts_reuse_oclib_opencode_cmd(self):
        with patch.object(oclib, "OPENCODE_CMD", ["/custom/opencode-bin"]), \
                patch.dict(os.environ, {}, clear=False):
            env_without_cfg = {
                k: v for k, v in os.environ.items()
                if k not in ("OPENCODE_CONFIG_DIR", "OPENCODE_CFG_DIR")
            }
            with patch.dict(os.environ, env_without_cfg, clear=True):
                self.assertEqual(zenith_race._resolve_opencode_cmd(), ["/custom/opencode-bin"])
                self.assertEqual(zenith_swarm._resolve_opencode_cmd(), ["/custom/opencode-bin"])

    def test_race_and_swarm_skip_capped_free_and_cooling_models(self):
        now = time.time()
        with tempfile.TemporaryDirectory(prefix="dyn-py-scripts-") as tmp:
            cfg = Path(tmp)
            (cfg / "state").mkdir()
            (cfg / "zenith-config.json").write_text(
                json.dumps({
                    "version": 1,
                    "routingProfile": "free-only",
                    "providers": ["opencode", "nvidia", "omniroute", "explabs"],
                    "localModels": [],
                    "nonFreeModels": [],
                    "paidModels": [],
                    "paidActions": [],
                    "excludedModels": list(oclib.DEFAULT_EXCLUDED_MODELS),
                    "weakModels": [],
                }),
                encoding="utf-8",
            )
            (cfg / "ladders.json").write_text(
                json.dumps({
                    "schema_version": 2,
                    "categories": {
                        "build": [
                            "opencode/muse-ember-1.1-free",
                            "opencode/deepseek-v4.1-flash-free",
                            "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                            "omniroute/gemini/gemini-3-flash-preview",
                            "explabs/gpt-6-luna",
                            "explabs/deepseek-v4.1-flash",
                        ],
                        "review": [
                            "opencode/flint-v1.1-free",
                            "omniroute/omni-review",
                            "explabs/deepseek-v4.1-flash",
                        ],
                    },
                }),
                encoding="utf-8",
            )
            # Mark Go active in state/subscription.json -> opencode/*-free is capped!
            (cfg / "state" / "subscription.json").write_text(
                json.dumps({"checked": int(now * 1000), "models": ["opencode-go/kimi-k3.1-pro"], "meters": []}),
                encoding="utf-8",
            )
            # Put nvidia model into active cooldown
            (cfg / ".cooldown_state.json").write_text(
                json.dumps({"nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": {"cooldown_until": now + 600}}),
                encoding="utf-8",
            )

            race_models, race_critic = zenith_race.resolve_default_models(config_dir=cfg, count=3)
            swarm_models, swarm_synth = zenith_swarm.resolve_default_models(config_dir=cfg, count=3)

            for label, selected, judge in (
                ("race", race_models, race_critic),
                ("swarm", swarm_models, swarm_synth),
            ):
                with self.subTest(tool=label):
                    self.assertEqual(len(selected), 3)
                    self.assertNotIn("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", selected)
                    self.assertTrue(
                        all(not m.startswith("opencode/") for m in [*selected, judge]),
                        f"{label} selected capped opencode/*-free: {selected}, judge={judge}",
                    )
                    self.assertEqual(
                        selected,
                        [
                            "omniroute/gemini/gemini-3-flash-preview",
                            "explabs/gpt-6-luna",
                            "explabs/deepseek-v4.1-flash",
                        ],
                    )
                    self.assertEqual(judge, "omniroute/omni-review")

    def test_race_and_swarm_dynamic_fallback_from_oclib_load_ladders(self):
        fake_ladders = {
            "schema_version": 2,
            "categories": {
                "build": [
                    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                    "explabs/gpt-6-luna",
                    "omniroute/gemini/gemini-3-flash-preview",
                ],
                "review": ["omniroute/omni-review"],
            },
        }
        with tempfile.TemporaryDirectory(prefix="dyn-py-empty-") as tmp:
            cfg = Path(tmp)
            with patch.object(oclib, "load_ladders", return_value=fake_ladders):
                race_models, race_critic = zenith_race.resolve_default_models(config_dir=cfg, count=2)
                swarm_models, swarm_synth = zenith_swarm.resolve_default_models(config_dir=cfg, count=2)
            self.assertEqual(
                race_models,
                ["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "explabs/gpt-6-luna"],
            )
            self.assertEqual(race_critic, "omniroute/gemini/gemini-3-flash-preview")
            self.assertEqual(
                swarm_models,
                ["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "explabs/gpt-6-luna"],
            )
            self.assertEqual(swarm_synth, "omniroute/gemini/gemini-3-flash-preview")


if __name__ == "__main__":
    unittest.main(verbosity=2)
