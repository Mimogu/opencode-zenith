#!/usr/bin/env python3
"""zenith-race: Best-of-N Parallel Git Worktree Patch Tournaments + Adversarial Critic.

Spawns N isolated `git worktree` branches running distinct model families via
`opencode run --archived --format json`, verifies every candidate independently,
filters to passing patches, and invokes a cross-model adversarial critic to pick
the winner (optionally rebasing it cleanly onto HEAD with `--apply`).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

OPENCODE_CONFIG_DIR = (
    Path(os.environ["OPENCODE_CFG_DIR"]).expanduser()
    if os.environ.get("OPENCODE_CFG_DIR")
    else Path.home() / ".config" / "opencode"
)

WorkerFn = Callable[[str, str, Path, dict[str, str], int], subprocess.CompletedProcess[str]]
CriticFn = Callable[[str, str, Path, int], subprocess.CompletedProcess[str]]


@dataclass
class CandidateResult:
    candidate_id: str
    model: str
    branch: str
    worktree_path: str
    port_offset: int
    worker_exit_code: int = -1
    verify_exit_code: int = -1
    passed: bool = False
    runtime_sec: float = 0.0
    diff: str = ""
    diff_lines: int = 0
    has_changes: bool = False
    verify_output: str = ""
    critic_score: float | None = None
    critic_concerns: list[str] = field(default_factory=list)
    error: str | None = None


def model_family(model_id: str) -> str:
    """Extract normalized model family token (e.g. 'opencode-go/kimi-k3.1-pro' -> 'kimi')."""
    tail = model_id.split("/")[-1].lower()
    tail = tail.split(":")[0]
    for sep in ("-", "_", "."):
        if sep in tail:
            return tail.split(sep, 1)[0]
    return tail


def resolve_default_models(
    config_dir: Path = OPENCODE_CONFIG_DIR,
    count: int = 3,
) -> tuple[list[str], str]:
    """Read live OpenCode config and pick `count` distinct model families + a distinct critic."""
    zenith_cfg_path = config_dir / "zenith-config.json"
    opencode_cfg_path = config_dir / "opencode.json"

    excluded: set[str] = set()
    pool: list[str] = []

    if zenith_cfg_path.exists():
        try:
            zcfg = json.loads(zenith_cfg_path.read_text(encoding="utf-8"))
            excluded.update(str(m) for m in zcfg.get("excludedModels", []))
            for key in ("goModels", "paidModels"):
                for m in zcfg.get(key, []):
                    if isinstance(m, str) and m not in pool:
                        pool.append(m)
        except (OSError, json.JSONDecodeError):
            pass

    if opencode_cfg_path.exists():
        try:
            ocfg = json.loads(opencode_cfg_path.read_text(encoding="utf-8"))
            default_model = ocfg.get("model")
            if isinstance(default_model, str) and default_model not in pool:
                pool.append(default_model)
        except (OSError, json.JSONDecodeError):
            pass

    filtered = [m for m in pool if m not in excluded]
    selected: list[str] = []
    seen_families: set[str] = set()

    for m in filtered:
        fam = model_family(m)
        if fam not in seen_families:
            selected.append(m)
            seen_families.add(fam)
        if len(selected) >= count:
            break

    # Backfill if fewer than count distinct families
    for m in filtered:
        if len(selected) >= count:
            break
        if m not in selected:
            selected.append(m)

    if not selected:
        selected = ["opencode-go/kimi-k3.1-pro", "opencode-go/deepseek-v4-pro"]

    # Choose a cross-model critic from a family not in `selected` if available
    critic = ""
    for m in filtered:
        if model_family(m) not in seen_families:
            critic = m
            break
    if not critic:
        for m in filtered:
            if m not in selected:
                critic = m
                break
    if not critic:
        critic = selected[-1]

    return selected, critic


def _resolve_opencode_cmd(config_dir: Path = OPENCODE_CONFIG_DIR) -> list[str]:
    """Resolve the OpenCode CLI command across POSIX and Windows."""
    if os.name != "nt":
        return ["opencode"]
    paths_file = config_dir / "paths.json"
    if paths_file.exists():
        try:
            data = json.loads(paths_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                cmd_val = data.get("cmd")
                if isinstance(cmd_val, str) and cmd_val.strip():
                    return [cmd_val.strip()]
                if isinstance(cmd_val, list) and cmd_val:
                    return [str(x) for x in cmd_val]
        except (OSError, json.JSONDecodeError):
            pass
    return [shutil.which("opencode") or "opencode"]


def git_run(args: list[str], cwd: Path, check: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=check,
    )


def copy_worktree_includes(repo_dir: Path, worktree_dir: Path) -> list[str]:
    """Copy .env and any patterns listed in .worktreeinclude into the worktree."""
    copied: list[str] = []
    repo_resolved = repo_dir.resolve()

    patterns: list[str] = [".env"]
    include_file = repo_resolved / ".worktreeinclude"
    if include_file.exists():
        for raw_line in include_file.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line not in patterns:
                patterns.append(line)

    for pattern in patterns:
        matches = list(repo_resolved.glob(pattern))
        for src in matches:
            src_resolved = src.resolve()
            try:
                rel = src_resolved.relative_to(repo_resolved)
            except ValueError:
                continue
            if ".git" in rel.parts:
                continue
            dst = worktree_dir / rel
            if dst.exists():
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            if src_resolved.is_dir():
                shutil.copytree(src_resolved, dst, dirs_exist_ok=True)
            elif src_resolved.is_file():
                shutil.copy2(src_resolved, dst)
            copied.append(str(rel))
    return copied


def default_worker_fn(
    model: str,
    prompt: str,
    worktree_dir: Path,
    env: dict[str, str],
    timeout: int,
) -> subprocess.CompletedProcess[str]:
    cmd = [*_resolve_opencode_cmd(), "run", "--archived", "--format", "json", "--auto", "--model", model, prompt]
    return subprocess.run(
        cmd,
        cwd=str(worktree_dir),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def default_critic_fn(
    critic_model: str,
    critic_prompt: str,
    repo_dir: Path,
    timeout: int,
) -> subprocess.CompletedProcess[str]:
    cmd = [*_resolve_opencode_cmd(), "run", "--archived", "--format", "json", "--model", critic_model, critic_prompt]
    return subprocess.run(
        cmd,
        cwd=str(repo_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def count_diff_lines(diff_text: str) -> int:
    count = 0
    for line in diff_text.splitlines():
        if line.startswith(("+++", "---")):
            continue
        if line.startswith(("+", "-")):
            count += 1
    return count


def build_critic_prompt(
    task_prompt: str,
    verify_cmd: str,
    candidates: list[CandidateResult],
) -> str:
    sections = [
        "You are an adversarial senior staff engineer acting as a cross-model code review critic.",
        (
            "Your job is to hunt subtle bugs, race conditions, security regressions, edge-case failures, "
            "over-engineering, and vacuous or cheating tests across candidate patches."
        ),
        "",
        f"Original Task: {task_prompt}",
        f"Verification Command (all candidates below exited 0): `{verify_cmd}`",
        "",
        "Candidate Patches:",
    ]
    for c in candidates:
        diff_excerpt = c.diff[:12000] if c.diff else "(empty diff)"
        sections.extend(
            [
                f"=== {c.candidate_id} (model={c.model}, diff_lines={c.diff_lines}, runtime={c.runtime_sec}s) ===",
                "```diff",
                diff_excerpt,
                "```",
                "",
            ]
        )

    sections.extend(
        [
            "Respond ONLY with a single JSON object matching this schema:",
            (
                '{"winner": "<candidate_id>", "scores": {"<candidate_id>": 0-100}, '
                '"reasoning": "<concise explanation>", "concerns": {"<candidate_id>": ["..."]}}'
            ),
        ]
    )
    return "\n".join(sections)


def extract_json_object(raw: str) -> dict[str, Any] | None:
    """Parse critic JSON from plain text, fenced markdown, or opencode JSONL output."""
    text_blobs: list[str] = []

    # Collect text parts if output is opencode JSONL
    for line in raw.splitlines():
        s = line.strip()
        if not s.startswith("{"):
            continue
        try:
            obj = json.loads(s)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            if "winner" in obj and "scores" in obj:
                return obj
            part = obj.get("part")
            if isinstance(part, dict) and isinstance(part.get("text"), str):
                text_blobs.append(part["text"])
            elif isinstance(obj.get("text"), str):
                text_blobs.append(obj["text"])

    combined = "\n".join(text_blobs) if text_blobs else raw

    # Direct JSON parse
    try:
        parsed = json.loads(combined.strip())
        if isinstance(parsed, dict) and "winner" in parsed:
            return parsed
    except json.JSONDecodeError:
        pass

    # Fenced JSON block
    for match in re.finditer(r"```(?:json)?\s*(\{.*?\})\s*```", combined, re.DOTALL):
        try:
            parsed = json.loads(match.group(1))
            if isinstance(parsed, dict) and "winner" in parsed:
                return parsed
        except json.JSONDecodeError:
            continue

    # Last-resort balanced brace scan
    start = combined.find("{")
    end = combined.rfind("}")
    if start != -1 and end > start:
        try:
            parsed = json.loads(combined[start : end + 1])
            if isinstance(parsed, dict) and "winner" in parsed:
                return parsed
        except json.JSONDecodeError:
            pass
    return None


def select_fallback_winner(passing: list[CandidateResult]) -> CandidateResult:
    """Deterministic fallback: prefer non-empty diff, smallest diff size, fastest runtime."""
    return min(
        passing,
        key=lambda c: (0 if c.has_changes else 1, c.diff_lines, c.runtime_sec, c.candidate_id),
    )


def run_candidate(
    candidate_id: str,
    model: str,
    branch: str,
    worktree_dir: Path,
    port_offset: int,
    prompt: str,
    verify_cmd: str,
    timeout: int,
    worker_fn: WorkerFn,
    excluded_paths: list[str] | None = None,
) -> CandidateResult:
    res = CandidateResult(
        candidate_id=candidate_id,
        model=model,
        branch=branch,
        worktree_path=str(worktree_dir),
        port_offset=port_offset,
    )
    env = os.environ.copy()
    env["ZENITH_PORT_OFFSET"] = str(port_offset)
    env["ZENITH_CANDIDATE_ID"] = candidate_id
    env["PYTHONDONTWRITEBYTECODE"] = "1"

    t0 = time.monotonic()
    try:
        wproc = worker_fn(model, prompt, worktree_dir, env, timeout)
        res.worker_exit_code = wproc.returncode
    except subprocess.TimeoutExpired:
        res.worker_exit_code = 124
        res.error = f"Worker timed out after {timeout}s"
    except (OSError, subprocess.SubprocessError, RuntimeError) as exc:
        res.worker_exit_code = 1
        res.error = str(exc)

    # Run independent deterministic verification in the isolated worktree
    try:
        vproc = subprocess.run(
            verify_cmd,
            shell=True,
            cwd=str(worktree_dir),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        res.verify_exit_code = vproc.returncode
        res.passed = vproc.returncode == 0
        combined_out = (vproc.stdout or "") + ("\n" + vproc.stderr if vproc.stderr else "")
        res.verify_output = combined_out.strip()[-1500:]
    except subprocess.TimeoutExpired:
        res.verify_exit_code = 124
        res.passed = False
        res.verify_output = f"Verify timed out after {timeout}s"

    res.runtime_sec = round(time.monotonic() - t0, 2)

    # Stage all changes in worktree (excluding copied .worktreeinclude / .env secrets)
    # so git diff includes new files without ever staging or leaking copied secrets.
    add_args = ["add", "-A", "--", "."]
    for rel in excluded_paths or ():
        norm = Path(rel).as_posix()
        add_args.append(f":(exclude){norm}")
    git_run(add_args, cwd=worktree_dir)
    diff_proc = git_run(["diff", "--cached", "HEAD"], cwd=worktree_dir)
    res.diff = diff_proc.stdout
    res.diff_lines = count_diff_lines(res.diff)
    res.has_changes = bool(res.diff.strip())

    if res.has_changes:
        git_run(["commit", "-m", f"zenith-race({candidate_id}): {model}"], cwd=worktree_dir)

    return res


def apply_winning_branch(repo_dir: Path, winner: CandidateResult) -> tuple[bool, str]:
    """Rebase winning branch onto current HEAD and fast-forward main repo cleanly."""
    if not winner.has_changes:
        return True, "Winner made no repository changes; nothing to apply."

    status = git_run(["status", "--porcelain"], cwd=repo_dir)
    if status.stdout.strip():
        return False, "Cannot --apply: target repository has uncommitted local changes."

    head_sha = git_run(["rev-parse", "HEAD"], cwd=repo_dir).stdout.strip()
    wt_path = Path(winner.worktree_path)

    rebase_proc = git_run(["rebase", head_sha], cwd=wt_path)
    if rebase_proc.returncode != 0:
        git_run(["rebase", "--abort"], cwd=wt_path)
        return False, f"Rebase conflict applying {winner.branch}: {rebase_proc.stderr.strip()}"

    ff_proc = git_run(["merge", "--ff-only", winner.branch], cwd=repo_dir)
    if ff_proc.returncode != 0:
        return False, f"Fast-forward merge failed: {ff_proc.stderr.strip()}"

    new_sha = git_run(["rev-parse", "--short", "HEAD"], cwd=repo_dir).stdout.strip()
    return True, f"Applied {winner.candidate_id} ({winner.model}) cleanly at {new_sha}"


def cleanup_worktrees(
    repo_dir: Path,
    worktrees: list[tuple[Path, str]],
    base_tmp: Path,
    preserve_branches: set[str] | None = None,
) -> None:
    keep = preserve_branches or set()
    for wt_path, branch in worktrees:
        git_run(["worktree", "remove", "--force", str(wt_path)], cwd=repo_dir)
        if branch not in keep:
            git_run(["branch", "-D", branch], cwd=repo_dir)
    git_run(["worktree", "prune"], cwd=repo_dir)
    shutil.rmtree(base_tmp, ignore_errors=True)


def format_leaderboard(candidates: list[CandidateResult], winner_id: str | None) -> str:
    headers = ("CANDIDATE", "MODEL", "VERIFY", "DIFF_LINES", "TIME(s)", "CRITIC", "RESULT")
    rows = []
    for c in candidates:
        verify_str = "PASS" if c.passed else f"FAIL({c.verify_exit_code})"
        score_str = f"{c.critic_score:.0f}" if c.critic_score is not None else "-"
        res_str = "WINNER" if c.candidate_id == winner_id else ("PASS" if c.passed else "DROPPED")
        rows.append(
            (
                c.candidate_id,
                c.model,
                verify_str,
                str(c.diff_lines),
                f"{c.runtime_sec:.2f}",
                score_str,
                res_str,
            )
        )
    widths = [max(len(h), *(len(r[i]) for r in rows)) if rows else len(h) for i, h in enumerate(headers)]
    fmt = "  ".join(f"{{:<{w}}}" for w in widths)
    lines = [fmt.format(*headers), "  ".join("-" * w for w in widths)]
    lines.extend(fmt.format(*r) for r in rows)
    return "\n".join(lines)


def run_race(
    repo_dir: Path,
    prompt: str,
    verify_cmd: str,
    models: list[str] | None = None,
    critic_model: str | None = None,
    critic_explicit: bool = False,
    apply_winner: bool = False,
    keep_worktrees: bool = False,
    dry_run: bool = False,
    allow_noop: bool = False,
    timeout: int = 600,
    worker_fn: WorkerFn = default_worker_fn,
    critic_fn: CriticFn = default_critic_fn,
    config_dir: Path = OPENCODE_CONFIG_DIR,
) -> dict[str, Any]:
    repo_dir = repo_dir.resolve()
    if not (repo_dir / ".git").exists() and git_run(["rev-parse", "--is-inside-work-tree"], cwd=repo_dir).returncode != 0:
        raise RuntimeError(f"Not a git repository: {repo_dir}")

    default_models, default_critic = resolve_default_models(config_dir=config_dir)
    raw_models = models if models else default_models
    chosen_models = list(dict.fromkeys(m.strip() for m in raw_models if isinstance(m, str) and m.strip()))
    if not chosen_models:
        chosen_models = default_models
    chosen_critic = critic_model if critic_model else default_critic

    head_proc = git_run(["rev-parse", "--short", "HEAD"], cwd=repo_dir)
    if head_proc.returncode != 0:
        raise RuntimeError("Repository has no commits (unborn HEAD); create an initial commit first.")
    base_head = head_proc.stdout.strip()

    if dry_run:
        return {
            "ok": True,
            "dry_run": True,
            "repo": str(repo_dir),
            "base_head": base_head,
            "models": chosen_models,
            "critic_model": chosen_critic,
            "verify_cmd": verify_cmd,
            "candidates": [],
            "winner": None,
        }

    if apply_winner and not dry_run:
        dirty_status = git_run(["status", "--porcelain"], cwd=repo_dir)
        if dirty_status.stdout.strip():
            raise RuntimeError(
                "Cannot --apply: target repository has uncommitted local changes. "
                "Commit or stash them before running zenith-race --apply."
            )

    run_id = uuid.uuid4().hex[:8]
    base_tmp = Path(tempfile.mkdtemp(prefix=f"zenith-race-{run_id}-"))
    created_worktrees: list[tuple[Path, str]] = []
    preserved_branches: set[str] = set()

    try:
        specs: list[tuple[str, str, str, Path, int, list[str]]] = []
        for idx, model in enumerate(chosen_models, start=1):
            cid = f"cand-{idx}"
            branch = f"zenith-race/{run_id}/{cid}"
            wt_dir = base_tmp / cid
            port_offset = idx * 100

            add_proc = git_run(["worktree", "add", "-b", branch, str(wt_dir), "HEAD"], cwd=repo_dir)
            if add_proc.returncode != 0:
                raise RuntimeError(f"Failed to create worktree {wt_dir}: {add_proc.stderr.strip()}")
            created_worktrees.append((wt_dir, branch))
            copied = copy_worktree_includes(repo_dir, wt_dir)
            specs.append((cid, model, branch, wt_dir, port_offset, copied))

        candidates: list[CandidateResult] = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(specs)) as pool:
            futs = [
                pool.submit(
                    run_candidate,
                    cid,
                    model,
                    branch,
                    wt_dir,
                    port_offset,
                    prompt,
                    verify_cmd,
                    timeout,
                    worker_fn,
                    copied,
                )
                for cid, model, branch, wt_dir, port_offset, copied in specs
            ]
            for fut in futs:
                candidates.append(fut.result())

        candidates.sort(key=lambda c: c.candidate_id)
        passing_all = [c for c in candidates if c.passed]
        passing_with_changes = [c for c in passing_all if c.has_changes]

        winner: CandidateResult | None = None
        critic_reasoning = ""
        critic_invoked = False

        if passing_with_changes:
            passing = passing_with_changes
        elif passing_all and allow_noop:
            passing = passing_all
        elif passing_all:
            passing = []
            critic_reasoning = "All passing candidates made zero file changes"
        else:
            passing = []

        if len(passing) == 1 and not critic_explicit:
            winner = passing[0]
            critic_reasoning = "Single passing candidate selected deterministically."
        elif len(passing) >= 1:
            critic_invoked = True
            critic_prompt = build_critic_prompt(prompt, verify_cmd, passing)
            try:
                cproc = critic_fn(chosen_critic, critic_prompt, repo_dir, timeout)
                parsed = extract_json_object(cproc.stdout)
            except (OSError, subprocess.SubprocessError, RuntimeError, ValueError):
                parsed = None

            if parsed:
                scores = parsed.get("scores") or {}
                concerns = parsed.get("concerns") or {}
                for c in passing:
                    if c.candidate_id in scores:
                        try:
                            c.critic_score = float(scores[c.candidate_id])
                        except (TypeError, ValueError):
                            pass
                    if c.candidate_id in concerns and isinstance(concerns[c.candidate_id], list):
                        c.critic_concerns = [str(x) for x in concerns[c.candidate_id]]

                winner_id = str(parsed.get("winner") or "")
                winner = next((c for c in passing if c.candidate_id == winner_id), None)
                critic_reasoning = str(parsed.get("reasoning") or "")

            if winner is None:
                scored = [c for c in passing if c.critic_score is not None]
                if scored:
                    winner = max(scored, key=lambda c: (c.critic_score or 0.0, -c.diff_lines))
                else:
                    winner = select_fallback_winner(passing)
                    critic_reasoning = critic_reasoning or "Critic output unparseable; selected smallest passing diff."

        applied = False
        apply_message = ""
        preserved_branch: str | None = None
        if apply_winner and winner is not None:
            applied, apply_message = apply_winning_branch(repo_dir, winner)
            if not applied and winner.has_changes:
                preserved_branches.add(winner.branch)
                preserved_branch = winner.branch
                apply_message = f"{apply_message} (preserved winning branch: {winner.branch})"

        ok = winner is not None and (applied if apply_winner else True)
        return {
            "ok": ok,
            "dry_run": False,
            "repo": str(repo_dir),
            "base_head": base_head,
            "models": chosen_models,
            "critic_model": chosen_critic,
            "critic_invoked": critic_invoked,
            "critic_reasoning": critic_reasoning,
            "winner": winner.candidate_id if winner else None,
            "winner_model": winner.model if winner else None,
            "applied": applied,
            "apply_message": apply_message,
            "preserved_branch": preserved_branch,
            "candidates": [asdict(c) for c in candidates],
        }
    finally:
        if not keep_worktrees:
            cleanup_worktrees(repo_dir, created_worktrees, base_tmp, preserve_branches=preserved_branches)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="zenith-race",
        description="Best-of-N parallel git worktree patch tournament + cross-model adversarial critic.",
    )
    parser.add_argument("--dir", required=True, help="Target git repository directory")
    parser.add_argument("--prompt", required=True, help="Bug/task description for workers")
    parser.add_argument("--verify", required=True, help="Deterministic test/verification command")
    parser.add_argument("--models", help="Comma-separated list of provider/model candidates")
    parser.add_argument("--critic", help="Cross-model adversarial critic (provider/model)")
    parser.add_argument("--apply", action="store_true", help="Rebase winning branch cleanly onto HEAD")
    parser.add_argument("--keep-worktrees", action="store_true", help="Keep temporary worktrees after exit")
    parser.add_argument("--dry-run", action="store_true", help="Print tournament plan without executing")
    parser.add_argument("--allow-noop", action="store_true", help="Allow a passing candidate with zero file changes to win")
    parser.add_argument("--timeout", type=int, default=600, help="Per-worker/verify timeout in seconds")
    parser.add_argument("--json", action="store_true", help="Emit machine-readable JSON output")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    models_list = (
        list(dict.fromkeys(m.strip() for m in args.models.split(",") if m.strip()))
        if args.models
        else None
    )

    try:
        result = run_race(
            repo_dir=Path(args.dir),
            prompt=args.prompt,
            verify_cmd=args.verify,
            models=models_list,
            critic_model=args.critic,
            critic_explicit=bool(args.critic),
            apply_winner=args.apply,
            keep_worktrees=args.keep_worktrees,
            dry_run=args.dry_run,
            allow_noop=args.allow_noop,
            timeout=args.timeout,
        )
    except (OSError, subprocess.SubprocessError, RuntimeError, ValueError) as exc:
        print(f"[zenith-race] error: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        if result["dry_run"]:
            print(f"[zenith-race] Dry-run plan for {result['repo']} (HEAD {result['base_head']}):")
            print(f"  Models: {', '.join(result['models'])}")
            print(f"  Critic: {result['critic_model']}")
            print(f"  Verify: {result['verify_cmd']}")
        else:
            cands = [CandidateResult(**c) for c in result["candidates"]]
            print(format_leaderboard(cands, result["winner"]))
            if result["winner"]:
                print(f"\nWinner: {result['winner']} ({result['winner_model']})")
                if result["critic_reasoning"]:
                    print(f"Critic: {result['critic_reasoning']}")
                if result["apply_message"]:
                    print(f"Apply:  {result['apply_message']}")
            else:
                if result.get("critic_reasoning"):
                    print(f"\n{result['critic_reasoning']}")
                else:
                    print("\nNo candidate passed deterministic verification.")

    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
