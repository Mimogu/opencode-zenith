"""No provider access: simulate the local service across allowance changes."""
import base64
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

CFG_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CFG_DIR))
import oclib
import subscription


class MeterTest(unittest.TestCase):
    def setUp(self):
        self.data: dict[str, Any] = {"go": {k: {"limited": False, "percent": 12, "resetsAt": 1000000}
                             for k in ("rolling", "weekly", "monthly")}}
        self.data["workspace"] = {"id": "sample"}
        self.catalog = [{"providerID": "opencode-go", "id": "hy4-flash", "enabled": True, "type": "chat"},
                        {"providerID": "opencode", "id": "hy4-flash", "enabled": True, "type": "chat"}]

    def snapshot(self):
        return subscription.snapshot(lambda p: self.data if p.endswith("limits") else self.catalog, 100)

    def test_renewal_and_removal(self):
        self.assertEqual(self.snapshot()["models"], ["opencode-go/hy4-flash"])
        self.catalog[0]["enabled"] = False
        self.assertFalse(self.snapshot()["models"])
        self.data.clear()
        self.assertFalse(self.snapshot()["models"])

    def test_unknown_usage_never_guessed(self):
        for value in (None, "12", -1, True, 101):
            self.data["go"]["weekly"]["percent"] = value
            self.assertFalse(self.snapshot()["models"])
        self.data["go"].pop("weekly")
        self.assertFalse(self.snapshot()["models"])

    def test_free_only_does_not_query(self):
        self.assertIsNone(subscription.refresh({"routingProfile": "free-only"}, self.fail))

    def test_maximum_quality_with_go_paid_models_refreshes(self):
        import time
        orig = subscription.STATE
        future = int(time.time() * 1000) + 3600_000
        fresh_data = {
            "workspace": {"id": "sample"},
            "go": {k: {"limited": False, "percent": 12, "resetsAt": future}
                   for k in ("rolling", "weekly", "monthly")},
        }
        with tempfile.TemporaryDirectory() as tmp:
            subscription.STATE = str(Path(tmp) / "subscription.json")
            try:
                res = subscription.refresh(
                    {"routingProfile": "maximum-quality", "paidModels": ["opencode-go/kimi-k3.1-pro"]},
                    lambda p: fresh_data if p.endswith("limits") else self.catalog,
                )
                assert res is not None
                self.assertEqual(res["models"], ["opencode-go/hy4-flash"])
            finally:
                subscription.STATE = orig

    def test_service_api_request_omits_directory_and_uses_basic_auth(self):
        captured: dict[str, Any] = {}

        class FakeResp:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self):
                return json.dumps({"data": {"ok": True}}).encode("utf-8")

        def fake_urlopen(req, timeout=5):
            captured["url"] = req.full_url
            captured["method"] = req.get_method()
            captured["headers"] = {k.lower(): v for k, v in req.header_items()}
            return FakeResp()

        with tempfile.TemporaryDirectory() as tmp:
            svc_path = Path(tmp) / "service.json"
            svc_path.write_text(json.dumps({"url": "http://127.0.0.1:49123", "password": "secret-pw"}), encoding="utf-8")
            with patch.object(oclib, "CONFIG_DIR", tmp), \
                    patch.object(oclib, "STATE_DIR", tmp), \
                    patch("urllib.request.urlopen", side_effect=fake_urlopen), \
                    patch.object(oclib.subprocess, "run", side_effect=AssertionError("CLI must not spawn")):
                out = subscription.service("/api/experimental/usage/limits")

        self.assertEqual(out, {"ok": True})
        self.assertEqual(captured["url"], "http://127.0.0.1:49123/api/experimental/usage/limits")
        self.assertNotIn("directory", captured["url"].lower())
        self.assertNotIn("x-opencode-directory", captured["headers"])
        expected_auth = "Basic " + base64.b64encode(b"opencode:secret-pw").decode("ascii")
        self.assertEqual(captured["headers"].get("authorization"), expected_auth)

    def test_oc_status_is_strictly_read_only(self):
        spec = importlib.util.spec_from_file_location("oc_status_mod", str(CFG_DIR / "oc-status.py"))
        assert spec and spec.loader
        oc_status = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(oc_status)

        with tempfile.TemporaryDirectory() as tmp:
            sub_state = str(Path(tmp) / "subscription.json")
            oclib.atomic_write_json(sub_state, {"checked": 100, "models": [], "meters": []})
            buf = io.StringIO()
            with patch.object(subscription, "STATE", sub_state), \
                    patch.object(subscription, "refresh", side_effect=AssertionError("oc-status must not call refresh()")), \
                    patch.object(oc_status, "sh", return_value=""), \
                    patch.object(oc_status, "memory_status", return_value=None), \
                    patch.object(oclib, "package_version_info", return_value={"installed": "2.6.7", "behind": False}), \
                    patch("urllib.request.urlopen", side_effect=OSError("offline")), \
                    patch("sys.stdout", buf):
                rc = oc_status.main()
        self.assertEqual(rc, 0)
        self.assertIn("go ", buf.getvalue())

    def test_describe_excludes_excluded_models_and_oc_status_cli_method(self):
        spec = importlib.util.spec_from_file_location("oc_status_mod2", str(CFG_DIR / "oc-status.py"))
        assert spec and spec.loader
        oc_status = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(oc_status)

        with tempfile.TemporaryDirectory() as tmp:
            trust_file = str(Path(tmp) / "go-workspace.sha256")
            Path(trust_file).write_text("ws123\n", encoding="ascii")
            sub_data = {
                "checked": 100,
                "workspace": "ws123",
                "models": ["opencode-go/kimi-k3.1-pro", "opencode-go/glm-5.4"],
                "meters": [{"name": "rolling", "percent": 10, "resetsAt": 999999, "limited": False}],
            }
            policy = {
                "routingProfile": "balanced",
                "goBalanceOff": True,
                "goModels": ["opencode-go/kimi-k3.1-pro", "opencode-go/glm-5.4"],
                "excludedModels": ["opencode-go/kimi-k3.1-pro"],
            }
            with patch.object(subscription, "TRUST", trust_file):
                desc = subscription.describe(policy, sub_data)
            self.assertNotIn("kimi-k3.1-pro", desc)
            self.assertIn("opencode-go/glm-5.4", desc)

            sub_state = str(Path(tmp) / "subscription.json")
            oclib.atomic_write_json(sub_state, {"checked": 100, "models": [], "meters": []})
            buf = io.StringIO()
            with patch.object(subscription, "STATE", sub_state), \
                    patch.object(oc_status, "sh", return_value=""), \
                    patch.object(oc_status, "memory_status", return_value=None), \
                    patch.object(oclib, "package_version_info", return_value={"installed": "2.6.7", "behind": False, "method": "cli", "package": None}), \
                    patch("urllib.request.urlopen", side_effect=OSError("offline")), \
                    patch("sys.stdout", buf):
                oc_status.main()
            self.assertIn("2.6.7 (cli)", buf.getvalue())


if __name__ == "__main__":
    unittest.main()
