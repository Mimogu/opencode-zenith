"""Read only the local service's public usage and model metadata; never run a model."""
import hashlib
import json
import os
import subprocess
import tempfile
import time

import oclib

STATE = os.path.join(oclib.STATE_DIR, "subscription.json")
TRUST = os.path.join(oclib.STATE_DIR, "go-workspace.sha256")
NAMES = ("rolling", "weekly", "monthly")


def service(path):
    direct = oclib.service_api_request("GET", path, timeout=5)
    if direct is not None:
        return direct["data"] if isinstance(direct, dict) and "data" in direct else direct
    # Fallback when direct HTTP is unavailable; run from tempdir so $PWD never spawns a location.
    binary = "/usr/share/opencode/opencode-cli"
    cmd = [binary] if os.path.isfile(binary) else oclib.OPENCODE_CMD
    result = subprocess.run([*cmd, "api", "get", path], cwd=tempfile.gettempdir(),
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=8,
                            check=True, **oclib.NO_WINDOW)
    return json.loads(result.stdout)["data"]


def snapshot(read, now):
    empty = {"checked": now, "models": [], "meters": []}
    try:
        info = read("/api/experimental/usage/limits")
        workspace = hashlib.sha256(info["workspace"]["id"].encode()).hexdigest()
        if "go" not in info:
            return {**empty, "workspace": workspace}
        go = info["go"]
        meters = []
        for name in NAMES:
            meter = go[name]
            used, end, limited = meter["percent"], meter["resetsAt"], meter["limited"]
            if (type(used) not in (int, float) or not 0 <= used <= 100 or
                    type(end) is not int or end <= now or type(limited) is not bool):
                return empty
            meters.append({"name": name, "percent": used, "resetsAt": end, "limited": limited})
        models = sorted({
            "opencode-go/" + m["id"] for m in read("/api/model")
            if m.get("providerID") == "opencode-go"
            and m.get("enabled") is True
            and m.get("type") == "chat"
            and m.get("status") not in ("deprecated", "retired")
            and not oclib.RETIRED_MODEL_RE.search("opencode-go/" + str(m.get("id") or ""))
        })
        return {"checked": now, "models": models, "meters": meters, "workspace": workspace}
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, AttributeError):
        return empty


def refresh(policy, read=service):
    profile = policy.get("routingProfile")
    has_go = bool(policy.get("goModels")) or any(
        isinstance(m, str) and m.startswith("opencode-go/") for m in (policy.get("paidModels") or [])
    )
    if profile == "free-only" or not has_go:
        return None
    data = snapshot(read, int(time.time() * 1000))
    with oclib._locked(STATE):
        oclib.atomic_write_json(STATE, data)
    return data


def describe(policy, data):
    if policy.get("routingProfile") != "balanced":
        return "Balanced disabled"
    if not data or not data.get("workspace"):
        return "no verified local Go usage; using free routes"
    try:
        with open(TRUST, encoding="ascii") as f:
            trusted = f.read().strip()
    except (OSError, UnicodeError):
        return "workspace not approved; using free routes"
    if trusted != data["workspace"]:
        return "different workspace; free only until you connect the subscribed workspace in /connect"
    if policy.get("goBalanceOff") is not True:
        return "balance setting not confirmed; using free routes"
    if not data["meters"] or not data["models"]:
        return "Go meters or models unavailable; using free routes"
    available = [
        m for m in policy.get("goModels", [])
        if m in data["models"]
        and not oclib._listed(m, policy.get("nonFreeModels", []))
        and not oclib._listed(m, policy.get("excludedModels", []))
    ]
    summary = " | ".join(f"{m['name']} {m['percent']}% used" for m in data["meters"])
    return f"{summary}; approved and online: {', '.join(available) or 'none'}"


if __name__ == "__main__":
    cfg = oclib.routing_policy()
    print(describe(cfg, refresh(cfg)))
