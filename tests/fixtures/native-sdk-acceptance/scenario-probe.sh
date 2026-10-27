export MODEL_SCRIPT_UNUSED=1
timeout 120 node openclaw.mjs agent --agent main --message "call keeper_capabilities" --json > /tmp/agent1.json 2>/tmp/agent1.err; echo "agent-exit=$?"
head -c 1500 /tmp/agent1.json; echo; head -c 600 /tmp/agent1.err
