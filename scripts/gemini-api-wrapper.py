#!/usr/bin/env python3
"""Stateless key-pool rotator wrapper around gemini-api.bin for VibeCodeTM."""
import fcntl
import json
import os
import subprocess
import sys
import tempfile
import time

REAL_BIN = os.environ.get("VTM_GEMINI_REAL_BIN", "/opt/vibecodetm-engines/bin/gemini-api.bin")
POOL_FILE = os.environ.get("VTM_GEMINI_POOL_FILE", "/home/vibecodetm/.config/gemini-api/keys_pool.json")
LOCK_FILE = os.path.join(os.path.dirname(POOL_FILE), ".keys_pool.lock")

PASSTHROUGH_FLAGS = {"--dry-run", "--help", "-h", "--usage", "--schema", "--api-key", "--access-token"}
PASSTHROUGH_SUBCMDS = {"version", "configure", "auth", "install-skill", "explore"}

QUOTA_PATTERNS = (
    "429",
    "resource_exhausted",
    "quota",
    "rate limit",
    "too many requests",
)
BILLING_PATTERNS = (
    "402",
    "payment_required",
    "prepayment credits",
)
AUTH_PATTERNS = (
    "api_key_invalid",
    "api key not valid",
    "permission_denied",
    "unauthenticated",
    "invalid api key",
    "deleted or disabled",
    "401",
    "403",
)


def should_passthrough(args):
    if not args:
        return True
    if any(a in PASSTHROUGH_FLAGS or a.startswith("--api-key=") or a.startswith("--access-token=") for a in args):
        return True
    if args[0] in PASSTHROUGH_SUBCMDS:
        return True
    if args == ["models"]:
        return True
    if os.environ.get("GEMINI_API_KEY", "").strip() or os.environ.get("GEMINI_ACCESS_TOKEN", "").strip():
        return True
    return False


def read_pool_locked(pool_path):
    if not os.path.exists(pool_path):
        return None
    try:
        with open(pool_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict) and isinstance(data.get("keys"), list):
            return data
    except Exception:
        return None
    return None


def write_pool_atomic(pool_path, data):
    parent = os.path.dirname(pool_path)
    os.makedirs(parent, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".keys_pool.", dir=parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, pool_path)
    except Exception:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def build_candidates(pool, now):
    keys = pool.get("keys", [])
    enabled = [(i, item) for i, item in enumerate(keys) if item.get("enabled", True) and str(item.get("key", "")).strip()]
    if not enabled:
        return []

    strategy = pool.get("strategy", "round_robin")
    n = len(keys)
    start_idx = int(pool.get("activeIndex") or 0) % n if (strategy == "round_robin" and n > 0) else 0

    ordered = []
    for offset in range(n):
        idx = (start_idx + offset) % n
        item = keys[idx]
        if item.get("enabled", True) and str(item.get("key", "")).strip():
            ordered.append((idx, item))

    ready = [(idx, item) for idx, item in ordered if float(item.get("cooldownUntil") or 0) <= now]
    if ready:
        return ready[:20]

    # All enabled keys are cooling down; try the ones closest to recovery.
    cooling = sorted(ordered, key=lambda pair: float(pair[1].get("cooldownUntil") or 0))
    return cooling[:2]


def wants_stdin(args):
    return any(a == "--stdin" or a == "@-" or a.endswith("=@-") or a == "--body=-" for a in args)


def short_error(stderr_bytes, stdout_bytes):
    raw = (stderr_bytes or stdout_bytes or b"").decode("utf-8", "ignore").strip()
    if not raw:
        return "Unknown error"
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    for ln in lines:
        if ln.startswith("Error (") or ln.startswith("HTTP status:"):
            return ln[:220]
    msg = lines[-1] if lines else raw
    return msg[:220]


def update_pool_entry(pool_path, lock_path, idx, ok, strategy, err_msg="", cooldown_sec=0):
    os.makedirs(os.path.dirname(pool_path), exist_ok=True)
    with open(lock_path, "w") as lf:
        fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
        try:
            pool = read_pool_locked(pool_path)
            if not pool or idx < 0 or idx >= len(pool.get("keys", [])):
                return
            now = int(time.time())
            entry = pool["keys"][idx]
            entry["lastUsedAt"] = now
            if ok:
                entry["successCount"] = int(entry.get("successCount") or 0) + 1
                entry["lastError"] = ""
                entry["cooldownUntil"] = 0
                if strategy == "round_robin" and len(pool["keys"]) > 0:
                    pool["activeIndex"] = (idx + 1) % len(pool["keys"])
            else:
                entry["errorCount"] = int(entry.get("errorCount") or 0) + 1
                entry["lastError"] = err_msg
                if cooldown_sec > 0:
                    entry["cooldownUntil"] = now + cooldown_sec
            write_pool_atomic(pool_path, pool)
        finally:
            fcntl.flock(lf.fileno(), fcntl.LOCK_UN)


def main():
    args = sys.argv[1:]
    if not os.path.exists(REAL_BIN):
        sys.stderr.write(f"gemini-api binary not found at {REAL_BIN}\n")
        sys.exit(1)

    if should_passthrough(args):
        os.execv(REAL_BIN, [REAL_BIN] + args)

    os.makedirs(os.path.dirname(POOL_FILE), exist_ok=True)
    with open(LOCK_FILE, "w") as lf:
        fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
        try:
            pool = read_pool_locked(POOL_FILE)
            now = int(time.time())
            candidates = build_candidates(pool, now) if pool else []
            strategy = (pool or {}).get("strategy", "round_robin")
        finally:
            fcntl.flock(lf.fileno(), fcntl.LOCK_UN)

    if not candidates:
        os.execv(REAL_BIN, [REAL_BIN] + args)

    if args[0] == "whoami":
        _, cand = candidates[0]
        env = os.environ.copy()
        env["GEMINI_API_KEY"] = str(cand["key"]).strip()
        env["GEMINI_NO_KEYRING"] = "1"
        os.execve(REAL_BIN, [REAL_BIN] + args, env)

    stdin_bytes = None
    if wants_stdin(args) and not sys.stdin.isatty():
        stdin_bytes = sys.stdin.buffer.read()

    last_res = None
    for idx, cand in candidates:
        env = os.environ.copy()
        env["GEMINI_API_KEY"] = str(cand["key"]).strip()
        env["GEMINI_NO_KEYRING"] = "1"
        run_kwargs = dict(
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        if stdin_bytes is not None:
            run_kwargs["input"] = stdin_bytes
        else:
            run_kwargs["stdin"] = subprocess.DEVNULL
        res = subprocess.run([REAL_BIN] + args, **run_kwargs)
        last_res = res

        if res.returncode == 0:
            update_pool_entry(POOL_FILE, LOCK_FILE, idx, ok=True, strategy=strategy)
            if res.stdout:
                sys.stdout.buffer.write(res.stdout)
                sys.stdout.buffer.flush()
            if res.stderr:
                sys.stderr.buffer.write(res.stderr)
                sys.stderr.buffer.flush()
            sys.exit(0)

        combined = (res.stderr + b"\n" + res.stdout).decode("utf-8", "ignore").lower()
        is_billing = any(p in combined for p in BILLING_PATTERNS)
        is_quota = any(p in combined for p in QUOTA_PATTERNS)
        is_auth = res.returncode == 3 or any(p in combined for p in AUTH_PATTERNS)

        if is_billing:
            update_pool_entry(
                POOL_FILE, LOCK_FILE, idx, ok=False, strategy=strategy,
                err_msg=short_error(res.stderr, res.stdout), cooldown_sec=1800
            )
            continue
        if is_quota:
            cd = 15 if "limit: 0" in combined else 120
            update_pool_entry(
                POOL_FILE, LOCK_FILE, idx, ok=False, strategy=strategy,
                err_msg=short_error(res.stderr, res.stdout), cooldown_sec=cd
            )
            continue
        if is_auth:
            update_pool_entry(
                POOL_FILE, LOCK_FILE, idx, ok=False, strategy=strategy,
                err_msg=short_error(res.stderr, res.stdout), cooldown_sec=3600
            )
            continue

        # Validation/usage or non-key error: do not penalize key or retry blindly.
        if res.stdout:
            sys.stdout.buffer.write(res.stdout)
            sys.stdout.buffer.flush()
        if res.stderr:
            sys.stderr.buffer.write(res.stderr)
            sys.stderr.buffer.flush()
        sys.exit(res.returncode)

    if last_res is not None:
        if last_res.stdout:
            sys.stdout.buffer.write(last_res.stdout)
            sys.stdout.buffer.flush()
        if last_res.stderr:
            sys.stderr.buffer.write(last_res.stderr)
            sys.stderr.buffer.flush()
        sys.exit(last_res.returncode)
    sys.exit(1)


if __name__ == "__main__":
    main()
