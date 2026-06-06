#!/usr/bin/env python3
"""
Frost Wake Word — Audio Augmentation Utilities

Applies realistic augmentations to training audio:
- Background noise mixing
- Room impulse response convolution
- Pitch shifting, time stretching
- Volume variation
"""

import os
import glob
import numpy as np
import librosa
import soundfile as sf
from scipy.signal import fftconvolve


def add_noise(audio, noise, snr_db=10):
    """Mix noise into audio at the given signal-to-noise ratio."""
    # Trim or tile noise to match audio length
    if len(noise) < len(audio):
        repeats = int(np.ceil(len(audio) / len(noise)))
        noise = np.tile(noise, repeats)
    noise = noise[:len(audio)]

    sig_power = np.mean(audio ** 2) + 1e-10
    noise_power = np.mean(noise ** 2) + 1e-10
    scale = np.sqrt(sig_power / (noise_power * 10 ** (snr_db / 10)))
    return audio + scale * noise


def shift_pitch(audio, sr=16000, n_steps=0):
    """Shift pitch by n_steps semitones."""
    if n_steps == 0:
        return audio
    return librosa.effects.pitch_shift(audio, sr=sr, n_steps=n_steps)


def time_stretch(audio, rate=1.0):
    """Time-stretch audio by the given rate (>1 = faster)."""
    if abs(rate - 1.0) < 0.01:
        return audio
    return librosa.effects.time_stretch(audio, rate=rate)


def random_volume(audio, low=0.5, high=1.5):
    """Randomly scale volume."""
    gain = np.random.uniform(low, high)
    return audio * gain


def random_trim_pad(audio, target_len, sr=16000):
    """Randomly trim or zero-pad audio to target_len samples."""
    if len(audio) >= target_len:
        start = np.random.randint(0, len(audio) - target_len + 1)
        return audio[start:start + target_len]
    else:
        pad_left = np.random.randint(0, target_len - len(audio) + 1)
        padded = np.zeros(target_len, dtype=audio.dtype)
        padded[pad_left:pad_left + len(audio)] = audio
        return padded


def augment_clip(audio, sr=16000, noise_files=None, rng=None):
    """Apply a random combination of augmentations to a single clip."""
    if rng is None:
        rng = np.random.default_rng()

    aug = audio.copy()

    # Pitch shift (±2 semitones)
    if rng.random() < 0.5:
        steps = rng.uniform(-2, 2)
        aug = shift_pitch(aug, sr=sr, n_steps=steps)

    # Time stretch (0.85x – 1.15x)
    if rng.random() < 0.4:
        rate = rng.uniform(0.85, 1.15)
        aug = time_stretch(aug, rate=rate)

    # Volume variation
    if rng.random() < 0.6:
        aug = random_volume(aug, 0.4, 1.6)

    # Add noise
    if noise_files and rng.random() < 0.5:
        noise_path = rng.choice(noise_files)
        noise, _ = librosa.load(noise_path, sr=sr, mono=True)
        snr = rng.uniform(5, 20)
        aug = add_noise(aug, noise, snr_db=snr)

    # Clip to [-1, 1]
    aug = np.clip(aug, -1.0, 1.0)
    return aug


def augment_dataset(input_dir, output_dir, augmentations_per_clip=5, sr=16000, target_duration=1.5):
    """
    Augment all WAV files in input_dir and write results to output_dir.

    Args:
        input_dir: Directory with original WAV clips
        output_dir: Directory for augmented clips
        augmentations_per_clip: Number of augmented copies per original
        sr: Sample rate
        target_duration: Target clip duration in seconds
    """
    os.makedirs(output_dir, exist_ok=True)
    wav_files = glob.glob(os.path.join(input_dir, "*.wav"))

    if not wav_files:
        print(f"[augment] No WAV files found in {input_dir}")
        return

    # Collect noise files from the negative directory (sibling of input_dir)
    negative_dir = os.path.join(os.path.dirname(input_dir), "negative")
    noise_files = glob.glob(os.path.join(negative_dir, "*.wav")) if os.path.isdir(negative_dir) else []

    target_len = int(sr * target_duration)
    rng = np.random.default_rng(42)
    total = 0

    for wav_path in wav_files:
        audio, _ = librosa.load(wav_path, sr=sr, mono=True)
        base = os.path.splitext(os.path.basename(wav_path))[0]

        # Save original (trimmed/padded)
        orig = random_trim_pad(audio, target_len, sr)
        out_path = os.path.join(output_dir, f"{base}_orig.wav")
        sf.write(out_path, orig, sr)
        total += 1

        # Save augmented copies
        for i in range(augmentations_per_clip):
            aug = augment_clip(audio, sr=sr, noise_files=noise_files, rng=rng)
            aug = random_trim_pad(aug, target_len, sr)
            out_path = os.path.join(output_dir, f"{base}_aug{i:03d}.wav")
            sf.write(out_path, aug, sr)
            total += 1

    print(f"[augment] Generated {total} clips in {output_dir}")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Augment wake word audio clips")
    parser.add_argument("--input", required=True, help="Directory with original WAV clips")
    parser.add_argument("--output", required=True, help="Output directory for augmented clips")
    parser.add_argument("--copies", type=int, default=5, help="Augmented copies per clip")
    parser.add_argument("--duration", type=float, default=1.5, help="Target clip duration (seconds)")
    args = parser.parse_args()

    augment_dataset(args.input, args.output, augmentations_per_clip=args.copies, target_duration=args.duration)
