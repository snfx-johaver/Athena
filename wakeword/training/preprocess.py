#!/usr/bin/env python3
"""
Frost Wake Word — Preprocessing Pipeline

Converts raw audio clips into feature embeddings using openWakeWord's
mel spectrogram + speech embedding models. Outputs numpy arrays ready
for classifier training.
"""

import os
import glob
import numpy as np
import librosa
import onnxruntime as ort

SAMPLE_RATE = 16000
CHUNK_SIZE = 1280        # 80ms at 16kHz — openWakeWord standard
MEL_FRAMES_PER_CHUNK = 5 # mel model outputs 5 frames per 1280-sample chunk
MEL_WINDOW = 76          # mel frames needed for one embedding (~760ms)
MEL_HOP = 5              # mel frames to slide between embeddings
N_CONTEXT = 16           # consecutive embeddings for wake word detection

EMBEDDING_HOP_S = CHUNK_SIZE / SAMPLE_RATE   # 0.08s -- one embedding per chunk

# Labelling window around the end of the wake word. Detection fires as the
# phrase completes, so a window is positive when its right edge lands in
# [end - tolerance, end + tail].
SPEECH_TOP_DB = 30           # librosa silence threshold
POSITIVE_TOLERANCE_S = 0.16  # 2 embeddings early still counts
POSITIVE_TAIL_S = 0.40       # the word stays detectable for a moment after
AMBIGUOUS_MARGIN_S = 0.24    # neither positive nor safely negative -> dropped


def find_oww_models():
    """Locate openWakeWord's shared ONNX models (melspec + embedding)."""
    try:
        import openwakeword
        oww_dir = os.path.dirname(openwakeword.__file__)
        models_dir = os.path.join(oww_dir, "resources", "models")

        melspec_path = os.path.join(models_dir, "melspectrogram.onnx")
        embedding_path = os.path.join(models_dir, "embedding_model.onnx")

        if os.path.exists(melspec_path) and os.path.exists(embedding_path):
            return melspec_path, embedding_path
    except ImportError:
        pass

    # Check local models directory as fallback
    local = os.path.join(os.path.dirname(__file__), "..", "models")
    melspec_path = os.path.join(local, "melspectrogram.onnx")
    embedding_path = os.path.join(local, "embedding_model.onnx")

    if os.path.exists(melspec_path) and os.path.exists(embedding_path):
        return melspec_path, embedding_path

    raise FileNotFoundError(
        "Cannot find melspectrogram.onnx and embedding_model.onnx.\n"
        "Install openwakeword: pip install openwakeword\n"
        "Or download them to wakeword/models/ from:\n"
        "https://github.com/dscripka/openWakeWord/tree/main/openwakeword/resources/models"
    )


class FeatureExtractor:
    """Extracts speech embeddings using openWakeWord's ONNX models."""

    def __init__(self, melspec_path=None, embedding_path=None):
        if melspec_path is None or embedding_path is None:
            melspec_path, embedding_path = find_oww_models()

        self.melspec_session = ort.InferenceSession(melspec_path)
        self.embedding_session = ort.InferenceSession(embedding_path)

        # Get model input/output names
        self.melspec_input = self.melspec_session.get_inputs()[0].name
        self.melspec_output = self.melspec_session.get_outputs()[0].name
        self.emb_input = self.embedding_session.get_inputs()[0].name
        self.emb_output = self.embedding_session.get_outputs()[0].name

        print(f"[preprocess] Loaded melspec model: {melspec_path}")
        print(f"[preprocess] Loaded embedding model: {embedding_path}")

    def audio_to_melspec(self, audio_chunk):
        """
        Convert a 1280-sample audio chunk to mel spectrogram features.
        Model outputs shape (1, 1, 5, 32). Returns (5, 32) — 5 mel frames × 32 bands.
        """
        inp = audio_chunk.reshape(1, -1).astype(np.float32)
        result = self.melspec_session.run([self.melspec_output], {self.melspec_input: inp})
        # Output is (1, 1, 5, 32) — squeeze batch and channel dims
        return result[0].reshape(-1, 32)  # (5, 32)

    def melspec_to_embedding(self, mel_frames):
        """
        Convert 76 mel frames to a speech embedding.
        Input shape: (1, 76, 32, 1) — NHWC format. Returns shape: (1, 96).
        """
        inp = mel_frames.astype(np.float32)
        if inp.ndim == 2:
            inp = inp[np.newaxis, ...]  # (1, 76, 32)
        if inp.ndim == 3:
            inp = inp[..., np.newaxis]  # (1, 76, 32, 1)
        result = self.embedding_session.run([self.emb_output], {self.emb_input: inp})
        return result[0].reshape(1, -1)  # (1, 96)

    def extract_embeddings(self, audio):
        """
        Extract all embeddings from an audio signal.

        Args:
            audio: 1D float32 array at 16kHz

        Returns:
            List of embedding vectors
        """
        # Process audio in 1280-sample chunks
        n_chunks = len(audio) // CHUNK_SIZE
        if n_chunks == 0:
            return []

        # Accumulate mel frames
        all_mel_frames = []
        for i in range(n_chunks):
            chunk = audio[i * CHUNK_SIZE:(i + 1) * CHUNK_SIZE]
            mel = self.audio_to_melspec(chunk)  # (5, 32)
            all_mel_frames.append(mel)

        if not all_mel_frames:
            return []

        mel_stack = np.concatenate(all_mel_frames, axis=0)  # (N*5, 32)

        # Extract embeddings using sliding window
        embeddings = []
        pos = 0
        while pos + MEL_WINDOW <= mel_stack.shape[0]:
            window = mel_stack[pos:pos + MEL_WINDOW]  # (76, 32)
            emb = self.melspec_to_embedding(window)    # (1, D)
            embeddings.append(emb[0])
            pos += MEL_HOP

        return embeddings


def window_labels(audio, n_embeddings, n_context, clip_label,
                  top_db=SPEECH_TOP_DB):
    """
    Decide a label for every sliding window in one clip.

    The old code labelled every window of a positive clip as 1. A positive
    recording is mostly not the wake word -- there is silence before it, breath,
    and a tail of room tone afterwards -- so the model was told that silence was
    "Hey Frost". That is the single largest source of false wake-ups.

    Detection fires when the wake word has just finished, so a window counts as
    positive only when its right-hand edge sits at the end of the utterance.
    Windows that end well before the phrase is complete are genuine negatives
    and are kept as such: they are the most valuable negatives available,
    because they are the same voice in the same room saying the same word.

    Windows that end part-way through the phrase are neither, and are returned
    as -1 so the caller can drop them.

    Negative clips contain no wake word, so every window is 0.

    Returns a list of length (n_embeddings - n_context + 1) of 1, 0 or -1.
    """
    n_windows = max(0, n_embeddings - n_context + 1)

    if clip_label == 0:
        return [0] * n_windows

    speech_end_s = _speech_end_seconds(audio, top_db)
    if speech_end_s is None:
        # No speech detected in a clip that is supposed to contain the wake
        # word. Something is wrong with the recording; drop it rather than
        # train on it.
        print("[preprocess] WARNING: no speech detected in a positive clip, "
              "all windows dropped")
        return [-1] * n_windows

    labels = []
    for i in range(n_windows):
        # Window i covers embeddings [i, i + n_context), and embedding k ends at
        # (k + 1) * EMBEDDING_HOP_S. So the window's right edge is:
        window_end_s = (i + n_context) * EMBEDDING_HOP_S
        delta = window_end_s - speech_end_s

        if -POSITIVE_TOLERANCE_S <= delta <= POSITIVE_TAIL_S:
            labels.append(1)
        elif window_end_s < speech_end_s - AMBIGUOUS_MARGIN_S:
            labels.append(0)
        elif delta > POSITIVE_TAIL_S + AMBIGUOUS_MARGIN_S:
            labels.append(0)
        else:
            labels.append(-1)

    return labels


def _speech_end_seconds(audio, top_db):
    """Time in seconds at which the last non-silent region of audio ends."""
    intervals = librosa.effects.split(audio, top_db=top_db)
    if len(intervals) == 0:
        return None
    return int(intervals[-1][1]) / SAMPLE_RATE


def process_directory(extractor, audio_dir, label, n_context=N_CONTEXT):
    """
    Process all WAV files in a directory and create training samples.

    Each sample is a sequence of N_CONTEXT consecutive embeddings.

    Returns:
        X:      np.array of shape (n_samples, n_context, embedding_dim)
        y:      np.array of shape (n_samples,) -- per-window, not per-clip
        groups: np.array of shape (n_samples,) -- source clip index per window
    """
    wav_files = sorted(glob.glob(os.path.join(audio_dir, "*.wav")))
    if not wav_files:
        print(f"[preprocess] No WAV files in {audio_dir}")
        return np.array([]), np.array([]), np.array([])

    all_samples = []
    all_labels = []
    all_groups = []
    clip_index = 0

    for wav_path in wav_files:
        try:
            audio, _ = librosa.load(wav_path, sr=SAMPLE_RATE, mono=True)
        except Exception as e:
            print(f"[preprocess] Skipping {wav_path}: {e}")
            continue

        embeddings = extractor.extract_embeddings(audio)

        if len(embeddings) < n_context:
            # Pad short clips by repeating the last embedding
            while len(embeddings) < n_context:
                embeddings.append(embeddings[-1] if embeddings else np.zeros(96))

        # Windows are labelled individually rather than inheriting the clip's
        # label wholesale. See window_labels() -- a positive clip is mostly NOT
        # the wake word, and training on that taught the model that silence and
        # breath are wake words.
        labels = window_labels(audio, len(embeddings), n_context, label)

        for i in range(len(embeddings) - n_context + 1):
            window_label = labels[i]
            if window_label < 0:
                # Ambiguous: partially overlaps the wake word. Excluded rather
                # than guessed at, because a wrong label here is worse than one
                # fewer sample.
                continue
            sample = np.stack(embeddings[i:i + n_context])
            all_samples.append(sample)
            all_labels.append(window_label)
            # Which clip this window came from. Without it the train/val split
            # cannot avoid putting near-identical windows on both sides. See
            # train.py.
            all_groups.append(clip_index)

        clip_index += 1

    if not all_samples:
        return np.array([]), np.array([]), np.array([])

    X = np.stack(all_samples)
    y = np.array(all_labels, dtype=np.float32)
    groups = np.array(all_groups, dtype=np.int64)

    n_pos = int(y.sum())
    print(f"[preprocess] {audio_dir}: {len(wav_files)} files -> {len(X)} windows "
          f"({n_pos} positive, {len(X) - n_pos} negative, label={label})")
    return X, y, groups


def preprocess_dataset(positive_dir, negative_dir, output_dir):
    """
    Process positive and negative directories into a training-ready dataset.

    Saves:
        output_dir/X_train.npy  — features (n_samples, n_context, embedding_dim)
        output_dir/y_train.npy  — labels (n_samples,) — 1=wake word, 0=not
        output_dir/groups.npy   — source clip id per window, for a group-aware
                                  train/val split
        output_dir/metadata.npz — config info
    """
    os.makedirs(output_dir, exist_ok=True)

    extractor = FeatureExtractor()

    print("\n=== Processing positive clips ===")
    X_pos, y_pos, g_pos = process_directory(extractor, positive_dir, label=1)

    print("\n=== Processing negative clips ===")
    X_neg, y_neg, g_neg = process_directory(extractor, negative_dir, label=0)

    if len(X_pos) == 0:
        raise ValueError("No positive samples found. Record some clips first!")
    if len(X_neg) == 0:
        raise ValueError("No negative samples found. Record some background audio!")

    # Negative clip ids must not collide with positive clip ids, or the split
    # would treat one positive and one negative clip as the same group.
    g_neg = g_neg + (int(g_pos.max()) + 1 if len(g_pos) else 0)

    # Combine and shuffle
    X = np.concatenate([X_pos, X_neg], axis=0)
    y = np.concatenate([y_pos, y_neg], axis=0)
    groups = np.concatenate([g_pos, g_neg], axis=0)

    indices = np.random.permutation(len(X))
    X = X[indices]
    y = y[indices]
    groups = groups[indices]

    # Save
    np.save(os.path.join(output_dir, "X_train.npy"), X)
    np.save(os.path.join(output_dir, "y_train.npy"), y)
    np.save(os.path.join(output_dir, "groups.npy"), groups)
    np.savez(os.path.join(output_dir, "metadata.npz"),
             n_positive=int(y.sum()), n_negative=int(len(y) - y.sum()),
             n_clips=int(len(np.unique(groups))),
             n_context=N_CONTEXT, embedding_dim=X.shape[-1])

    print(f"\n[preprocess] Dataset saved to {output_dir}")
    print(f"  Positive samples: {len(X_pos)}")
    print(f"  Negative samples: {len(X_neg)}")
    print(f"  Total samples:    {len(X)}")
    print(f"  Feature shape:    {X.shape}")

    return X, y


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Preprocess wake word audio into embeddings")
    parser.add_argument("--positive", default="../data/positive", help="Positive clips directory")
    parser.add_argument("--negative", default="../data/negative", help="Negative clips directory")
    parser.add_argument("--output", default="../data/features", help="Output features directory")
    args = parser.parse_args()

    preprocess_dataset(args.positive, args.negative, args.output)
