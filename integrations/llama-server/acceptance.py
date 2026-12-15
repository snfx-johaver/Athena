"""All-checks model acceptance, supplied over stdin to the pinned runtime."""

import json
import math
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, "/opt/frost")
from smoke import request, require


def main():
    results = []

    def check(name, run):
        started = time.monotonic()
        try:
            details = run()
        except (OSError, ValueError, TypeError, LookupError, RuntimeError, ArithmeticError) as error:
            row = {"check": name, "status": "fail", "error": str(error)}
            details = None
        else:
            row = {"check": name, "status": "pass", "details": details}
        row["elapsed_seconds"] = round(time.monotonic() - started, 3)
        results.append(row)
        print(json.dumps(row), flush=True)
        return details

    def health(port):
        result = request(port, "/health", timeout=2)
        require(result.get("status") == "ok", f"{port}: health is not ok")
        return result

    def model(port, expected):
        ids = [item["id"] for item in request(port, "/v1/models", timeout=3)["data"]]
        require(expected in ids, f"{port}: expected model alias {expected} missing")
        return {"expected": expected, "ids": ids}

    def completion(port, expected):
        result = request(port, "/v1/chat/completions", {
            "model": expected,
            "messages": [{"role": "user", "content": "Reply with the word ready."}],
            "max_tokens": 64, "temperature": 0,
            "chat_template_kwargs": {"enable_thinking": False},
        }, timeout=8)
        require(bool(result["choices"][0]["message"].get("content", "").strip()),
                f"{expected}: empty completion")
        return {"model": expected, "completion": "nonempty"}

    def embedding():
        result = request(8083, "/v1/embeddings", {
            "model": "nomic-embed", "input": "search_document: Frost runtime smoke",
        }, timeout=8)
        vector = result["data"][0]["embedding"]
        require(len(vector) > 0 and all(math.isfinite(x) for x in vector)
                and any(x != 0 for x in vector), "Embedding is empty or invalid")
        return {"dimensions": len(vector)}

    def kv(role):
        lines = []
        for suffix in ("", ".1"):
            path = Path(f"/tmp/frost-{role}.log{suffix}")
            if path.is_file():
                lines.extend(line for line in path.read_text().splitlines()
                             if "llama_kv_cache:" in line)
        require(any("KV buffer size =" in line for line in lines),
                f"{role}: native llama_kv_cache allocation lines missing")
        return {"lines": lines[:8]}

    voice = os.environ.get("FROST_VOICE_MODEL_ID", "qwen3-4b-instruct-2507")
    for port, expected in ((8081, "qwen3.8-27b"),
                           (8082, "qwen3-4b-instruct-2507"),
                           (8083, "nomic-embed")):
        check(f"health.{port}", lambda port=port: health(port))
        check(f"model.{port}", lambda port=port, expected=expected: model(port, expected))
    check("completion.27b", lambda: completion(8081, "qwen3.8-27b"))
    check("completion.voice", lambda: completion(8082, voice))
    check("embedding", embedding)

    def template():
        prefix = f"Runtime smoke {time.time_ns()}. " + (
            "You are a concise assistant. Preserve the supplied context. " * 256)
        prompt = request(8081, "/apply-template", {
            "messages": [{"role": "system", "content": prefix},
                         {"role": "user", "content": "Say ready."}],
            "chat_template_kwargs": {"enable_thinking": False},
        }, timeout=5)["prompt"]
        require(isinstance(prompt, str) and bool(prompt), "Empty native chat template")
        return {"prompt": prompt}

    rendered = check("prefix.template", template)

    def sample(timeout):
        require(rendered is not None, "Dependency failed: prefix.template")
        started = time.monotonic()
        result = request(8081, "/completion", {
            "prompt": rendered["prompt"], "n_predict": 1, "temperature": 0,
            "cache_prompt": True, "id_slot": 0,
        }, timeout=timeout)
        require(bool(result.get("content")), "Cache smoke produced no completion")
        timings = result["timings"]
        return {"elapsed_ms": (time.monotonic() - started) * 1000,
                "prompt_ms": timings["prompt_ms"], "prompt_n": timings["prompt_n"],
                "tokens_cached": result["tokens_cached"]}

    cold = check("prefix.cold", lambda: sample(15))
    warm = check("prefix.warm", lambda: sample(10))

    def control(kind):
        require(cold is not None and warm is not None,
                "Dependency failed: prefix.cold or prefix.warm")
        if kind == "cold_control":
            require(cold["prompt_n"] > 256, "Cold control did not evaluate a long prefix")
        elif kind == "reuse":
            require(warm["tokens_cached"] > 256 and warm["prompt_n"] < cold["prompt_n"],
                    "Second request did not reuse the system prefix")
        else:
            require(warm["elapsed_ms"] < cold["elapsed_ms"] * 0.8,
                    "Second request was not clearly faster (required >20% reduction)")
        return {"cold": cold, "warm": warm}

    for kind in ("cold_control", "reuse", "speedup"):
        check(f"prefix.{kind}", lambda kind=kind: control(kind))
    check("kv.27b", lambda: kv("27b"))
    check("kv.voice", lambda: kv("voice"))
    failed = sum(row["status"] == "fail" for row in results)
    print(json.dumps({"summary": {"total": len(results), "failed": failed,
                                 "passed": len(results) - failed}}), flush=True)
    return int(failed != 0)


if __name__ == "__main__":
    raise SystemExit(main())
