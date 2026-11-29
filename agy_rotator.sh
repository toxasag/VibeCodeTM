#!/usr/bin/env python3
import sys
import os
import subprocess
import json
import glob
import time

REAL_BIN = "/opt/vibecodetm-engines/bin/agy.bin"
ACTIVE_TOKEN = "/home/vibecodetm/.gemini/antigravity-cli/antigravity-oauth-token"
PROFILES_DIR = "/home/vibecodetm/.agy_profiles"
LOG_FILE = "/var/log/vibecodetm-agy-rotator.log"

QUOTA_ERROR_PATTERNS = [
    "RESOURCE_EXHAUSTED",
    "quota exceeded",
    "quota",
    "rate limit",
    "ratelimit",
    "429",
    "exhausted your capacity",
    "too many requests"
]

def log(msg):
    try:
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
        with open(LOG_FILE, "a") as f:
            f.write(f"[{ts}] {msg}\n")
    except Exception:
        pass

def get_slots():
    slots = []
    for p in sorted(glob.glob(os.path.join(PROFILES_DIR, "acc*/antigravity-oauth-token"))):
        slot_name = os.path.basename(os.path.dirname(p))
        slots.append((slot_name, p))
    return slots

def get_current_slot(slots):
    if not os.path.exists(ACTIVE_TOKEN):
        return 0
    try:
        active_content = open(ACTIVE_TOKEN, "r").read().strip()
        for idx, (sname, spath) in enumerate(slots):
            if open(spath, "r").read().strip() == active_content:
                return idx
    except Exception:
        pass
    return 0

def switch_to_slot(slot_name, slot_path):
    try:
        content = open(slot_path, "r").read()
        os.makedirs(os.path.dirname(ACTIVE_TOKEN), exist_ok=True)
        with open(ACTIVE_TOKEN, "w") as f:
            f.write(content)
        os.chmod(ACTIVE_TOKEN, 0o600)
        try:
            # ensure vibecodetm user ownership
            import shutil
            shutil.chown(ACTIVE_TOKEN, user="vibecodetm", group="vibecodetm")
        except Exception:
            pass
        log(f"Активный аккаунт переключен на слот: {slot_name}")
        return True
    except Exception as e:
        log(f"Ошибка переключения слота: {e}")
        return False

def is_quota_error(output):
    low = output.lower()
    return any(p.lower() in low for p in QUOTA_ERROR_PATTERNS)

def main():
    args = sys.argv[1:]
    slots = get_slots()

    # If no multi-slots configured, just exec real binary
    if len(slots) <= 1:
        os.execv(REAL_BIN, [REAL_BIN] + args)

    max_attempts = len(slots)
    current_idx = get_current_slot(slots)

    for attempt in range(max_attempts):
        cur_slot_name, cur_slot_path = slots[current_idx]
        
        # If interactive TTY mode without capturing
        if not ("--print" in args or "-p" in args):
            # In interactive mode, directly execute real bin
            os.execv(REAL_BIN, [REAL_BIN] + args)

        # Run non-interactive / print mode with quota check
        proc = subprocess.Popen(
            [REAL_BIN] + args,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True
        )
        stdout, stderr = proc.communicate()

        if proc.returncode == 0:
            if stdout: sys.stdout.write(stdout)
            if stderr: sys.stderr.write(stderr)
            sys.exit(0)

        combined = (stdout or "") + "\n" + (stderr or "")
        if is_quota_error(combined) and attempt < max_attempts - 1:
            log(f"Слот {cur_slot_name} исчерпал лимиты Google. Запуск ротации...")
            current_idx = (current_idx + 1) % len(slots)
            next_name, next_path = slots[current_idx]
            switch_to_slot(next_name, next_path)
            continue
        else:
            # Output error as is
            if stdout: sys.stdout.write(stdout)
            if stderr: sys.stderr.write(stderr)
            sys.exit(proc.returncode)

    sys.exit(1)

if __name__ == "__main__":
    main()
