#!/usr/bin/env bash
set -euo pipefail

readarray -t llm_target < <(node -e '
  const value = process.env.BROWSER_LLM_BASE_URL;
  if (!value) process.exit(2);
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") process.exit(3);
  console.log(url.hostname);
  console.log(url.port || (url.protocol === "https:" ? "443" : "80"));
')

llm_host="${llm_target[0]:-}"
llm_port="${llm_target[1]:-}"
if [[ -z "$llm_host" || ! "$llm_port" =~ ^[0-9]+$ ]]; then
  echo "[browser-worker] invalid BROWSER_LLM_BASE_URL" >&2
  exit 1
fi

mapfile -t llm_addresses < <(getent ahosts "$llm_host" | awk '{ print $1 }' | sort -u)
if [[ ${#llm_addresses[@]} -eq 0 ]]; then
  echo "[browser-worker] BROWSER_LLM_BASE_URL did not resolve" >&2
  exit 1
fi

mapfile -t dns_addresses < <(awk '$1 == "nameserver" { print $2 }' /etc/resolv.conf | sort -u)

iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A OUTPUT -o lo -m owner --uid-owner 0 -j ACCEPT
ipv6_enabled=false
if ip6tables -L OUTPUT >/dev/null 2>&1; then
  ipv6_enabled=true
  ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  ip6tables -A OUTPUT -o lo -m owner --uid-owner 0 -j ACCEPT
fi

for address in "${dns_addresses[@]}"; do
  if [[ "$address" == *:* ]]; then
    if [[ "$ipv6_enabled" == true ]]; then
      ip6tables -A OUTPUT -p udp -d "$address" -m conntrack --ctorigdst "$address" --ctorigdstport 53 --ctdir ORIGINAL -j ACCEPT
      ip6tables -A OUTPUT -p tcp -d "$address" -m conntrack --ctorigdst "$address" --ctorigdstport 53 --ctdir ORIGINAL -j ACCEPT
    fi
  else
    # Docker remaps its embedded resolver's port before the OUTPUT filter.
    iptables -A OUTPUT -p udp -d "$address" -m conntrack --ctorigdst "$address" --ctorigdstport 53 --ctdir ORIGINAL -j ACCEPT
    iptables -A OUTPUT -p tcp -d "$address" -m conntrack --ctorigdst "$address" --ctorigdstport 53 --ctdir ORIGINAL -j ACCEPT
  fi
done

for address in "${llm_addresses[@]}"; do
  if [[ "$address" == *:* ]]; then
    if [[ "$ipv6_enabled" == true ]]; then
      ip6tables -A OUTPUT -p tcp -d "$address" --dport "$llm_port" -j ACCEPT
    fi
  else
    iptables -A OUTPUT -p tcp -d "$address" --dport "$llm_port" -j ACCEPT
  fi
done

for range in \
  0.0.0.0/8 \
  10.0.0.0/8 \
  100.64.0.0/10 \
  127.0.0.0/8 \
  169.254.0.0/16 \
  172.16.0.0/12 \
  192.168.0.0/16 \
  198.18.0.0/15 \
  224.0.0.0/4; do
  iptables -A OUTPUT -d "$range" -j REJECT
done

if [[ "$ipv6_enabled" == true ]]; then
  for range in ::/128 ::1/128 fc00::/7 fec0::/10 fe80::/10 ff00::/8; do
    ip6tables -A OUTPUT -d "$range" -j REJECT
  done
fi

exec setpriv \
  --reuid=1000 \
  --regid=1000 \
  --init-groups \
  --bounding-set=-all \
  --inh-caps=-all \
  --ambient-caps=-all \
  node worker.js
