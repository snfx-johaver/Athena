#!/bin/sh
set -eu

node -e '
const assert = require("node:assert/strict");
assert.equal(require("/app/node_modules/playwright-core/package.json").version, "1.63.0");
const browsers = require("/app/node_modules/playwright-core/browsers.json").browsers;
for (const [name, revision, version] of [
  ["chromium", "1243", "153.0.8010.12"],
  ["chromium-headless-shell", "1243", "153.0.8010.12"],
  ["ffmpeg", "1011", undefined],
]) {
  const found = browsers.filter(browser => browser.name === name);
  assert.equal(found.length, 1);
  assert.equal(found[0].revision, revision);
  assert.equal(found[0].browserVersion, version);
}
'

case "$(dpkg --print-architecture)" in
  amd64)
    platform=linux64
    chrome_sha=8aac35011c18f6e2d10696154af89a5728ac2ddd6dc6fad24ffdf243c3fcfd5a
    shell_sha=a9da028861a0cf789ff25c2fed45f5f1aaf969ed9247835b6a7821a4f7af9d1d
    ffmpeg_name=ffmpeg-linux.zip
    ffmpeg_sha=ebc74fc5b94830176a3c2914ae96bd8bc7f6a91f4f33890230f84a172ee61ccc
    ;;
  arm64)
    platform=linux-arm64
    chrome_sha=7d8a4b4ff289efe44a06501a519df142c4c18fff7aaf1c1401a3fbb12b3bd069
    shell_sha=d433c45172c7836e38124fe545f767b02210bfb43a6262f08a297473a8e91c99
    ffmpeg_name=ffmpeg-linux-arm64.zip
    ffmpeg_sha=2628c03f05318ff812c8c9baaf207dea2ddf53e818c0dc936714b0fbe3afb009
    ;;
  *) echo "Unsupported browser architecture" >&2; exit 1 ;;
esac

archive=/tmp/snfx-playwright-archive.zip
test ! -e "$archive"
trap 'rm -f "$archive"' EXIT HUP INT TERM
install_archive() {
  url=$1
  expected=$2
  destination=$3
  test ! -e "$destination"
  curl -fsSL "$url" -o "$archive"
  printf '%s  %s\n' "$expected" "$archive" | sha256sum --check -
  mkdir -p "$destination"
  unzip -q "$archive" -d "$destination"
  touch "$destination/INSTALLATION_COMPLETE"
  rm "$archive"
}
root=${PLAYWRIGHT_BROWSERS_PATH:?}
install_archive "https://cdn.playwright.dev/builds/cft/153.0.8010.12/$platform/chrome-$platform.zip" \
  "$chrome_sha" "$root/chromium-1243"
install_archive "https://cdn.playwright.dev/builds/cft/153.0.8010.12/$platform/chrome-headless-shell-$platform.zip" \
  "$shell_sha" "$root/chromium_headless_shell-1243"
install_archive "https://cdn.playwright.dev/dbazure/download/playwright/builds/ffmpeg/1011/$ffmpeg_name" \
  "$ffmpeg_sha" "$root/ffmpeg-1011"
chmod a+rx "$root/chromium-1243/chrome-$platform/chrome" \
  "$root/chromium_headless_shell-1243/chrome-headless-shell-$platform/chrome-headless-shell" \
  "$root/ffmpeg-1011/ffmpeg-linux"
chmod -R a+rX "$root"
