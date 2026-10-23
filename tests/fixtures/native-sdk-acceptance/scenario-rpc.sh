RID=$(cat /proc/sys/kernel/random/uuid); SK=agent:main:snfx-web-0123456789abcdef0123456789abcdef
echo "reserved=$RID"
P="{\"message\":\"call keeper\",\"agentId\":\"main\",\"sessionKey\":\"$SK\",\"thinking\":\"off\",\"deliver\":false,\"timeout\":30,\"idempotencyKey\":\"$RID\"}"
node openclaw.mjs gateway call agent --token acceptance-token-0123456789abcdef0123456789 --params "$P" --json 2>&1 | head -c 700; echo
echo "--- replay same idempotencyKey"
node openclaw.mjs gateway call agent --token acceptance-token-0123456789abcdef0123456789 --params "$P" --json 2>&1 | head -c 500; echo
sleep 6
echo "--- keeper-seen:"; grep keeper-request /tmp/accept.jsonl | cut -c1-400