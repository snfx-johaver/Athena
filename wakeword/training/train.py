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
from sklearn.model_selection import train_test_split
from sklearn.metrics import classification_report, roc_auc_score


class FrostWakeWordModel(nn.Module):
    """
    Small binary classifier for wake word detection.

    Takes a sequence of speech embeddings (n_context × embedding_dim)
    and outputs a detection probability.
    """

    def __init__(self, n_context=16, embedding_dim=96, hidden_dim=96):
        super().__init__()
        input_dim = n_context * embedding_dim

        self.net = nn.Sequential(
            nn.Flatten(),
            nn.Linear(input_dim, hidden_dim),
            nn.ReLU(),
            nn.BatchNorm1d(hidden_dim),
            nn.Dropout(0.3),
            nn.Linear(hidden_dim, hidden_dim // 2),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(hidden_dim // 2, 1),
            nn.Sigmoid()
        )

    def forward(self, x):
        return self.net(x)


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

    meta_path = os.path.join(features_dir, "metadata.npz")
    if os.path.exists(meta_path):
        meta = np.load(meta_path)
        print(f"[train] Dataset: {meta['n_positive']} positive, {meta['n_negative']} negative")

    return X, y


def train_model(X, y, n_context=16, embedding_dim=96, epochs=150, batch_size=64,
                lr=0.001, pos_weight=3.0, patience=20):
    """
    Train the wake word classifier.

    Returns the trained model and validation metrics.
    """
    # Train/val split
    X_train, X_val, y_train, y_val = train_test_split(
        X, y, test_size=0.2, random_state=42, stratify=y
    )

    print(f"[train] Training set: {len(X_train)} ({int(y_train.sum())} positive)")
    print(f"[train] Validation set: {len(X_val)} ({int(y_val.sum())} positive)")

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

    # Weighted BCE loss (positive class is rarer → upweight it)
    weight = torch.tensor([pos_weight], device=device)
    criterion = nn.BCELoss(weight=weight)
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
            pred = model(batch_X)
            loss = criterion(pred, batch_y)
            loss.backward()
            optimizer.step()
            train_loss += loss.item() * len(batch_X)

        train_loss /= len(X_train)

        # Validation
        model.eval()
        with torch.no_grad():
            val_pred = model(X_val_t.to(device))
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
    print("\n=== Validation Results ===")
    print(classification_report(y_val, y_pred_binary, target_names=["not_frost", "frost"]))

    try:
        auc = roc_auc_score(y_val, val_pred)
        print(f"ROC AUC: {auc:.4f}")
    except ValueError:
        pass

    return model.cpu()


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
    X, y = load_features(args.features)
    n_context = X.shape[1]
    embedding_dim = X.shape[2]

    # Train
    print(f"\n=== Training Frost wake word model ===")
    print(f"  Input shape: ({n_context}, {embedding_dim})")
    model = train_model(X, y, n_context=n_context, embedding_dim=embedding_dim,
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
