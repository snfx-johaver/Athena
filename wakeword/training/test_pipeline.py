#!/usr/bin/env python3
"""
Frost Wake Word — Pipeline logic tests

Covers the two pieces of the training pipeline that decide what the model
learns and what its numbers mean:

    preprocess.window_labels   which windows of a clip are the wake word
    evaluate.simulate_runtime  when the browser would actually fire

Both were wrong before, and both are wrong in ways that do not announce
themselves -- the old labelling produced a model that had learned silence, and
the old evaluation reported near-perfect accuracy for it. Nothing here needs
torch, librosa or a GPU, so it can be run anywhere:

    python test_pipeline.py

Training itself still needs the full requirements.txt.
"""

import os
import sys
import types

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# preprocess imports librosa and onnxruntime at module scope, and evaluate
# imports onnxruntime. Neither is needed for the logic under test, and
# requiring a 200MB install to check a boundary condition would mean these
# tests never get run.
if "librosa" not in sys.modules:
    _librosa = types.ModuleType("librosa")
    _librosa.effects = types.SimpleNamespace(split=lambda *a, **k: np.array([[0, 0]]))
    _librosa.load = lambda *a, **k: (np.zeros(16000, dtype=np.float32), 16000)
    sys.modules["librosa"] = _librosa

if "onnxruntime" not in sys.modules:
    sys.modules["onnxruntime"] = types.ModuleType("onnxruntime")

import preprocess  # noqa: E402
import evaluate  # noqa: E402

FAILURES = []
CHECKS = 0


def check(name, condition, detail=""):
    global CHECKS
    CHECKS += 1
    if condition:
        print(f"  ok   {name}")
    else:
        print(f"  FAIL {name} {detail}")
        FAILURES.append(name)


def with_speech_end(seconds):
    """Force the silence detector to report a given end-of-speech time."""
    end_sample = int(seconds * preprocess.SAMPLE_RATE)
    preprocess.librosa.effects.split = lambda *a, **k: np.array([[0, end_sample]])


def test_window_labels():
    print("\nwindow_labels")
    hop = preprocess.EMBEDDING_HOP_S
    n_context = 16

    # A negative clip has no wake word anywhere in it.
    labels = preprocess.window_labels(np.zeros(16000), 40, n_context, clip_label=0)
    check("negative clip is entirely negative", set(labels) == {0}, f"got {set(labels)}")
    check("negative clip window count", len(labels) == 40 - n_context + 1, f"got {len(labels)}")

    # A positive clip: speech ends at 2.0s, so the window whose right edge sits
    # at 2.0s is the wake word. Window i ends at (i + 16) * 0.08s.
    with_speech_end(2.0)
    n_embeddings = 60
    labels = preprocess.window_labels(np.zeros(32000), n_embeddings, n_context, clip_label=1)

    aligned = int(round(2.0 / hop)) - n_context
    check("window aligned with end of speech is positive",
          labels[aligned] == 1, f"got {labels[aligned]} at index {aligned}")

    # The old bug: everything in a positive clip was labelled 1, including the
    # windows that are entirely leading silence. Those are the most useful
    # negatives in the whole corpus -- same voice, same room, no wake word.
    check("leading silence is negative, not positive",
          labels[0] == 0, f"got {labels[0]}")
    check("some windows are negative in a positive clip",
          0 in labels, "every window was positive, which is the old bug")

    # Windows part-way through the phrase are neither, and guessing at them is
    # what produced a model that fired on the first syllable.
    check("part-way windows are excluded rather than guessed",
          -1 in labels, "no window was marked ambiguous")

    # The far tail, well after the word finished, is background again.
    check("long tail after the word is negative",
          labels[-1] == 0, f"got {labels[-1]}")

    # Ordering: negatives, then ambiguous, then positive, then negatives again.
    positives = [i for i, v in enumerate(labels) if v == 1]
    check("positives are contiguous",
          positives == list(range(positives[0], positives[-1] + 1)),
          f"got {positives}")
    check("positives sit before the end of the clip",
          positives[-1] < len(labels) - 1, f"last positive at {positives[-1]}")

    # A positive clip with no detectable speech is dropped entirely rather than
    # trained on.
    preprocess.librosa.effects.split = lambda *a, **k: np.array([]).reshape(0, 2)
    labels = preprocess.window_labels(np.zeros(16000), 40, n_context, clip_label=1)
    check("silent positive clip is dropped, not trusted",
          set(labels) == {-1}, f"got {set(labels)}")

    # Clips too short to yield a window produce nothing rather than crashing.
    with_speech_end(0.5)
    labels = preprocess.window_labels(np.zeros(8000), 4, n_context, clip_label=1)
    check("clip shorter than the context window yields no labels",
          labels == [], f"got {labels}")


def test_simulate_runtime():
    print("\nsimulate_runtime")
    hop = preprocess.EMBEDDING_HOP_S

    # One high score is not a detection. The runtime requires three in a row,
    # so evaluating on single windows would over-report false accepts.
    scores = np.array([0.0, 0.99, 0.0, 0.99, 0.0])
    fired = evaluate.simulate_runtime(scores, 0.85, 3, 2000)
    check("a single high window does not fire", fired == [], f"got {fired}")

    scores = np.array([0.0, 0.99, 0.99, 0.0])
    check("two consecutive is still not enough",
          evaluate.simulate_runtime(scores, 0.85, 3, 2000) == [], "fired early")

    scores = np.array([0.0, 0.99, 0.99, 0.99, 0.0])
    fired = evaluate.simulate_runtime(scores, 0.85, 3, 2000)
    check("three consecutive fires", fired == [3], f"got {fired}")

    # A dip resets the run, exactly as the runtime's counter does.
    scores = np.array([0.99, 0.99, 0.0, 0.99, 0.99, 0.0])
    check("a dip below threshold resets the run",
          evaluate.simulate_runtime(scores, 0.85, 3, 2000) == [], "fired anyway")

    # Cooldown: sustained high scores must not read as a burst of detections,
    # or a single long false accept would count many times over.
    scores = np.full(60, 0.99)
    fired = evaluate.simulate_runtime(scores, 0.85, 3, 2000)
    cooldown_windows = 2000 / 1000.0 / hop
    check("sustained high scores fire once per cooldown",
          len(fired) == 1 + int((59 - fired[0]) // cooldown_windows),
          f"got {len(fired)} detections at {fired}")
    check("detections respect the cooldown gap",
          all(b - a >= cooldown_windows for a, b in zip(fired, fired[1:])),
          f"got {fired}")

    # Threshold is honoured, which is the whole point of the sweep.
    scores = np.array([0.9, 0.9, 0.9])
    check("scores below threshold do not fire",
          evaluate.simulate_runtime(scores, 0.95, 3, 2000) == [], "fired below threshold")
    check("scores above threshold do fire",
          evaluate.simulate_runtime(scores, 0.85, 3, 2000) == [2], "did not fire")

    # Exactly at the threshold counts, matching the runtime's >= comparison.
    scores = np.array([0.85, 0.85, 0.85])
    check("a score exactly at the threshold counts",
          evaluate.simulate_runtime(scores, 0.85, 3, 2000) == [2], "did not fire")

    check("empty input is handled",
          evaluate.simulate_runtime(np.array([]), 0.85, 3, 2000) == [], "not empty")


def test_evaluate_metrics():
    print("\nevaluate")

    # Two positive clips, one detectable; one minute of negative audio with a
    # single false accept in it.
    high = np.full(10, 0.99)
    low = np.full(10, 0.10)
    positive = [("a.wav", 1.0, high), ("b.wav", 1.0, low)]
    negative = [("n.wav", 60.0, np.concatenate([low, high, low]))]

    r = evaluate.evaluate(positive, negative, 0.85)
    check("per-clip recall counts clips, not windows",
          r["recall"] == 0.5, f"got {r['recall']}")
    check("clips_detected is the numerator", r["clips_detected"] == 1, f"got {r['clips_detected']}")
    check("false accepts counted", r["false_accepts"] == 1, f"got {r['false_accepts']}")
    check("false accepts per hour extrapolated from duration",
          abs(r["false_accepts_per_hour"] - 60.0) < 0.001,
          f"got {r['false_accepts_per_hour']}")

    # A clean model on the same corpus.
    r = evaluate.evaluate(positive, [("n.wav", 60.0, low)], 0.85)
    check("no false accepts reads as zero per hour",
          r["false_accepts_per_hour"] == 0.0, f"got {r['false_accepts_per_hour']}")

    # No negative audio at all must not divide by zero and must not read as
    # "perfect".
    r = evaluate.evaluate(positive, [], 0.85)
    check("no negative audio reports nan, not zero",
          np.isnan(r["false_accepts_per_hour"]), f"got {r['false_accepts_per_hour']}")


def test_thresholds_are_shared():
    print("\nconsistency with the runtime")

    check("evaluate defaults to the runtime threshold",
          evaluate.DEFAULT_THRESHOLD == 0.85, f"got {evaluate.DEFAULT_THRESHOLD}")
    check("evaluate defaults to the runtime consecutive requirement",
          evaluate.DEFAULT_CONSECUTIVE_REQUIRED == 3,
          f"got {evaluate.DEFAULT_CONSECUTIVE_REQUIRED}")
    check("evaluate defaults to the runtime cooldown",
          evaluate.DEFAULT_COOLDOWN_MS == 2000, f"got {evaluate.DEFAULT_COOLDOWN_MS}")
    check("the sweep includes the shipped threshold",
          0.85 in evaluate.THRESHOLD_SWEEP, f"got {evaluate.THRESHOLD_SWEEP}")
    check("embedding hop matches the 80ms chunk",
          abs(preprocess.EMBEDDING_HOP_S - 0.08) < 1e-9,
          f"got {preprocess.EMBEDDING_HOP_S}")


def main():
    print("=== wake word pipeline tests ===")
    test_window_labels()
    test_simulate_runtime()
    test_evaluate_metrics()
    test_thresholds_are_shared()

    print(f"\npassed {CHECKS - len(FAILURES)}   failed {len(FAILURES)}")
    if FAILURES:
        for name in FAILURES:
            print(f"  - {name}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
