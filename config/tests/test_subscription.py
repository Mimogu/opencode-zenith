"""No provider access: simulate the local service across allowance changes."""
import unittest
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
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
        import tempfile, time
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


if __name__ == "__main__":
    unittest.main()
