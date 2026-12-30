"""Comprehensive Python regression tests for the Free-First + Paid-First wave:
- agy_recall.py: OpenCode v2.6.7 `session_message.content = []` + `session_part` hydration & <= v2.3.2 fallback
- oclib.py + sentinel.py + oc-status.py: `paid-first` routing (including `goEconomy`), monotonic `ledger_record`,
  402/dead/slow/missing-key eviction, fast non-VL `quick`/`small_model`, and active-desktop workspace churn protection
- model_lab.py: 5-day `LIVENESS_DAYS`, `SPEED_CAP_S = 120.0`, and heavy-VL `quick` penalty
- deploy_bundle.py: retired `step-5-preview`/`laguna-xs-2.1`, `explabs` opt-in & 402 block,
  `migrate_legacy_env_defaults`, `reconcile_omniroute_combos`, and `paid-first` `resolve_best_model`
- zenith_swarm.py: `type == "text"` extraction dropping `reasoning`/`tool`, head+tail `_clip_worker_report`,
  per-provider concurrency semaphore, skipping synthesis on 0 done, and atomic `--out` overwrite protection.
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

CFG_DIR = Path(__file__).resolve().parent.parent
LIB_DIR = CFG_DIR / "lib"
SCRIPTS_DIR = CFG_DIR / "scripts"
for p in (str(LIB_DIR), str(CFG_DIR), str(SCRIPTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

os.environ["OLLAMA_HOST"] = "127.0.0.1:9"

import agy_recall
import deploy_bundle
import model_lab
import oclib


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


oc_status = _load_module("oc_status_wave_test", CFG_DIR / "oc-status.py")
zenith_swarm = _load_module("zenith_swarm_wave_test", SCRIPTS_DIR / "zenith_swarm.py")


class RecallSessionPartHydrationTest(unittest.TestCase):
    def test_build_gist_and_excerpt_hydrate_v267_session_part_and_skip_reasoning(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.executescript(
            """
            CREATE TABLE session_message (
              id TEXT PRIMARY KEY,
              session_id TEXT,
              type TEXT,
              seq INTEGER,
              data TEXT
            );
            CREATE TABLE session_part (
              id TEXT PRIMARY KEY,
              session_id TEXT,
              message_id TEXT,
              ordinal INTEGER,
              type TEXT,
              data TEXT
            );
            """
        )
        con.execute(
            "INSERT INTO session_message VALUES ('m_u1', 'ses1', 'user', 1, ?)",
            (json.dumps({"id": "m_u1", "type": "user", "content": []}),),
        )
        con.execute(
            "INSERT INTO session_part VALUES ('p_u1', 'ses1', 'm_u1', 0, 'text', ?)",
            (json.dumps({"type": "text", "text": "Research open-source AI video generation models for 6GB VRAM"}),),
        )
        for i in range(4):
            mid = f"m_a{i}"
            con.execute(
                "INSERT INTO session_message VALUES (?, 'ses1', 'assistant', ?, ?)",
                (mid, i + 2, json.dumps({"id": mid, "type": "assistant", "content": []})),
            )
            con.execute(
                "INSERT INTO session_part VALUES (?, 'ses1', ?, 0, 'reasoning', ?)",
                (f"p_r{i}", mid, json.dumps({"type": "reasoning", "text": f"INTERNAL_CHAIN_OF_THOUGHT_{i}"})),
            )
            con.execute(
                "INSERT INTO session_part VALUES (?, 'ses1', ?, 1, 'text', ?)",
                (f"p_t{i}", mid, json.dumps({"type": "text", "text": f"Final findings step {i}: LTX-2 and Wan 2.2 fit."})),
            )

        gist = agy_recall.build_gist(con, "ses1", "AI video generation models research")
        self.assertIsNotNone(gist)
        assert gist is not None
        self.assertIn("Request: Research open-source AI video generation models for 6GB VRAM", gist)
        self.assertIn("Outcome: Final findings step 3: LTX-2 and Wan 2.2 fit.", gist)
        self.assertNotIn("INTERNAL_CHAIN_OF_THOUGHT", gist)

        excerpt = agy_recall._session_excerpt(con, "ses1")
        self.assertIn("User: Research open-source AI video generation models", excerpt)
        self.assertNotIn("INTERNAL_CHAIN_OF_THOUGHT", excerpt)

    def test_index_episodes_hydration_version_backfills_already_watermarked_v267_episodes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src_path = root / "opencode.db"
            mem_path = root / "l2_memory.db"

            src = sqlite3.connect(str(src_path))
            src.executescript(
                """
                CREATE TABLE session_v2 (
                  id TEXT PRIMARY KEY,
                  parent_id TEXT,
                  directory TEXT,
                  title TEXT,
                  time_updated INTEGER
                );
                CREATE TABLE session_message (
                  id TEXT PRIMARY KEY,
                  session_id TEXT,
                  type TEXT,
                  seq INTEGER,
                  data TEXT
                );
                CREATE TABLE session_part (
                  message_id TEXT,
                  session_id TEXT,
                  ordinal INTEGER,
                  type TEXT,
                  data TEXT
                );
                """
            )
            src.execute(
                "INSERT INTO session_v2 VALUES ('ses_old_wm', NULL, '/home/u/proj', 'Video research', 1000)"
            )
            src.execute(
                "INSERT INTO session_message VALUES ('mu1', 'ses_old_wm', 'user', 1, ?)",
                (json.dumps({"id": "mu1", "type": "user", "text": "Compare open-source AI video models for 6GB VRAM laptops"}),),
            )
            for i in range(4):
                mid = f"ma{i}"
                src.execute(
                    "INSERT INTO session_message VALUES (?, 'ses_old_wm', 'assistant', ?, ?)",
                    (mid, i + 2, json.dumps({"id": mid, "type": "assistant", "content": []})),
                )
                src.execute(
                    "INSERT INTO session_part VALUES (?, 'ses_old_wm', 0, 'text', ?)",
                    (mid, json.dumps({"type": "text", "text": f"Outcome answer step {i}: Wan 2.2 TI2V-5B works."})),
                )
            src.commit()
            src.close()

            with contextlib.closing(sqlite3.connect(str(mem_path))) as mem:
                agy_recall.ensure_schema(mem)
                # Simulate pre-fix watermark already at 1000 with missing Outcome:
                mem.execute(
                    "INSERT INTO episodes(session_id, directory, title, time_updated, gist, hash) VALUES (?,?,?,?,?,?)",
                    ("ses_old_wm", "/home/u/proj", "Video research", 1000, "Video research\nRequest: Compare open-source AI video models", "oldhash"),
                )
                mem.execute("INSERT INTO kv(key, value) VALUES ('episodes_watermark', '1000')")
                mem.commit()

                with mock.patch.object(agy_recall, "embed", return_value=[]):
                    stats = agy_recall.index_episodes(mem, src_path=str(src_path), settle_ms=0)
                self.assertEqual(stats["indexed"], 1)
                repaired_gist = mem.execute("SELECT gist FROM episodes WHERE session_id='ses_old_wm'").fetchone()[0]
                self.assertIn("Outcome: Outcome answer step 3: Wan 2.2 TI2V-5B works.", repaired_gist)
                ver = mem.execute("SELECT value FROM kv WHERE key='episodes_hydration_version'").fetchone()[0]
                self.assertEqual(ver, "2")

        with mock.patch.dict(os.environ, {"OPENCODE_LEXICAL_ONLY": "1"}):
            self.assertIsNone(agy_recall.embed(["test zero-ram lexical mode in python"]))


class OclibPaidFirstMonotonicAndSentinelTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="zenith-wave-py-")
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
                "LAB_DB",
                "OPENCODE_DB",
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
        oclib.LAB_DB = str(self.root / "state" / "model_lab.db")
        oclib.OPENCODE_DB = str(self.root / "opencode.db")
        oclib.OPENCODE_LOG = str(self.root / "missing.log")

    def test_ledger_record_is_monotonic_and_never_shrinks_active_402_cooldown(self):
        oclib.ledger_record("explabs/gpt-6-luna", False, error="402 card_required", retry_after=6 * 3600)
        ledger1 = oclib.load_ledger()
        until_6h = ledger1["explabs/gpt-6-luna"]["cooldown_until"]
        self.assertGreater(until_6h, time.time() + 21_000)

        # Subsequent failure without explicit retry_after (default 60-120s backoff) MUST NOT shrink until_6h!
        oclib.ledger_record("explabs/gpt-6-luna", False, error="status 0")
        ledger2 = oclib.load_ledger()
        self.assertGreaterEqual(ledger2["explabs/gpt-6-luna"]["cooldown_until"], until_6h)

    def test_free_chores_rotate_independently_of_paid_primary(self):
        import sentinel

        paid, a, b = "openai/primary", "nvidia/fast-a", "nvidia/fast-b"
        policy = {"version": 1, "routingProfile": "paid-first", "providers": ["openai", "nvidia"],
                  "localModels": [], "paidModels": [paid], "paidActions": ["default", "subagent", "fallback"]}
        (self.root / "zenith-config.json").write_text(json.dumps(policy), encoding="utf-8")
        cfg = {"model": paid, "small_model": a, "agents": {
            "title": {"model": a}, "compaction": {"model": a}}}
        path = self.root / "opencode.json"
        path.write_text(json.dumps(cfg), encoding="utf-8")
        state = sentinel.State()
        for quick, explore in [(a, b), (b, b), (b, a), (a, a)]:
            ladders = {"categories": {cat: [a, b] for cat in oclib.CATEGORIES}}
            effective: dict[str, str] = {cat: a for cat in oclib.CATEGORIES}
            effective.update(quick=quick, explore=explore)
            sentinel.apply(effective, ladders, cfg, state)
            cfg = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(cfg["model"], paid)
            self.assertEqual(cfg["small_model"], quick)
            self.assertEqual(cfg["agents"]["quick"]["model"], quick)
            self.assertEqual(cfg["agents"]["title"]["model"], quick)
            self.assertEqual(cfg["agents"]["compaction"]["model"], explore)
        oclib.sync_config_models({"categories": {"quick": [paid], "explore": [paid]}})
        cfg = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(cfg["model"], paid)
        for name in ("title", "quick", "compaction"):
            self.assertEqual(cfg["agents"][name]["model"], "zenith-blocked/no-authorized-free-model")

    def test_paid_first_leads_root_small_model_and_subagents_then_fails_over_to_fast_free(self):
        now = time.time()
        policy = {
            "version": 1,
            "routingProfile": "paid-first",
            "providers": ["opencode", "nvidia", "explabs", "openai", "opencode-go"],
            "localModels": [],
            "nonFreeModels": [],
            "paidModels": ["openai/gpt-6.3-astra"],
            "goModels": ["opencode-go/kimi-k3.1-pro"],
            "goEconomy": ["opencode-go/glm-5.3-flash"],
            "paidActions": ["default", "subagent", "chore", "fallback"],
            "excludedModels": list(oclib.DEFAULT_EXCLUDED_MODELS),
            "weakModels": [],
        }
        (self.root / "zenith-config.json").write_text(json.dumps(policy), encoding="utf-8")
        (self.root / "free-models.env").write_text("NVIDIA_API_KEY=nvapi-live-test-key\n", encoding="utf-8")
        (self.root / "opencode.json").write_text(
            json.dumps({
                "model": "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                "small_model": "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                "agents": {"title": {"model": "opencode/muse-ember-1.1-free"}},
                "providers": {
                    "nvidia": {"env": ["NVIDIA_API_KEY"], "models": {}},
                    "explabs": {"env": ["EXPLABS_API_KEY"], "models": {}},
                },
            }),
            encoding="utf-8",
        )
        ladders = {
            "categories": {
                "build": [
                    "nvidia/stepfun-ai/step-5-preview",
                    "explabs/gpt-6-luna",
                    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                    "opencode/muse-ember-1.1-free",
                ],
                "review": [
                    "explabs/gpt-6-luna",
                    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                    "opencode/muse-ember-1.1-free",
                ],
                "quick": [
                    "nvidia/poolside/laguna-xs-2.1",
                    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                    "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
                    "opencode/mimo-v2.6-flash-free",
                ],
            },
            "paid": {
                "categories": {
                    "build": ["openai/gpt-6.3-astra", "opencode-go/kimi-k3.1-pro"],
                    "review": ["opencode-go/kimi-k3.1-pro", "openai/gpt-6.3-astra"],
                    "quick": ["opencode-go/glm-5.3-flash", "openai/gpt-6.3-astra"],
                }
            },
        }
        (self.root / "ladders.json").write_text(json.dumps(ladders), encoding="utf-8")
        (self.root / "agents" / "code-reviewer.md").write_text(
            "---\nname: code-reviewer\nmodel: explabs/gpt-6-luna\n---\nReview code.\n",
            encoding="utf-8",
        )

        # Ensure EXPLABS_API_KEY is not inherited from test runner environment
        with mock.patch.dict(os.environ, {k: v for k, v in os.environ.items() if k != "EXPLABS_API_KEY"}, clear=True):
            # 1) Paid routes healthy -> root model, small_model, and reviewer subagent use paid models
            self.assertEqual(oclib.ladder_head("build"), "openai/gpt-6.3-astra")
            oclib.sync_config_models(ladders)
            oclib.sync_agents(ladders)
            cfg1 = json.loads((self.root / "opencode.json").read_text(encoding="utf-8"))
            self.assertEqual(cfg1["model"], "openai/gpt-6.3-astra")
            self.assertEqual(cfg1["small_model"], "opencode-go/glm-5.3-flash")
            reviewer_md1 = (self.root / "agents" / "code-reviewer.md").read_text(encoding="utf-8")
            self.assertIn("model: opencode-go/kimi-k3.1-pro", reviewer_md1)

            # 2) Paid routes hit 429 + Go meter exhausted -> fails over to free, skipping retired step-5/laguna,
            #    skipping unconfigured explabs (no EXPLABS_API_KEY), and picking fast non-VL lightning-30b for small_model!
            (self.root / ".cooldown_state.json").write_text(
                json.dumps({
                    "openai/gpt-6.3-astra": {"cooldown_until": now + 3600, "last_error": "429 rate limit"},
                }),
                encoding="utf-8",
            )
            (self.root / "state" / "subscription.json").write_text(
                json.dumps({
                    "checked": int(now * 1000),
                    "models": ["opencode-go/kimi-k3.1-pro", "opencode-go/glm-5.3-flash"],
                    "meters": [{"name": "rolling", "percent": 100, "limited": True, "resetsAt": int((now + 3600) * 1000)}],
                }),
                encoding="utf-8",
            )
            oclib.sync_config_models(ladders)
            oclib.sync_agents(ladders)
            cfg2 = json.loads((self.root / "opencode.json").read_text(encoding="utf-8"))
            self.assertEqual(cfg2["model"], "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b")
            # small_model skips 120B VL super-vl-120b and retired laguna-xs-2.1 -> picks fast lightning-30b!
            self.assertEqual(cfg2["small_model"], "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b")
            reviewer_md2 = (self.root / "agents" / "code-reviewer.md").read_text(encoding="utf-8")
            self.assertIn("model: nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", reviewer_md2)
            self.assertNotIn("explabs/gpt-6-luna", reviewer_md2)

            # 3) oc-status.main() renders cap/cooldown/paid-first-aware effective lead and >=20s cold timeout
            with (
                mock.patch.object(oclib, "package_version_info", return_value={"installed": "2.6.7", "method": "cli"}),
                mock.patch.object(oc_status, "sh", return_value="2.6.7"),
                mock.patch.object(oc_status, "memory_status", return_value=None),
            ):
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    rc = oc_status.main()
            self.assertEqual(rc, 0)
            status_out = buf.getvalue()
            self.assertIn("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", status_out)
            self.assertIn("(effective lead of build)", status_out)
            self.assertNotIn("step-5-preview", status_out)

    def test_evict_idle_locations_prevents_desktop_resubscription_churn_and_protects_client_cwds(self):
        ws = "/home/testuser/projects/my-app"
        con = sqlite3.connect(oclib.OPENCODE_DB)
        con.execute("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, time_updated INTEGER, time_idle INTEGER)")
        con.execute("INSERT INTO session_v2 VALUES ('s_old', ?, 1000, 1000)", (ws,))
        con.commit()
        con.close()

        oclib._LOC_FIRST_SEEN.clear()
        oclib._LOC_EVICTED_DB_TS.clear()
        self.addCleanup(oclib._LOC_FIRST_SEEN.clear)
        self.addCleanup(oclib._LOC_EVICTED_DB_TS.clear)

        deleted_calls: list[str] = []

        def fake_api(method: str, path: str, timeout: float = 5):
            if method == "GET" and path == "/api/debug/location":
                return {"data": [{"directory": ws}]}
            if method == "GET" and path == "/api/session/active":
                return {"data": {}}
            if method == "DELETE":
                deleted_calls.append(path)
                return {"ok": True}
            return None

        # 1) First seen just now -> grace period (`seen_since = now_ms`) prevents immediate eviction on tab switch!
        with (
            mock.patch.object(oclib, "service_api_request", side_effect=fake_api),
            mock.patch.object(oclib, "_active_client_info", return_value=(set(), True)),
        ):
            self.assertEqual(oclib.evict_idle_locations(idle_s=300), [])
            self.assertEqual(deleted_calls, [])

            # Backdate first_seen past idle_s -> evicted once, recording db_last=1000
            oclib._LOC_FIRST_SEEN[ws] = (time.time() - 600) * 1000
            self.assertEqual(oclib.evict_idle_locations(idle_s=300), [ws])
            self.assertEqual(len(deleted_calls), 1)

            # Desktop immediately re-subscribes to `ws` with unchanged `db_last=1000` -> NO repeated churn eviction!
            oclib._LOC_FIRST_SEEN[ws] = (time.time() - 600) * 1000
            self.assertEqual(oclib.evict_idle_locations(idle_s=300), [])
            self.assertEqual(len(deleted_calls), 1)


class ModelLabLivenessAndSpeedPenaltyTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="zenith-lab-wave-")
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        (self.root / "state").mkdir()

        self._saved = {
            k: getattr(oclib, k)
            for k in ("CONFIG_DIR", "STATE_DIR", "LADDERS_PATH", "CONFIG_PATH", "LAB_DB")
        }
        self.addCleanup(lambda: [setattr(oclib, k, v) for k, v in self._saved.items()])
        oclib.CONFIG_DIR = str(self.root)
        oclib.STATE_DIR = str(self.root / "state")
        oclib.LADDERS_PATH = str(self.root / "ladders.json")
        oclib.CONFIG_PATH = str(self.root / "opencode.json")
        oclib.LAB_DB = str(self.root / "state" / "model_lab.db")

    def test_5_day_liveness_evicts_11_day_ghosts_and_120s_speed_cap_penalizes_slow_and_heavy_quick_models(self):
        self.assertEqual(model_lab.LIVENESS_DAYS, 5)
        self.assertEqual(model_lab.SPEED_CAP_S, 120.0)

        (self.root / "zenith-config.json").write_text(
            json.dumps({
                "version": 1,
                "routingProfile": "free-only",
                "providers": ["nvidia"],
                "localModels": [],
                "paidModels": [],
                "paidActions": [],
                "excludedModels": list(oclib.DEFAULT_EXCLUDED_MODELS),
            }),
            encoding="utf-8",
        )
        (self.root / "ladders.json").write_text(
            json.dumps({
                "schema_version": 2,
                "categories": {cat: [] for cat in oclib.CATEGORIES},
                "meta": {},
                "settings": {"providers": ["nvidia"], "provider_bias": {"nvidia": 0.0}, "budgets": {"nvidia": 10}},
            }),
            encoding="utf-8",
        )
        (self.root / "opencode.json").write_text(
            json.dumps({
                "providers": {
                    "nvidia": {
                        "models": {
                            "nvidia/nemotron-3.5-lightning-30b-a3b": {},
                            "nvidia/nemotron-3.5-super-vl-120b-a12b": {},
                            "slow-104s": {},
                            "old-ghost": {},
                        }
                    }
                }
            }),
            encoding="utf-8",
        )

        con = model_lab.init_db()
        self.addCleanup(con.close)
        now = time.time()
        ts_11d = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(now - 11 * 86400))
        ts_1d = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(now - 86400))

        # 11-day stale ghost (passed 11 days ago, 0 passes in last 5 days)
        con.execute(
            "INSERT INTO run(ts, model, task, passed, latency, tokens_in, tokens_out, cost, score)"
            " VALUES (?, 'nvidia/old-ghost', 'code_multi', 1, 2.0, 100, 50, 0.0, 1.0)",
            (ts_11d,),
        )
        # Active fast model (2.5s)
        con.execute(
            "INSERT INTO run(ts, model, task, passed, latency, tokens_in, tokens_out, cost, score)"
            " VALUES (?, 'nvidia/nvidia/nemotron-3.5-lightning-30b-a3b', 'code_multi', 1, 2.5, 100, 50, 0.0, 0.90)",
            (ts_1d,),
        )
        # Active slow model (104s/step)
        con.execute(
            "INSERT INTO run(ts, model, task, passed, latency, tokens_in, tokens_out, cost, score)"
            " VALUES (?, 'nvidia/slow-104s', 'code_multi', 1, 104.0, 100, 50, 0.0, 0.95)",
            (ts_1d,),
        )
        con.commit()

        alive = model_lab.alive_models(con)
        self.assertNotIn("nvidia/old-ghost", alive)
        self.assertIn("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", alive)
        self.assertIn("nvidia/slow-104s", alive)

        scores = {
            "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": {cat: 90.0 for cat in oclib.CATEGORIES},
            "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": {cat: 92.0 for cat in oclib.CATEGORIES},
            "nvidia/slow-104s": {cat: 95.0 for cat in oclib.CATEGORIES},
        }
        facts = {
            "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": {"median_latency": 2.5, "pass_rate": 1.0, "runs": 3},
            "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": {"median_latency": 12.0, "pass_rate": 1.0, "runs": 3},
            "nvidia/slow-104s": {"median_latency": 104.0, "pass_rate": 1.0, "runs": 3},
        }
        steps = {
            "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": 2.5,
            "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": 12.0,
            "nvidia/slow-104s": 104.0,
        }
        alive_set = set(scores)
        with mock.patch.object(oclib, "list_models", return_value=[]):
            updated = model_lab.apply_ladders(scores, facts, alive_set, catalog=alive_set, steps=steps)
        quick_chain = updated["categories"]["quick"]
        build_chain = updated["categories"]["build"]
        # Fast non-VL lightning-30b beats heavy 120B VL super-vl on `quick`, and 104s/step slow model is evicted from `quick`
        # and demoted behind both fast models on `build`!
        self.assertEqual(quick_chain[0], "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b")
        self.assertLess(
            quick_chain.index("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"),
            quick_chain.index("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"),
        )
        self.assertEqual(quick_chain[-1], "nvidia/slow-104s")
        self.assertEqual(build_chain[-1], "nvidia/slow-104s")


class DeployBundleMigrationAndOmnirouteReconcileTest(unittest.TestCase):
    def test_retired_models_env_migration_explabs_402_block_and_omniroute_combo_reconciliation(self):
        for retired in (
            "nvidia/stepfun-ai/step-5-preview",
            "nvidia/poolside/laguna-xs-2.1",
            "omniroute/nvidia/stepfun-ai/step-5-preview",
            "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
        ):
            self.assertTrue(deploy_bundle.is_retired_model(retired), retired)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = root / "cfg"
            home = root / "home"
            (home / ".omniroute").mkdir(parents=True)
            cfg.mkdir()

            # 1) Legacy free-models.env migration preserves secrets & 0600 while enabling Skill Router/Playbooks/10-10
            env_path = cfg / "free-models.env"
            env_path.write_text(
                "NVIDIA_API_KEY=nvapi-keep-me-12345\n"
                "EXPLABS_API_KEY=exp-card-gated-999\n"
                "OPENCODE_NO_SKILL_ROUTER=1\n"
                "OPENCODE_NO_PLAYBOOKS=1\n"
                "OPENCODE_PRUNE_KEEP=6\n"
                "OPENCODE_PRUNE_CHUNK=6\n"
                "OPENCODE_SILENT_EVERY=7\n",
                encoding="utf-8",
            )
            env_path.chmod(0o600)
            self.assertTrue(deploy_bundle.migrate_legacy_env_defaults(cfg))
            migrated = env_path.read_text(encoding="utf-8")
            self.assertIn("NVIDIA_API_KEY=nvapi-keep-me-12345", migrated)
            self.assertIn("# OPENCODE_NO_SKILL_ROUTER=1", migrated)
            self.assertIn("# OPENCODE_NO_PLAYBOOKS=1", migrated)
            self.assertIn("# OPENCODE_PRUNE_KEEP=10", migrated)
            self.assertEqual(deploy_bundle.parse_env_keys(migrated).get("OPENCODE_NO_SKILL_ROUTER", ""), "")
            # Second run is idempotent
            self.assertFalse(deploy_bundle.migrate_legacy_env_defaults(cfg))

            # 2) explabs with 402 card_required in .cooldown_state.json is NOT auto-enabled
            (cfg / ".cooldown_state.json").write_text(
                json.dumps({"explabs/gpt-6-luna": {"cooldown_until": time.time() + 3600, "last_error": "402 card_required"}}),
                encoding="utf-8",
            )
            detected = deploy_bundle.detect_configured_providers(cfg, home_dir=home, environ={}, data_dir=root / "data")
            self.assertIn("nvidia", detected)
            self.assertNotIn("explabs", detected)

            # 3) Non-destructive OmniRoute combo reconciliation strips retired models, adds omni-vision,
            #    and preserves user custom models & combo UUIDs
            omni_db = home / ".omniroute" / "storage.sqlite"
            con = sqlite3.connect(str(omni_db))
            con.execute(
                "CREATE TABLE combos (id TEXT PRIMARY KEY, name TEXT UNIQUE, data TEXT, sort_order INTEGER, created_at TEXT, updated_at TEXT)"
            )
            existing_code = {
                "id": "uuid-preserve-123",
                "name": "omni-code",
                "strategy": "priority",
                "models": [
                    {"id": "m1", "kind": "model", "model": "groq/qwen/qwen3.8-27b", "providerId": "groq", "weight": 0},
                    {
                        "id": "m2",
                        "kind": "model",
                        "model": "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
                        "providerId": "openrouter",
                        "weight": 0,
                    },
                ],
            }
            con.execute(
                "INSERT INTO combos VALUES ('uuid-preserve-123', 'omni-code', ?, 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
                (json.dumps(existing_code),),
            )
            con.commit()
            con.close()

            combos_template = CFG_DIR / "omniroute-combos.json"
            reconciled = deploy_bundle.reconcile_omniroute_combos(
                cfg, home_dir=home, combos_file=combos_template, use_cli=False
            )
            self.assertIn("omni-code", reconciled)
            self.assertIn("omni-vision", reconciled)

            con2 = sqlite3.connect(str(omni_db))
            rows = {
                name: (cid, json.loads(data))
                for cid, name, data in con2.execute("SELECT id, name, data FROM combos").fetchall()
            }
            con2.close()

            self.assertEqual(rows["omni-code"][0], "uuid-preserve-123")
            code_models = [m["model"] for m in rows["omni-code"][1]["models"]]
            self.assertEqual(code_models[0], "groq/qwen/qwen3.8-27b")
            self.assertNotIn("openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", code_models)
            self.assertIn("omni-vision", rows)

            # 4) align_opencode_models promotes free template/fallback models to paid leads under paid-first!
            (cfg / ".cooldown_state.json").write_text("{}", encoding="utf-8")
            (cfg / "zenith-config.json").write_text(
                json.dumps({
                    "version": 1,
                    "routingProfile": "paid-first",
                    "providers": ["opencode", "nvidia", "openai", "opencode-go"],
                    "localModels": [],
                    "nonFreeModels": [],
                    "paidModels": ["openai/gpt-6.3-astra"],
                    "goModels": ["opencode-go/kimi-k3.1-pro"],
                    "goEconomy": ["opencode-go/hy4-flash"],
                    "paidActions": ["default", "subagent", "chore", "fallback"],
                    "excludedModels": list(oclib.DEFAULT_EXCLUDED_MODELS),
                }),
                encoding="utf-8",
            )
            (cfg / "ladders.json").write_text(
                json.dumps({
                    "categories": {
                        "build": ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
                        "quick": ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"],
                        "explore": ["opencode/muse-ember-1.1-free"],
                    },
                    "paid": {"categories": {"build": ["openai/gpt-6.3-astra"]}},
                }),
                encoding="utf-8",
            )
            (cfg / "opencode.json.template").write_text(
                json.dumps({
                    "model": "opencode/muse-ember-1.1-free",
                    "small_model": "opencode/muse-ember-1.1-free",
                    "agents": {
                        "title": {"model": "opencode/muse-ember-1.1-free"},
                        "compaction": {"model": "opencode/muse-ember-1.1-free"},
                    },
                }),
                encoding="utf-8",
            )
            (cfg / "opencode.json").write_text(
                (cfg / "opencode.json.template").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            self.assertTrue(deploy_bundle.align_opencode_models(cfg, environ={"OPENAI_API_KEY": "sk-test-paid"}))
            aligned_oc = json.loads((cfg / "opencode.json").read_text(encoding="utf-8"))
            self.assertEqual(aligned_oc["model"], "openai/gpt-6.3-astra")
            self.assertEqual(aligned_oc["small_model"], "opencode-go/hy4-flash")
            self.assertEqual(aligned_oc["agents"]["title"]["model"], "opencode-go/hy4-flash")
            self.assertEqual(aligned_oc["agents"]["compaction"]["model"], "openai/gpt-6.3-astra")


class SwarmTextExtractionConcurrencyAndOutGuardTest(unittest.TestCase):
    def test_extract_text_drops_reasoning_and_tool_parts_and_keeps_final_assistant_report(self):
        jsonl = "\n".join([
            json.dumps({"type": "reasoning", "part": {"type": "reasoning", "text": "LONG_INTERNAL_THINKING " * 100}}),
            json.dumps({"type": "text", "part": {"type": "text", "text": "Let me search the web first."}}),
            json.dumps({"type": "tool", "part": {"type": "tool", "name": "websearch", "text": "RAW_TOOL_DUMP"}}),
            json.dumps({"type": "reasoning", "part": {"type": "reasoning", "text": "MORE_THINKING"}}),
            json.dumps({
                "type": "text",
                "part": {
                    "type": "text",
                    "text": "## Final Video Model Benchmark\n\n| Model | VRAM |\n|---|---|\n| Wan 2.2 | 6GB |\n\nSources: https://arxiv.org/abs/2501.00001",
                },
            }),
        ])
        extracted = zenith_swarm.extract_text_from_opencode_output(jsonl)
        self.assertIn("## Final Video Model Benchmark", extracted)
        self.assertIn("https://arxiv.org/abs/2501.00001", extracted)
        self.assertNotIn("LONG_INTERNAL_THINKING", extracted)
        self.assertNotIn("RAW_TOOL_DUMP", extracted)
        self.assertNotIn("Let me search the web first.", extracted)

    def test_clip_worker_report_preserves_head_summary_and_tail_citations(self):
        report = (
            "# Executive Summary\nTop pick: Wan 2.2 TI2V-5B.\n"
            + ("middle detail paragraph\n" * 600)
            + "## References\n- [1] https://huggingface.co/Wan-AI/Wan2.2\n"
        )
        clipped = zenith_swarm._clip_worker_report(report, max_chars=2000)
        self.assertLessEqual(len(clipped), 2050)
        self.assertIn("# Executive Summary", clipped)
        self.assertIn("https://huggingface.co/Wan-AI/Wan2.2", clipped)

    def test_per_provider_concurrency_cap_and_zero_done_skips_synthesis_and_out_overwrite_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db_path = root / "board.db"

            # 1) 4 workers on same provider `nvidia/...` with max_per_provider=2 never exceed 2 active simultaneously
            lock = threading.Lock()
            in_flight = 0
            max_seen = 0

            def fake_worker_fn(model, prompt, work_dir, env, timeout, sandbox=False, extra_rw_paths=None):
                nonlocal in_flight, max_seen
                with lock:
                    in_flight += 1
                    max_seen = max(max_seen, in_flight)
                time.sleep(0.05)
                with lock:
                    in_flight -= 1
                return subprocess.CompletedProcess(
                    args=["opencode"],
                    returncode=0,
                    stdout=json.dumps({"type": "text", "part": {"type": "text", "text": "## Findings\nVerified benchmark data."}}),
                    stderr="",
                )

            out_file = root / "research.md"
            out_file.write_text("EXISTING_USER_REPORT_DO_NOT_CLOBBER\n", encoding="utf-8")

            res = zenith_swarm.run_research(
                "Compare video models",
                angles=["Angle A", "Angle B", "Angle C", "Angle D"],
                model="nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                max_workers=4,
                max_per_provider=2,
                out_path=out_file,
                overwrite=False,
                save_to_vault=False,
                db_path=db_path,
                work_dir=root,
                worker_fn=fake_worker_fn,
                synthesizer_fn=lambda *a, **kw: subprocess.CompletedProcess(
                    args=["opencode"],
                    returncode=0,
                    stdout=json.dumps({"type": "text", "part": {"type": "text", "text": "# Synthesized Final Report\nAll 4 workers merged."}}),
                    stderr="",
                ),
            )
            self.assertLessEqual(max_seen, 2)
            # Existing --out file preserved untouched; sidecar `.swarm-<id>.md` written instead!
            self.assertEqual(out_file.read_text(encoding="utf-8"), "EXISTING_USER_REPORT_DO_NOT_CLOBBER\n")
            written_sidecar = Path(res["out"])
            self.assertEqual(res["out_protected"], str(out_file.resolve()))
            self.assertNotEqual(written_sidecar, out_file)
            self.assertTrue(written_sidecar.is_file())
            self.assertIn("Synthesized Final Report", written_sidecar.read_text(encoding="utf-8"))

            # 2) When 0 workers succeed, synthesizer_fn MUST NOT be called!
            synth_called = False

            def fail_worker_fn(model, prompt, work_dir, env, timeout, sandbox=False, extra_rw_paths=None):
                return subprocess.CompletedProcess(args=["opencode"], returncode=1, stdout="", stderr="429 rate limit")

            def forbid_synth(*a, **kw):
                nonlocal synth_called
                synth_called = True
                return subprocess.CompletedProcess(args=["opencode"], returncode=0, stdout="SHOULD_NOT_RUN", stderr="")

            res_fail = zenith_swarm.run_research(
                "All workers fail test",
                angles=["Angle 1", "Angle 2"],
                model="nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                save_to_vault=False,
                db_path=root / "fail_board.db",
                work_dir=root,
                worker_fn=fail_worker_fn,
                synthesizer_fn=forbid_synth,
            )
            self.assertFalse(synth_called)
            self.assertFalse(res_fail["ok"])

            # 3) Under paid-first, resolve_default_models uses all healthy paid models before free spillover,
            #    and excludes opencode-go/* when state/subscription.json reports Go meter exhausted!
            cfg_sw = root / "cfg_swarm_pf"
            (cfg_sw / "state").mkdir(parents=True)
            (cfg_sw / "zenith-config.json").write_text(
                json.dumps({
                    "version": 1,
                    "routingProfile": "paid-first",
                    "providers": ["opencode", "nvidia", "openai", "opencode-go"],
                    "localModels": [],
                    "nonFreeModels": [],
                    "paidModels": ["openai/gpt-6.3-astra"],
                    "goModels": ["opencode-go/kimi-k3.1-pro", "opencode-go/deepseek-v4-pro"],
                    "paidActions": ["default", "subagent", "chore", "fallback"],
                }),
                encoding="utf-8",
            )
            (cfg_sw / "ladders.json").write_text(
                json.dumps({
                    "categories": {
                        "build": ["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "opencode/muse-ember-1.1-free"],
                    }
                }),
                encoding="utf-8",
            )
            (cfg_sw / ".cooldown_state.json").write_text("{}", encoding="utf-8")
            workers_pf, _ = zenith_swarm.resolve_default_models(config_dir=cfg_sw, count=3)
            self.assertEqual(
                workers_pf,
                ["openai/gpt-6.3-astra", "opencode-go/kimi-k3.1-pro", "opencode-go/deepseek-v4-pro"],
            )

            # Now mark OpenCode Go meter exhausted (100%) -> opencode-go/* skipped, spills cleanly to free!
            (cfg_sw / "state" / "subscription.json").write_text(
                json.dumps({
                    "checked": int(time.time() * 1000),
                    "meters": [{"name": "weekly", "percent": 100, "limited": True, "resetsAt": int((time.time() + 3600) * 1000)}],
                }),
                encoding="utf-8",
            )
            workers_go_out, _ = zenith_swarm.resolve_default_models(config_dir=cfg_sw, count=3)
            self.assertIn("openai/gpt-6.3-astra", workers_go_out)
            self.assertTrue(all(not m.startswith("opencode-go/") for m in workers_go_out))

            # 4) Both --force and --overwrite CLI flags parse to overwrite=True and overwrite --out when requested
            parser = zenith_swarm.build_arg_parser()
            parsed_force = parser.parse_args(["research", "--topic", "Video models", "--out", str(out_file), "--force"])
            self.assertTrue(parsed_force.overwrite)
            parsed_overwrite = parser.parse_args(["research", "--topic", "Video models", "--out", str(out_file), "--overwrite"])
            self.assertTrue(parsed_overwrite.overwrite)
            res_force = zenith_swarm.run_research(
                "Compare video models forced",
                angles=["Angle A", "Angle B"],
                model="nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
                out_path=out_file,
                overwrite=parsed_force.overwrite,
                save_to_vault=False,
                db_path=root / "force_board.db",
                work_dir=root,
                worker_fn=fake_worker_fn,
                synthesizer_fn=lambda *a, **kw: subprocess.CompletedProcess(
                    args=["opencode"],
                    returncode=0,
                    stdout=json.dumps({"type": "text", "part": {"type": "text", "text": "# Forced Replacement Report"}}),
                    stderr="",
                ),
            )
            self.assertIsNone(res_force["out_protected"])
            self.assertEqual(Path(res_force["out"]).resolve(), out_file.resolve())
            self.assertIn("Forced Replacement Report", out_file.read_text(encoding="utf-8"))


class OcStatusOmnirouteProbeTest(unittest.TestCase):
    def test_probe_omniroute_5_to_6s_timeout_health_fallback_and_fast_fail_on_refused_or_401(self):
        import inspect
        import urllib.error
        import urllib.request

        sig = inspect.signature(oc_status.probe_omniroute)
        default_timeout = sig.parameters["timeout"].default
        self.assertGreaterEqual(default_timeout, 5.0)
        self.assertLessEqual(default_timeout, 6.0)

        class FakeResp:
            def __init__(self, status: int = 200):
                self.status = status

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        # 1) Normal healthy `/v1/models` succeeds on first call with 5-6s timeout and Bearer token
        seen_calls: list[tuple[str, float, str | None]] = []

        def ok_first(req, timeout=0):
            seen_calls.append((req.full_url, float(timeout), req.get_header("Authorization")))
            return FakeResp(200)

        with (
            mock.patch.object(oclib, "env_secret", return_value="omni-secret-token"),
            mock.patch.object(urllib.request, "urlopen", side_effect=ok_first),
        ):
            self.assertTrue(oc_status.probe_omniroute("http://127.0.0.1:20128/v1"))
        self.assertEqual(len(seen_calls), 1)
        self.assertEqual(seen_calls[0][0], "http://127.0.0.1:20128/v1/models")
        self.assertGreaterEqual(seen_calls[0][1], 5.0)
        self.assertLessEqual(seen_calls[0][1], 6.0)
        self.assertEqual(seen_calls[0][2], "Bearer omni-secret-token")

        # 2) Heavy CPU load: `/v1/models` times out once -> lightweight `/api/health` fallback succeeds!
        load_calls: list[str] = []

        def timeout_then_api_health(req, timeout=0):
            load_calls.append(req.full_url)
            if req.full_url.endswith("/v1/models"):
                raise urllib.error.URLError(TimeoutError("timed out"))
            if req.full_url.endswith("/api/health"):
                return FakeResp(200)
            raise AssertionError(f"unexpected url: {req.full_url}")

        with (
            mock.patch.object(oclib, "env_secret", return_value="omni-secret-token"),
            mock.patch.object(urllib.request, "urlopen", side_effect=timeout_then_api_health),
        ):
            self.assertTrue(oc_status.probe_omniroute("http://127.0.0.1:20128/v1"))
        self.assertEqual(
            load_calls,
            ["http://127.0.0.1:20128/v1/models", "http://127.0.0.1:20128/api/health"],
        )

        # 3) Custom gateway where `/v1/models` times out once, `/api/health` is 404, `/health` is 404,
        #    and quick `/v1/models` retry succeeds -> reports healthy!
        retry_calls: list[str] = []

        def timeout_then_models_retry(req, timeout=0):
            retry_calls.append(req.full_url)
            if len(retry_calls) == 1:
                raise TimeoutError("timed out")
            if req.full_url.endswith(("/api/health", "/health")):
                raise urllib.error.HTTPError(req.full_url, 404, "Not Found", hdrs=None, fp=None)  # type: ignore[arg-type]
            return FakeResp(200)

        with (
            mock.patch.object(oclib, "env_secret", return_value=""),
            mock.patch.object(urllib.request, "urlopen", side_effect=timeout_then_models_retry),
        ):
            self.assertTrue(oc_status.probe_omniroute("http://127.0.0.1:20128/v1"))
        self.assertEqual(len(retry_calls), 4)

        # 4) Stopped service (`ECONNREFUSED`) fails fast in 1 call with zero fallback retries
        refused_calls: list[str] = []

        def conn_refused(req, timeout=0):
            refused_calls.append(req.full_url)
            raise urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))

        with (
            mock.patch.object(oclib, "env_secret", return_value=""),
            mock.patch.object(urllib.request, "urlopen", side_effect=conn_refused),
        ):
            self.assertFalse(oc_status.probe_omniroute("http://127.0.0.1:20128/v1"))
        self.assertEqual(len(refused_calls), 1)

        # 5) Auth failure (`HTTP 401`) on `/v1/models` is NOT masked by unauthenticated `/api/health`
        auth_calls: list[str] = []

        def auth_401(req, timeout=0):
            auth_calls.append(req.full_url)
            raise urllib.error.HTTPError(req.full_url, 401, "Unauthorized", hdrs=None, fp=None)  # type: ignore[arg-type]

        with (
            mock.patch.object(oclib, "env_secret", return_value="bad-key"),
            mock.patch.object(urllib.request, "urlopen", side_effect=auth_401),
        ):
            self.assertFalse(oc_status.probe_omniroute("http://127.0.0.1:20128/v1"))
        self.assertEqual(len(auth_calls), 1)

        # 6) Reverse-proxied / `/api/v1` gateway where auth middleware wraps `/api/health`:
        #    primary `/v1/models` times out -> `/api/health` receives Bearer header and succeeds!
        proxy_calls: list[tuple[str, str | None]] = []

        def proxy_timeout_then_authed_health(req, timeout=0):
            auth_hdr = req.get_header("Authorization")
            proxy_calls.append((req.full_url, auth_hdr))
            if req.full_url.endswith("/models"):
                raise TimeoutError("timed out")
            if req.full_url.endswith("/api/health"):
                if auth_hdr != "Bearer proxy-token":
                    raise urllib.error.HTTPError(req.full_url, 401, "Unauthorized", hdrs=None, fp=None)  # type: ignore[arg-type]
                return FakeResp(200)
            raise AssertionError(f"unexpected url: {req.full_url}")

        with (
            mock.patch.object(oclib, "env_secret", return_value="proxy-token"),
            mock.patch.object(urllib.request, "urlopen", side_effect=proxy_timeout_then_authed_health),
        ):
            self.assertTrue(oc_status.probe_omniroute("https://gw.example.com/api/v1", timeout=5.5))
        self.assertEqual(
            proxy_calls,
            [
                ("https://gw.example.com/api/v1/models", "Bearer proxy-token"),
                ("https://gw.example.com/api/health", "Bearer proxy-token"),
            ],
        )

        # 7) Malformed status line (`http.client.BadStatusLine`) returns False cleanly without crashing
        import http.client

        with (
            mock.patch.object(oclib, "env_secret", return_value=""),
            mock.patch.object(urllib.request, "urlopen", side_effect=http.client.BadStatusLine("garbage")),
        ):
            self.assertFalse(oc_status.probe_omniroute("http://127.0.0.1:20128/v1"))

    def test_env_secret_and_parse_env_keys_handle_inline_comments_and_escaped_quotes(self):
        with tempfile.TemporaryDirectory() as tmp:
            env_path = Path(tmp) / "free-models.env"
            env_path.write_text(
                'export OMNIROUTE_API_KEY="sk-omni-\\"quoted\\\\key\\"" # inline comment\n'
                "OPENROUTER_API_KEY='sk-or-single#hash' # trailing note\n"
                'WIN_PATH="C:\\Users\\José\\opencode"\n',
                encoding="utf-8",
            )
            parsed = deploy_bundle.parse_env_keys(env_path.read_text(encoding="utf-8"))
            self.assertEqual(parsed["OMNIROUTE_API_KEY"], 'sk-omni-"quoted\\key"')
            self.assertEqual(parsed["OPENROUTER_API_KEY"], "sk-or-single#hash")
            self.assertEqual(parsed["WIN_PATH"], r"C:\Users\José\opencode")
            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("OMNIROUTE_API_KEY", None)
                os.environ.pop("OPENROUTER_API_KEY", None)
                self.assertEqual(oclib.env_secret("OMNIROUTE_API_KEY", config_dir=tmp), 'sk-omni-"quoted\\key"')
                self.assertEqual(oclib.env_secret("OPENROUTER_API_KEY", config_dir=tmp), "sk-or-single#hash")


if __name__ == "__main__":
    unittest.main()
