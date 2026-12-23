#!/usr/bin/env python3
"""Offline tests for oclib.run_model probe session cleanup."""
from __future__ import annotations

import os
import subprocess
import sys
import unittest
from unittest.mock import patch

CFG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if CFG not in sys.path:
    sys.path.insert(0, CFG)
import oclib  # noqa: E402


class ProbeCleanup(unittest.TestCase):
    def test_only_owned_session_deleted_after_accounting(self):
        for outcome in ("success", "failure", "timeout", "early-timeout", "delete-error"):
            with self.subTest(outcome=outcome):
                events: list[str] = []

                def cli(cmd, _outcome=outcome, _events=events, **kwargs):
                    if "run" in cmd:
                        self.assertIn("--archived", cmd)
                        _events.append(cmd[cmd.index("--session") + 1])
                        if _outcome.endswith("timeout"):
                            raise subprocess.TimeoutExpired(cmd, 1)
                        return subprocess.CompletedProcess(
                            cmd,
                            int(_outcome == "failure"),
                            '{"sessionID":"ses_unrelated","type":"text","part":{"text":"OK"}}',
                            "",
                        )
                    self.assertEqual(cmd, [*oclib.OPENCODE_CMD, "session", "delete", "--standalone", _events[0]])
                    _events.append("deleted")
                    if _outcome == "early-timeout":
                        raise subprocess.CalledProcessError(1, cmd, stderr=f"Session not found: {_events[0]}\n".encode())
                    if _outcome == "delete-error":
                        raise subprocess.TimeoutExpired(cmd, 1)
                    return subprocess.CompletedProcess(cmd, 0)

                def track_usage(sid: str, _events=events) -> dict[str, int]:
                    _events.append(sid)
                    return {"input": 3}

                with patch.object(oclib, "route_allowed", return_value=True), \
                        patch.object(oclib.subprocess, "run", side_effect=cli), \
                        patch.object(oclib, "session_usage", side_effect=track_usage), \
                        patch.object(oclib, "log") as log:
                    result = oclib.run_model("test/free", "probe", ".")
                self.assertRegex(events[0], r"^ses_[a-f0-9]{32}$")
                self.assertEqual(events, [events[0], events[0], "deleted"])
                self.assertEqual(result["session"], events[0])
                self.assertEqual(result["usage"]["input"], 3)
                self.assertEqual(result["ok"], outcome in ("success", "delete-error"))
                self.assertEqual(log.called, outcome == "delete-error")


if __name__ == "__main__":
    unittest.main()
