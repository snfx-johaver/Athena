#!/usr/bin/env python3
"""
Frost Wake Word — Synthetic Data Generator

Uses Piper TTS (via openwakeword) or the system TTS to generate thousands
of synthetic "Frost" utterances with varied pitch, speed, and speaker.
Also generates silent/noise negative clips if no negative data exists.
"""

import os
import sys
import glob
import subprocess
import numpy as np
import soundfile as sf
import librosa

SAMPLE_RATE = 16000
CLIP_DURATION = 1.5  # seconds
TARGET_LEN = int(SAMPLE_RATE * CLIP_DURATION)


def generate_piper_clips(output_dir, count=200, wake_word="frost"):
    """
    Generate synthetic positive clips using Piper TTS (bundled with openwakeword).
    Falls back to espeak if Piper isn't available.
    """
    os.makedirs(output_dir, exist_ok=True)
    existing = len(glob.glob(os.path.join(output_dir, "*.wav")))

    # Phrases containing the wake word in natural contexts
    phrases = [
        wake_word,
        f"Hey {wake_word}",
        f"OK {wake_word}",
        f"{wake_word} are you there",
        f"{wake_word} help me",
        f"{wake_word} wake up",
        f"Hello {wake_word}",
        f"Yo {wake_word}",
    ]

    generated = 0

    # Try using Piper first (best quality)
    piper_available = _check_command("piper")
    espeak_available = _check_command("espeak-ng") or _check_command("espeak")

    if not piper_available and not espeak_available:
        print("[generate] WARNING: Neither Piper nor espeak found.")
        print("[generate] Install Piper: pip install piper-tts")
        print("[generate] Or install espeak: apt install espeak-ng  /  choco install espeak")
        print("[generate] Generating silence placeholders instead.")
        return _generate_silence_clips(output_dir, count)

    tts_cmd = "piper" if piper_available else ("espeak-ng" if _check_command("espeak-ng") else "espeak")

    for i in range(count):
        phrase = phrases[i % len(phrases)]
        idx = existing + generated
        out_path = os.path.join(output_dir, f"synth_{idx:04d}.wav")

        try:
            if tts_cmd == "piper":
                # Piper TTS: pipe text to stdin, output WAV
                subprocess.run(
                    ["piper", "--model", "en_US-lessac-medium",
                     "--output_file", out_path],
                    input=phrase.encode(), timeout=30, check=True,
                    capture_output=True
                )
            else:
                # espeak fallback
                speed = np.random.randint(130, 200)
                pitch = np.random.randint(30, 70)
                subprocess.run(
                    [tts_cmd, "-w", out_path, "-s", str(speed), "-p", str(pitch), phrase],
                    timeout=15, check=True, capture_output=True
                )

            # Resample to 16kHz mono if needed
            audio, sr = librosa.load(out_path, sr=SAMPLE_RATE, mono=True)
            # Pad/trim to target length
            if len(audio) < TARGET_LEN:
                pad = np.zeros(TARGET_LEN - len(audio))
                audio = np.concatenate([audio, pad])
            else:
                audio = audio[:TARGET_LEN]
            sf.write(out_path, audio, SAMPLE_RATE)
            generated += 1

        except (subprocess.SubprocessError, Exception) as e:
            print(f"[generate] Failed clip {idx}: {e}")
            continue

    print(f"[generate] Created {generated} synthetic positive clips in {output_dir}")
    return generated


def generate_negative_clips(output_dir, count=500, noise_dir=None):
    """
    Generate negative training clips: silence, random noise, and sliced
    background audio if a noise directory is provided.
    """
    os.makedirs(output_dir, exist_ok=True)
    generated = 0
    existing = len(glob.glob(os.path.join(output_dir, "*.wav")))

    rng = np.random.default_rng(42)

    # Generate silence + random noise clips
    for i in range(min(count, 100)):
        idx = existing + generated
        if i % 2 == 0:
            # Silence with light noise
            audio = rng.normal(0, 0.001, TARGET_LEN).astype(np.float32)
        else:
            # Random ambient noise
            audio = rng.normal(0, rng.uniform(0.005, 0.05), TARGET_LEN).astype(np.float32)

        out_path = os.path.join(output_dir, f"neg_noise_{idx:04d}.wav")
        sf.write(out_path, audio, SAMPLE_RATE)
        generated += 1

    # Slice background audio files if provided
    if noise_dir and os.path.isdir(noise_dir):
        bg_files = glob.glob(os.path.join(noise_dir, "*.wav"))
        remaining = count - generated
        per_file = max(1, remaining // max(len(bg_files), 1))

        for bg_path in bg_files:
            audio, _ = librosa.load(bg_path, sr=SAMPLE_RATE, mono=True)
            if len(audio) < TARGET_LEN:
                continue
            for j in range(per_file):
                if generated >= count:
                    break
                start = rng.integers(0, len(audio) - TARGET_LEN)
                clip = audio[start:start + TARGET_LEN]
                idx = existing + generated
                out_path = os.path.join(output_dir, f"neg_bg_{idx:04d}.wav")
                sf.write(out_path, clip, SAMPLE_RATE)
                generated += 1

    print(f"[generate] Created {generated} negative clips in {output_dir}")
    return generated


def _generate_silence_clips(output_dir, count):
    """Fallback: generate silence clips when no TTS is available."""
    rng = np.random.default_rng(42)
    for i in range(count):
        audio = rng.normal(0, 0.002, TARGET_LEN).astype(np.float32)
        sf.write(os.path.join(output_dir, f"synth_silence_{i:04d}.wav"), audio, SAMPLE_RATE)
    print(f"[generate] Created {count} silence placeholder clips")
    return count


def _check_command(cmd):
    """Check if a shell command exists."""
    try:
        subprocess.run([cmd, "--help"], capture_output=True, timeout=5)
        return True
    except (FileNotFoundError, subprocess.SubprocessError):
        return False


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Generate synthetic wake word data")
    parser.add_argument("--positive-dir", default="../data/positive",
                        help="Output dir for positive clips")
    parser.add_argument("--negative-dir", default="../data/negative",
                        help="Output dir for negative clips")
    parser.add_argument("--positive-count", type=int, default=200,
                        help="Number of positive clips to generate")
    parser.add_argument("--negative-count", type=int, default=500,
                        help="Number of negative clips to generate")
    parser.add_argument("--background-dir", default=None,
                        help="Optional dir with background audio for negative clips")
    args = parser.parse_args()

    print("=== Generating synthetic positive clips ===")
    generate_piper_clips(args.positive_dir, count=args.positive_count)

    print("\n=== Generating negative clips ===")
    generate_negative_clips(args.negative_dir, count=args.negative_count,
                            noise_dir=args.background_dir)
