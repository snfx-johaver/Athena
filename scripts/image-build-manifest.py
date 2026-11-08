"""Derive the runtime manifest from the exact reviewed v5.48.0 Docker context."""
import json
import re
import subprocess

REF = "aa8a3cf332c26f03be78f75c4c7ce5d05605c29e"
FILES = (
    "package.json", "package-lock.json", "server.js", "config.js",
    "THIRD_PARTY_NOTICES.md", "CHANGELOG.md", "readme.txt",
    "integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json",
    "integrations/openclaw/publish-runtime-boards.js",
    "integrations/openclaw/build-native-candidate.cjs",
    "integrations/openclaw/guidance-sync.cjs",
    "integrations/openclaw/configure-model-efficiency.cjs",
    "integrations/openclaw/local-endpoint.cjs", "integrations/openclaw/README.md",
    "integrations/openclaw/contracts/FORGE.md", "integrations/openclaw/contracts/GRID.md",
)
DIRECTORIES = (
    "apps/", "config/", "docs/", "integrations/openclaw/frost-core/",
    "integrations/openclaw/snfx-media/", "lib/", "social/", "migrate/", "public/",
)


def git(*args):
    return subprocess.run(["git", *args], check=True, stdout=subprocess.PIPE).stdout


def excluded(name, rules):
    parts = name.split("/")
    candidates = ["/".join(parts[:i]) for i in range(1, len(parts) + 1)]
    value = False
    for negate, regex in rules:
        if any(regex.fullmatch(candidate) for candidate in candidates):
            value = not negate
    return value


def main():
    if git("rev-parse", "HEAD").decode().strip() != REF:
        raise ValueError("Unexpected release commit")
    tree = {}
    for record in git("ls-tree", "-r", "-z", REF).split(b"\0"):
        if not record:
            continue
        meta, name = record.split(b"\t", 1)
        mode, kind, blob = meta.decode().split()
        if kind != "blob" or mode not in ("100644", "100755"):
            raise ValueError("Unsupported Git entry")
        tree[name.decode("utf-8")] = blob
    if tree.get("Dockerfile") != "2b11818a454e6798bd4915f058b4343a47383244" or \
       tree.get(".dockerignore") != "e906dbe9bc771b236a9db5cfea2c5594b520e613":
        raise ValueError("Unreviewed Docker context definition")
    dockerfile = git("show", f"{REF}:Dockerfile").decode()
    production = dockerfile.split("FROM node:24.22.1-alpine\n", 1)
    if len(production) != 2:
        raise ValueError("Unexpected production stage")
    copied = [source for line in production[1].splitlines()
              if line.startswith("COPY ") and not line.startswith("COPY --from=")
              for source in line.split()[1:-1]]
    if len(copied) != len(FILES + DIRECTORIES) or set(copied) != set(FILES + DIRECTORIES):
        raise ValueError("Docker COPY differs from allowlist")
    rules = []
    for raw in git("show", f"{REF}:.dockerignore").decode().splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        negated = line.startswith("!")
        segments = (line[1:] if negated else line).strip().strip("/").split("/")
        patterns = [".*" if part == "**" else "".join(
            "[^/]*" if c == "*" else "[^/]" if c == "?" else re.escape(c) for c in part
        ) for part in segments]
        rules.append((negated, re.compile("^" + "/".join(patterns) + "$")))
    for name in FILES:
        if name not in tree or excluded(name, rules):
            raise ValueError(f"Missing COPY source: {name}")
    for prefix in DIRECTORIES:
        if not any(n.startswith(prefix) and not excluded(n, rules) for n in tree):
            raise ValueError(f"Missing COPY directory: {prefix}")
    selected = {name: {"blob": blob} for name, blob in tree.items()
                if (name in FILES or any(name.startswith(p) for p in DIRECTORIES))
                and not excluded(name, rules)}
    if len(selected) != 587 or "public/uploads/.gitkeep" not in selected or \
       "integrations/openclaw/upgrade-runtime.cjs" in selected:
        raise ValueError("Unexpected runtime manifest")
    print(json.dumps(selected, sort_keys=True))


if __name__ == "__main__":
    main()
