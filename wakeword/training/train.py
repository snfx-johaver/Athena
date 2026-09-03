#!/usr/bin/env python3
"""
Frost Wake Word — Model Training Script

Trains a small dense classifier on speech embeddings extracted by
openWakeWord's preprocessing pipeline. Exports to ONNX format.

Usage:
    python train.py --features ../data/features --output ../models
"""

import os
import sys
import numpy as np
import torch
import torch.nn as nn
import torch.optim as optim
from torch.utils.data import DataLoader, TensorDataset
from sklearn.model_selection import GroupShuffleSplit
from sklearn.metrics import classification_report, roc_auc_score

# Candidate runtime thresholds to report. 0.85 is the current default in
# settings; the neighbours are here so the trade either side of it is visible.
THRESHOLD_SWEEP = (0.30, 0.50, 0.70, 0.80, 0.85, 0.90, 0.95)


class FrostWakeWordModel(nn.Module):
    """
    Small binary classifier for wake word detection.

    Takes a sequence of speech embeddings (n_context × embedding_dim)
    and outputs a detection probability.
    """

    def __init__(self, n_context=16, embedding_dim=96, hidden_dim=96):
        super().__init__()
        input_dim = n_context * embedding_dim

        # Deliberately split so training can use logits and export can use a
        # probability. BCEWithLogitsLoss is the only way to get a real
        # pos_weight, and it needs raw logits; the browser compares the ONNX
        # output against a probability threshold, so forward() -- which is what
        # torch.onnx.export traces -- must keep the sigmoid.
        self.net = nn.Sequential(
            nn.Flatten(),
            nn.Linear(input_dim, hidden_dim),
            nn.ReLU(),
            nn.BatchNorm1d(hidden_dim),
            nn.Dropout(0.3),
            nn.Linear(hidden_dim, hidden_dim // 2),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(hidden_dim // 2, 1)
        )

    def forward_logits(self, x):
        """Raw logits. For training only."""
        return self.net(x)

    def forward(self, x):
        """Detection probability in [0, 1]. This is what gets exported."""
        return torch.sigmoid(self.net(x))


def load_features(features_dir):
    """Load preprocessed features from disk."""
    X_path = os.path.join(features_dir, "X_train.npy")
    y_path = os.path.join(features_dir, "y_train.npy")

    if not os.path.exists(X_path) or not os.path.exists(y_path):
        raise FileNotFoundError(
            f"Features not found in {features_dir}.\n"
            "Run preprocess.py first: python preprocess.py --positive ../data/positive --negative ../data/negative"
        )

    X = np.load(X_path)
    y = np.load(y_path)

    groups_path = os.path.join(features_dir, "groups.npy")
    if os.path.exists(groups_path):
        groups = np.load(groups_path)
    else:
        # Features produced before group tracking existed. Refuse rather than
        # silently fall back to a random split, because a random split over
        # overlapping windows reports an accuracy that is not real.
        raise FileNotFoundError(
            f"{groups_path} not found.\n"
            "These features predate group-aware splitting and cannot be "
            "evaluated honestly -- consecutive windows share 15 of their 16 "
            "embeddings, so a random split puts near-identical windows in both "
            "train and validation and every reported number is inflated.\n"
            "Re-run preprocess.py to regenerate them."
        )

    meta_path = os.path.join(features_dir, "metadata.npz")
    if os.path.exists(meta_path):
        meta = np.load(meta_path)
        print(f"[train] Dataset: {meta['n_positive']} positive, {meta['n_negative']} negative")
        if "n_clips" in meta:
            print(f"[train] Source clips: {meta['n_clips']}")

    return X, y, groups


def train_model(X, y, groups, n_context=16, embedding_dim=96, epochs=150, batch_size=64,
                lr=0.001, pos_weight=3.0, patience=20):
    """
    Train the wake word classifier.

    Returns the trained model and validation metrics.
    """
    # Split by source clip, never by window.
    #
    # preprocess.py emits one window per 80ms, so window i and window i+1 share
    # 15 of their 16 embeddings. A plain train_test_split scatters those
    # near-duplicates across both sides, the model recognises validation
    # samples it has effectively already seen, and validation accuracy
    # approaches 100% while the real thing keeps missing the wake word. Holding
    # out whole clips is the only split that measures anything.
    splitter = GroupShuffleSplit(n_splits=1, test_size=0.2, random_state=42)
    train_idx, val_idx = next(splitter.split(X, y, groups=groups))
    X_train, X_val = X[train_idx], X[val_idx]
    y_train, y_val = y[train_idx], y[val_idx]

    print(f"[train] Training set: {len(X_train)} ({int(y_train.sum())} positive) "
          f"from {len(np.unique(groups[train_idx]))} clips")
    print(f"[train] Validation set: {len(X_val)} ({int(y_val.sum())} positive) "
          f"from {len(np.unique(groups[val_idx]))} clips")

    overlap = set(np.unique(groups[train_idx])) & set(np.unique(groups[val_idx]))
    if overlap:
        raise RuntimeError(f"Clip(s) {sorted(overlap)} appear in both splits")

    if y_val.sum() == 0:
        raise RuntimeError(
            "The validation split contains no positive windows, so it cannot "
            "measure detection at all. Record more positive clips."
        )

    # Convert to tensors
    X_train_t = torch.tensor(X_train, dtype=torch.float32)
    y_train_t = torch.tensor(y_train, dtype=torch.float32).unsqueeze(1)
    X_val_t = torch.tensor(X_val, dtype=torch.float32)
    y_val_t = torch.tensor(y_val, dtype=torch.float32).unsqueeze(1)

    train_dataset = TensorDataset(X_train_t, y_train_t)
    train_loader = DataLoader(train_dataset, batch_size=batch_size, shuffle=True)

    # Model
    model = FrostWakeWordModel(n_context=n_context, embedding_dim=embedding_dim)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = model.to(device)

    # Upweight the positive class.
    #
    # This was BCELoss(weight=tensor([3.0])), which is a per-element weight: it
    # multiplied every term by 3 regardless of label and rebalanced nothing.
    # pos_weight on BCEWithLogitsLoss is the parameter that actually does it,
    # and it requires logits rather than probabilities.
    weight = torch.tensor([pos_weight], device=device)
    criterion = nn.BCEWithLogitsLoss(pos_weight=weight)
    optimizer = optim.Adam(model.parameters(), lr=lr, weight_decay=1e-4)
    scheduler = optim.lr_scheduler.ReduceLROnPlateau(optimizer, patience=10, factor=0.5)

    # Training loop
    best_val_loss = float("inf")
    best_state = None
    no_improve = 0

    for epoch in range(1, epochs + 1):
        model.train()
        train_loss = 0.0

        for batch_X, batch_y in train_loader:
            batch_X, batch_y = batch_X.to(device), batch_y.to(device)
            optimizer.zero_grad()
            pred = model.forward_logits(batch_X)
            loss = criterion(pred, batch_y)
            loss.backward()
            optimizer.step()
            train_loss += loss.item() * len(batch_X)

        train_loss /= len(X_train)

        # Validation
        model.eval()
        with torch.no_grad():
            val_pred = model.forward_logits(X_val_t.to(device))
            val_loss = criterion(val_pred, y_val_t.to(device)).item()

        scheduler.step(val_loss)

        if epoch % 10 == 0 or epoch == 1:
            print(f"  Epoch {epoch:3d}  train_loss={train_loss:.4f}  val_loss={val_loss:.4f}")

        # Early stopping
        if val_loss < best_val_loss:
            best_val_loss = val_loss
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}
            no_improve = 0
        else:
            no_improve += 1
            if no_improve >= patience:
                print(f"[train] Early stopping at epoch {epoch}")
                break

    # Load best weights
    model.load_state_dict(best_state)
    model = model.to(device)

    # Final evaluation
    model.eval()
    with torch.no_grad():
        val_pred = model(X_val_t.to(device)).cpu().numpy().flatten()

    y_pred_binary = (val_pred > 0.5).astype(int)
    print("\n=== Validation Results (held-out clips, threshold 0.5) ===")
    print(classification_report(y_val, y_pred_binary, target_names=["not_frost", "frost"],
                                zero_division=0))

    try:
        auc = roc_auc_score(y_val, val_pred)
        print(f"ROC AUC: {auc:.4f}")
    except ValueError:
        pass

    print_threshold_sweep(y_val, val_pred)

    return model.cpu()


def print_threshold_sweep(y_true, scores, thresholds=THRESHOLD_SWEEP):
    """
    Report precision and recall across candidate thresholds.

    A single number at 0.5 says nothing useful about a wake word. What matters
    is the trade the threshold makes: too low and the fox wakes up during a
    phone call, too high and it ignores you. The runtime threshold lives in
    settings, so this table is the thing that should choose it.
    """
    print("\n=== Threshold sweep ===")
    print(f"{'thresh':>7}  {'recall':>7}  {'precis':>7}  {'FP':>5}  {'FN':>5}")

    n_pos = int(np.sum(y_true == 1))
    for t in thresholds:
        pred = (scores >= t).astype(int)
        tp = int(np.sum((pred == 1) & (y_true == 1)))
        fp = int(np.sum((pred == 1) & (y_true == 0)))
        fn = int(np.sum((pred == 0) & (y_true == 1)))
        recall = tp / n_pos if n_pos else float("nan")
        precision = tp / (tp + fp) if (tp + fp) else float("nan")
        print(f"{t:7.2f}  {recall:7.3f}  {precision:7.3f}  {fp:5d}  {fn:5d}")

    print("\nThese are per-window figures on held-out clips. Real-world "
          "behaviour also depends on the runtime's consecutive-frame logic, "
          "so treat this as a guide to the threshold, not as an accuracy claim.")


def export_onnx(model, output_path, n_context=16, embedding_dim=96):
    """Export the trained model to ONNX format."""
    model.eval()
    dummy = torch.randn(1, n_context, embedding_dim)

    torch.onnx.export(
        model,
        dummy,
        output_path,
        input_names=["input"],
        output_names=["output"],
        dynamic_axes={"input": {0: "batch"}, "output": {0: "batch"}},
        opset_version=13,
    )

    print(f"[train] ONNX model exported: {output_path}")

    # Verify
    import onnxruntime as ort
    sess = ort.InferenceSession(output_path)
    test_input = np.random.randn(1, n_context, embedding_dim).astype(np.float32)
    result = sess.run(None, {"input": test_input})
    print(f"[train] ONNX verification — output shape: {result[0].shape}, sample score: {result[0][0][0]:.4f}")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Train Frost wake word model")
    parser.add_argument("--features", default="../data/features", help="Preprocessed features directory")
    parser.add_argument("--output", default="../models", help="Output directory for trained model")
    parser.add_argument("--epochs", type=int, default=150, help="Max training epochs")
    parser.add_argument("--batch-size", type=int, default=64)
    parser.add_argument("--lr", type=float, default=0.001, help="Learning rate")
    parser.add_argument("--pos-weight", type=float, default=3.0, help="Positive class weight")
    args = parser.parse_args()

    # Load features
    X, y, groups = load_features(args.features)
    n_context = X.shape[1]
    embedding_dim = X.shape[2]

    # Train
    print(f"\n=== Training Frost wake word model ===")
    print(f"  Input shape: ({n_context}, {embedding_dim})")
    model = train_model(X, y, groups, n_context=n_context, embedding_dim=embedding_dim,
                        epochs=args.epochs, batch_size=args.batch_size,
                        lr=args.lr, pos_weight=args.pos_weight)

    # Export
    os.makedirs(args.output, exist_ok=True)
    onnx_path = os.path.join(args.output, "frost.onnx")
    export_onnx(model, onnx_path, n_context=n_context, embedding_dim=embedding_dim)

    print(f"\n=== Done! Model saved to {onnx_path} ===")
    print("Next steps:")
    print("  1. Copy frost.onnx to public/models/wakeword/")
    print("  2. Copy melspectrogram.onnx and embedding_model.onnx there too")
    print("  3. Restart the server and test in your browser")
