#!/usr/bin/env bash
# H0 smoke test: Reactive mainnet -> HyperEVM callback delivery, before any strategy contract is deployed.
# PingReactive fires on Cron100 and on Base WETH/USDC swaps (5 pings max); PingReceiver on HyperEVM emits Pong.
# Pass: a Pong event on HyperEVM within ~30 minutes.
#
# Required env: PRIVATE_KEY funded with REACT on Reactive mainnet and HYPE on HyperEVM.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${PRIVATE_KEY:?set PRIVATE_KEY}"
export DEPLOYMENT="${DEPLOYMENT:-mainnet}"
REACTIVE_RPC_URL="${REACTIVE_RPC_URL:-https://mainnet-rpc.rnk.dev}"
HYPEREVM_RPC_URL="${HYPEREVM_RPC_URL:-https://rpc.hyperliquid.xyz/evm}"

forge script script/Smoke.s.sol:DeployPingReactive --rpc-url "$REACTIVE_RPC_URL" --broadcast --slow
forge script script/Smoke.s.sol:DeployPingReceiver --rpc-url "$HYPEREVM_RPC_URL" --broadcast --slow
forge script script/Smoke.s.sol:StartPing --rpc-url "$REACTIVE_RPC_URL" --broadcast --slow

RECEIVER="$(python3 -c "import json; print(json.load(open('deployments/${DEPLOYMENT}.json'))['pingReceiver'])")"
echo "watching Pong on $RECEIVER"
for _ in $(seq 1 60); do
  N="$(cast call "$RECEIVER" 'received()(uint64)' --rpc-url "$HYPEREVM_RPC_URL")"
  if [ "$N" != "0" ]; then
    echo "received $N ping(s)"
    cast logs --address "$RECEIVER" --from-block "$(( $(cast block-number --rpc-url "$HYPEREVM_RPC_URL") - 5000 ))" \
      'Pong(address,uint64,uint256,uint256)' --rpc-url "$HYPEREVM_RPC_URL"
    exit 0
  fi
  sleep 30
done
echo "no callback after 30 minutes" >&2
exit 1
