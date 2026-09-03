#!/usr/bin/env python3
"""
Frost Wake Word — Evaluation

Measures the exported ONNX model the way the browser actually runs it, on a
corpus of held-out clips, and reports the two numbers a user can feel:

    per-clip recall        did it hear me when I said it?
    false accepts / hour   did it wake up when I did not?

Per-window accuracy, which is what train.py prints, is not that. A model can
score 99% per-window and still miss the wake word every time, because the
windows that matter are the handful at the end of the phrase. And a model can
look excellent on windows while producing a false accept every ten minutes,
which is the difference between a feature and an annoyance.

This runs the exported frost.onnx through the same consecutive-frame smoothing
and cooldown as WakeWordDetector.js, so the figures correspond to something.

Usage:
    python evaluate.py --model ../../public/models/wakeword/frost.onnx \\
                       --positive ../data/eval/positive \\
                       --negative ../data/eval/negative

The corpus is NOT in the repository -- it is voice recordings. Point --positive
and --negative wherever yours live. If the paths are absent this exits with a
clear message and a non-zero status rather than inventing a result.
"""

import os
import sys
import glob
import argparse

import numpy as np

try:
    import onnxruntime as ort
except ImportError:
    print("[evaluate] onnxruntime is required: pip install onnxruntime")
    sys.exit(2)

from preprocess import FeatureExtractor, SAMPLE_RATE, N_CONTEXT, EMBEDDING_HOP_S

# Mirrors WakeWordDetector.js. If these drift apart the numbers stop meaning
# anything, so they are named after the runtime options they correspond to.
DEFAULT_THRESHOLD = 0.85
DEFAULT_CONSECUTIVE_REQUIRED = 3
DEFAULT_COOLDOWN_MS = 2000

THRESHOLD_SWEEP = (0.50, 0.70, 0.80, 0.85, 0.90, 0.95)


class MissingCorpus(Exception):
    """Raised when the evaluation corpus is not where it was said to be."""


def load_clip_scores(model_path, audio_dir, extractor, n_context=N_CONTEXT):
    """
    Score every sliding window of every clip in a directory.

    Returns a list of (path, duration_seconds, scores) -- one entry per clip,
    scores being the model output for each window in time order.
    """
    import librosa

    wav_files = sorted(glob.glob(os.path.join(audio_dir, "*.wav")))
    if not wav_files:
        raise MissingCorpus(f"No WAV files in {audio_dir}")

    session = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
    input_name = session.get_inputs()[0].name
    output_name = session.get_outputs()[0].name

    results = []
    for wav_path in wav_files:
        try:
            audio, _ = librosa.load(wav_path, sr=SAMPLE_RATE, mono=True)
        except Exception as e:
            print(f"[evaluate] Skipping {wav_path}: {e}")
            continue

        duration_s = len(audio) / SAMPLE_RATE
        embeddings = extractor.extract_embeddings(audio)

        scores = []
        for i in range(len(embeddings) - n_context + 1):
            window = np.stack(embeddings[i:i + n_context])[None, :, :].astype(np.float32)
            out = session.run([output_name], {input_name: window})[0]
            scores.append(float(out.flatten()[0]))

        results.append((wav_path, duration_s, np.array(scores, dtype=np.float32)))

    return results


def simulate_runtime(scores, threshold, consecutive_required, cooldown_ms):
    """
    Replay the browser's detection logic over a sequence of window scores.

    WakeWordDetector.js does not fire on a single high score: it requires
    `consecutive_required` windows above threshold in a row, then refuses to
    fire again for `cooldown_ms`. Evaluating raw window scores without this
    would over-report false accepts and under-report the effect of the
    threshold.

    Returns a list of window indices at which a detection fired.
    """
    detections = []
    consecutive = 0
    last_detection_idx = None
    cooldown_windows = cooldown_ms / 1000.0 / EMBEDDING_HOP_S

    for i, score in enumerate(scores):
        if score < threshold:
            consecutive = 0
            continue

        consecutive += 1
        if consecutive < consecutive_required:
            continue

        if last_detection_idx is not None and (i - last_detection_idx) < cooldown_windows:
            continue

        detections.append(i)
        last_detection_idx = i
        consecutive = 0

    return detections


def evaluate(positive_clips, negative_clips, threshold,
             consecutive_required=DEFAULT_CONSECUTIVE_REQUIRED,
             cooldown_ms=DEFAULT_COOLDOWN_MS):
    """Compute per-clip recall and false accepts per hour at one threshold."""
    detected = 0
    for _, _, scores in positive_clips:
        if simulate_runtime(scores, threshold, consecutive_required, cooldown_ms):
            detected += 1

    false_accepts = 0
    negative_seconds = 0.0
    for _, duration_s, scores in negative_clips:
        false_accepts += len(simulate_runtime(scores, threshold, consecutive_required, cooldown_ms))
        negative_seconds += duration_s

    recall = detected / len(positive_clips) if positive_clips else float("nan")
    hours = negative_seconds / 3600.0
    fa_per_hour = (false_accepts / hours) if hours > 0 else float("nan")

    return {
        "threshold": threshold,
        "clips_detected": detected,
        "clips_total": len(positive_clips),
        "recall": recall,
        "false_accepts": false_accepts,
        "negative_seconds": negative_seconds,
        "false_accepts_per_hour": fa_per_hour,
    }


def print_report(rows, negative_seconds, n_positive, n_negative):
    print("\n=== Wake word evaluation ===")
    print(f"Positive clips: {n_positive}")
    print(f"Negative clips: {n_negative} ({negative_seconds / 60.0:.1f} minutes)")
    print()
    print(f"{'thresh':>7}  {'heard':>9}  {'recall':>7}  {'false':>6}  {'FA/hour':>8}")

    for r in rows:
        heard = f"{r['clips_detected']}/{r['clips_total']}"
        print(f"{r['threshold']:7.2f}  {heard:>9}  {r['recall']:7.3f}  "
              f"{r['false_accepts']:6d}  {r['false_accepts_per_hour']:8.2f}")

    if negative_seconds < 600:
        print("\nNOTE: under 10 minutes of negative audio. The false-accept rate "
              "extrapolated from this is not trustworthy -- one spurious "
              "detection in 2 minutes reads as 30/hour. Record more background "
              "audio before believing that column.")

    print("\nThese figures come from the corpus given on the command line and "
          "from the exported ONNX, replaying the runtime's consecutive-frame "
          "and cooldown logic. They describe that corpus. They are not a claim "
          "about how it behaves in a room it has never heard.")


def main():
    parser = argparse.ArgumentParser(description="Evaluate the Frost wake word model")
    default_model = os.path.join(os.path.dirname(__file__), "..", "..",
                                 "public", "models", "wakeword", "frost.onnx")
    parser.add_argument("--model", default=default_model, help="Path to frost.onnx")
    parser.add_argument("--positive", required=True,
                        help="Directory of clips that DO contain the wake word")
    parser.add_argument("--negative", required=True,
                        help="Directory of clips that do NOT contain the wake word")
    parser.add_argument("--threshold", type=float, default=None,
                        help="Evaluate a single threshold instead of sweeping")
    parser.add_argument("--consecutive", type=int, default=DEFAULT_CONSECUTIVE_REQUIRED,
                        help="Consecutive windows required to fire (runtime default 3)")
    parser.add_argument("--cooldown-ms", type=int, default=DEFAULT_COOLDOWN_MS,
                        help="Minimum ms between detections (runtime default 2000)")
    args = parser.parse_args()

    if not os.path.exists(args.model):
        print(f"[evaluate] Model not found: {args.model}")
        print("[evaluate] Train one first, or point --model at an exported frost.onnx.")
        return 2

    missing = [d for d in (args.positive, args.negative) if not os.path.isdir(d)]
    if missing:
        print("[evaluate] Evaluation corpus not found:")
        for d in missing:
            print(f"  {d}")
        print()
        print("[evaluate] The corpus is voice recordings and is deliberately not "
              "in the repository. Point --positive and --negative at yours.")
        print("[evaluate] No numbers are produced without one. Nothing is "
              "estimated and nothing is assumed.")
        return 2

    extractor = FeatureExtractor()

    try:
        print(f"[evaluate] Scoring positive clips in {args.positive} ...")
        positive_clips = load_clip_scores(args.model, args.positive, extractor)
        print(f"[evaluate] Scoring negative clips in {args.negative} ...")
        negative_clips = load_clip_scores(args.model, args.negative, extractor)
    except MissingCorpus as e:
        print(f"[evaluate] {e}")
        return 2

    thresholds = (args.threshold,) if args.threshold is not None else THRESHOLD_SWEEP
    rows = [evaluate(positive_clips, negative_clips, t,
                     consecutive_required=args.consecutive,
                     cooldown_ms=args.cooldown_ms)
            for t in thresholds]

    negative_seconds = sum(d for _, d, _ in negative_clips)
    print_report(rows, negative_seconds, len(positive_clips), len(negative_clips))
    return 0


if __name__ == "__main__":
    sys.exit(main())
