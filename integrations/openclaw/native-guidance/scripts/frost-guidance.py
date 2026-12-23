#!/usr/bin/env python3
"""Verify the checked-in Option B native guidance file set without writing files."""

from pathlib import Path
import sys

EXPECTED_FILES = {
    "AGENTS.md",
    "IDENTITY.md",
    "SOUL.md",
    "USER.md",
    "frost-calls.md",
    "frost-writing.md",
}


def main():
    guidance_dir = Path(__file__).resolve().parents[1]
    actual_files = {path.name for path in guidance_dir.iterdir() if path.is_file()}
    if actual_files != EXPECTED_FILES:
        missing = sorted(EXPECTED_FILES - actual_files)
        unexpected = sorted(actual_files - EXPECTED_FILES)
        print(f"Native guidance file set mismatch: missing={missing}, unexpected={unexpected}", file=sys.stderr)
        return 1
    print("Native guidance contains the six Option B files. No files were changed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
