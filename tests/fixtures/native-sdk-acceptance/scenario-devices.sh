T="--token acceptance-token-0123456789abcdef0123456789"
node openclaw.mjs devices list $T 2>&1 | head -30 | cut -c1-200
grep -Ei "scope|pair|device" /tmp/gw.log | tail -8 | cut -c1-250