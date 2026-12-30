#!/usr/bin/env python3
import importlib.machinery
import importlib.util
import os
import sys

AGY_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agy")

loader = importlib.machinery.SourceFileLoader("vtm_agy_wrapper", AGY_PATH)
spec = importlib.util.spec_from_loader(loader.name, loader)
agy = importlib.util.module_from_spec(spec)
loader.exec_module(agy)


def test_429_ladder_and_trip():
    now = 1_800_000_000
    info = {}

    cb1 = agy.compute_circuit_breaker(info, now, kind="429")
    assert cb1["hits"] == 1
    assert cb1["cooldown_sec"] == 45
    assert cb1["tripped"] is False
    assert cb1["circuit_open_until"] == 0

    info = {"recent_429_ts": cb1["timestamps"]}
    cb2 = agy.compute_circuit_breaker(info, now + 30, kind="429")
    assert cb2["hits"] == 2
    assert cb2["cooldown_sec"] == 180
    assert cb2["tripped"] is False
    assert cb2["circuit_open_until"] == 0

    info = {"recent_429_ts": cb2["timestamps"]}
    cb3 = agy.compute_circuit_breaker(info, now + 60, kind="429")
    assert cb3["hits"] == 3
    assert cb3["cooldown_sec"] == 900
    assert cb3["tripped"] is True
    assert cb3["circuit_open_until"] == (now + 60 + 900)
    print("PASS 1: 429 burst ladder (45s -> 180s -> 900s circuit open)")


def test_sliding_window_prunes_old():
    now = 1_800_000_000
    info = {"recent_429_ts": [now - 900, now - 700]}
    cb = agy.compute_circuit_breaker(info, now, kind="429")
    assert cb["hits"] == 1
    assert cb["cooldown_sec"] == 45
    assert cb["tripped"] is False
    assert cb["timestamps"] == [now]
    print("PASS 2: 10-minute sliding window prunes old 429 timestamps")


def test_5xx_threshold():
    now = 1_800_000_000
    cb1 = agy.compute_circuit_breaker({}, now, kind="5xx")
    assert cb1["hits"] == 1 and cb1["tripped"] is False

    cb2 = agy.compute_circuit_breaker({"recent_5xx_ts": cb1["timestamps"]}, now + 20, kind="5xx")
    assert cb2["hits"] == 2 and cb2["tripped"] is False

    cb3 = agy.compute_circuit_breaker({"recent_5xx_ts": cb2["timestamps"]}, now + 40, kind="5xx")
    assert cb3["hits"] == 3 and cb3["tripped"] is True
    assert cb3["cooldown_sec"] == 120
    assert cb3["circuit_open_until"] == (now + 40 + 120)
    print("PASS 3: 5xx threshold opens circuit for 120s on 3rd hit")


def test_is_slot_bucket_ready_respects_circuit():
    now = 1_800_000_000
    assert agy.is_slot_bucket_ready({"circuit_open_until": now + 100}, "gemini", now=now) is False
    assert agy.is_slot_bucket_ready({"circuit_open_until": now - 1}, "gemini", now=now) is True
    assert agy.is_slot_bucket_ready({"circuit_open_until": 0}, "gemini", now=now) is True
    print("PASS 4: is_slot_bucket_ready blocks open circuit and allows expired")


def test_turn1_current_state_and_blast_radius():
    import json, shutil, tempfile
    tmp = tempfile.mkdtemp(prefix="vtm-agy-enrich-")
    prev_cwd = os.getcwd()
    try:
        mem = os.path.join(tmp, ".vibecodetm-memory")
        os.makedirs(mem, exist_ok=True)
        with open(os.path.join(mem, "CURRENT_STATE.md"), "w", encoding="utf-8") as f:
            f.write("# Demo\nSTACK_MARKER_FASTIFY\n")
        with open(os.path.join(mem, "IMPORTED_BY.md"), "w", encoding="utf-8") as f:
            f.write("| `backend/src/deals.service.ts` | 3 | `a.ts`, `b.ts`, `c.ts` |\n")
        with open(os.path.join(mem, "FILE_HISTORY.md"), "w", encoding="utf-8") as f:
            f.write("| `backend/src/deals.service.ts` | 4 | `1111aaaa` Fix |\n")
        os.chdir(tmp)
        payload = json.dumps({"type": "USER_INPUT", "content": "Поправь баг в deals.service.ts срочно"}, ensure_ascii=False)
        out1 = json.loads(agy.enrich_user_prompt_if_needed(payload, is_first_turn=True))
        assert "STACK_MARKER_FASTIFY" in out1["content"]
        assert "Blast Radius" in out1["content"]
        assert "3 импортёров" in out1["content"]
        assert "vtm-impact" in out1["content"]

        out2 = json.loads(agy.enrich_user_prompt_if_needed(payload, is_first_turn=False))
        assert "STACK_MARKER_FASTIFY" not in out2["content"]
        assert "Blast Radius" in out2["content"]
        print("PASS 5: Turn-1 CURRENT_STATE injected once + Blast Radius on matching files")
    finally:
        os.chdir(prev_cwd)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    test_429_ladder_and_trip()
    test_sliding_window_prunes_old()
    test_5xx_threshold()
    test_is_slot_bucket_ready_respects_circuit()
    test_turn1_current_state_and_blast_radius()
    print("\nALL 5 AGY TESTS PASSED")
