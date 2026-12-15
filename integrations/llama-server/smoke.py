"""Bounded, read-only model smoke; exits nonzero on any unmet assertion."""

import argparse
import json
import math
import os
import time
import urllib.error
import urllib.request
from itertools import pairwise
from pathlib import Path


def request(port, path, body=None, timeout=120):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}",
        data=data,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return json.load(response)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def running_27b():
    for process in Path("/proc").iterdir():
        if not process.name.isdecimal():
            continue
        try:
            argv = (process / "cmdline").read_bytes().split(b"\0")
        except (FileNotFoundError, ProcessLookupError):
            continue
        if not argv or os.path.basename(argv[0]) != b"llama-server":
            continue
        pairs = set(pairwise(argv))
        if (b"--alias", b"qwen3.8-27b") in pairs and (b"--port", b"8081") in pairs:
            return True
    return False


def wait_27b_startup(timeout):
    started = time.monotonic()
    deadline = started + timeout
    health_error = None
    alive = False
    log_available = False
    while True:
        try:
            if request(8081, "/health", timeout=2).get("status") == "ok":
                alive = running_27b()
                if alive:
                    log_available = Path("/tmp/frost-27b.log").is_file()
                    health_error = None
                    status, code = "healthy", 0
                    break
                health_error = "health is ok but the expected 27B process is absent"
            else:
                health_error = "health status is not ok"
        except (urllib.error.URLError, TimeoutError) as error:
            health_error = str(error)
        try:
            with Path("/tmp/frost-27b.log").open("rb") as log:
                log.seek(0, 2)
                log.seek(max(0, log.tell() - 65536))
                tail = log.read().decode("utf-8", errors="replace")
            log_available = True
        except FileNotFoundError:
            tail = ""
            log_available = False
        alive = running_27b()
        # Only the 27B stderr plus its observed exit authorizes an OOM retry.
        if not alive and "cudaMalloc failed: out of memory" in tail:
            status, code = "oom", 42
            break
        if not alive and "exiting due to model loading error" in tail:
            status, code = "failed", 43
            break
        if time.monotonic() >= deadline:
            status, code = "deadline", 44
            break
        time.sleep(min(1, max(0, deadline - time.monotonic())))
    print(json.dumps({"model": "qwen3.8-27b", "status": status,
                      "elapsed_seconds": round(time.monotonic() - started, 3),
                      "process_running": alive,
                      "log_available": log_available, "health_error": health_error,
                      "oom_marker": "cudaMalloc failed: out of memory" if code == 42 else None}),
          flush=True)
    return code


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--health-only", action="store_true")
    mode.add_argument("--wait-27b-startup", type=int, metavar="SECONDS")
    args = parser.parse_args()
    if args.wait_27b_startup is not None:
        if not 1 <= args.wait_27b_startup <= 120:
            parser.error("--wait-27b-startup must be between 1 and 120 seconds")
        return wait_27b_startup(args.wait_27b_startup)
    voice_model = os.environ.get("FROST_VOICE_MODEL_ID", "qwen3-4b-instruct-2507")
    require(voice_model in ("qwen3-4b-instruct-2507", "qwen3-8b"),
            "Unsupported FROST_VOICE_MODEL_ID")
    for port in (8081, 8082, 8083):
        require(request(port, "/health", timeout=2).get("status") == "ok",
                f"{port}: health is not ok")
    if args.health_only:
        return

    for port, model in ((8081, "qwen3.8-27b"),
                        (8082, voice_model),
                        (8083, "nomic-embed")):
        models = request(port, "/v1/models")
        require(any(item["id"] == model for item in models["data"]),
                f"{port}: served model alias mismatch")
        if port == 8083:
            result = request(port, "/v1/embeddings", {
                "model": model, "input": "search_document: Frost runtime smoke",
            })
            vector = result["data"][0]["embedding"]
            require(len(vector) > 0 and all(math.isfinite(x) for x in vector)
                    and any(x != 0 for x in vector), "Embedding is empty or invalid")
            print(json.dumps({"model": model, "dimensions": len(vector)}))
        else:
            result = request(port, "/v1/chat/completions", {
                "model": model,
                "messages": [{"role": "user", "content": "Reply with the word ready."}],
                "max_tokens": 64, "temperature": 0,
                "chat_template_kwargs": {"enable_thinking": False},
            })
            require(bool(result["choices"][0]["message"].get("content", "").strip()),
                    f"{model}: empty completion")
            print(json.dumps({"model": model, "completion": "nonempty"}))

    # A unique, long system prefix makes the cold/warm comparison meaningful.
    prefix = f"Runtime smoke {time.time_ns()}. " + (
        "You are a concise assistant. Preserve the supplied context. " * 256)
    prompt = request(8081, "/apply-template", {
        "messages": [{"role": "system", "content": prefix},
                     {"role": "user", "content": "Say ready."}],
        "chat_template_kwargs": {"enable_thinking": False},
    })["prompt"]
    require(isinstance(prompt, str) and bool(prompt), "Empty native chat template")
    samples = []
    for _ in range(2):
        started = time.monotonic()
        result = request(8081, "/completion", {
            "prompt": prompt, "n_predict": 1, "temperature": 0,
            "cache_prompt": True, "id_slot": 0,
        })
        require(bool(result.get("content")), "Cache smoke produced no completion")
        timings = result["timings"]
        samples.append({"elapsed_ms": (time.monotonic() - started) * 1000,
                        "prompt_ms": timings["prompt_ms"],
                        "prompt_n": timings["prompt_n"],
                        "tokens_cached": result["tokens_cached"]})
    print(json.dumps({"prefix_cache": samples}))
    cold, warm = samples
    require(cold["prompt_n"] > 256, "Cold control did not evaluate a long prefix")
    require(warm["tokens_cached"] > 256 and warm["prompt_n"] < cold["prompt_n"],
            "Second request did not reuse the system prefix")
    require(warm["elapsed_ms"] < cold["elapsed_ms"] * 0.8,
            "Second request was not clearly faster (required >20% reduction)")


if __name__ == "__main__":
    raise SystemExit(main())
