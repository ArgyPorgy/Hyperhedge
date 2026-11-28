#!/usr/bin/env bash
# Deploys HyperHedge in dependency order:
#   1. HedgeReactive      Reactive mainnet (1597)  funded with REACT
#   2. HedgerFactory      HyperEVM (999)           pinned to the callback proxy and HedgeReactive
#   3. StrategyVault      Base (8453)              pinned to the factory and the Hedger init code hash
#   4. initVaults         Reactive mainnet         trusts the vault (one shot) and subscribes to it
# Addresses are recorded in deployments/${DEPLOYMENT:-mainnet}.json; finished steps are skipped on re-run.
#
# Required env: PRIVATE_KEY (deployer, funded with REACT, HYPE and Base ETH), ADMIN (vault admin, a Safe).
# Optional env: GUARDIAN, TREASURY, FEE_BPS, REACT_FUNDING, REACTIVE_RPC_URL, HYPEREVM_RPC_URL, BASE_RPC_URL.
#
# HyperEVM: deploying the factory (~5M gas) exceeds the 3M small-block limit. Before step 2, switch the deployer to big
# blocks with the HyperCore action {"type":"evmUserModify","usingBigBlocks":true} (see docs/DEPLOY.md), and switch
# it back afterwards. Hedger creation by users fits small blocks.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${PRIVATE_KEY:?set PRIVATE_KEY}"
: "${ADMIN:?set ADMIN (vault admin; a Safe)}"
export DEPLOYMENT="${DEPLOYMENT:-mainnet}"
REACTIVE_RPC_URL="${REACTIVE_RPC_URL:-https://mainnet-rpc.rnk.dev}"
HYPEREVM_RPC_URL="${HYPEREVM_RPC_URL:-https://rpc.hyperliquid.xyz/evm}"
BASE_RPC_URL="${BASE_RPC_URL:-https://mainnet.base.org}"
RECORD="deployments/${DEPLOYMENT}.json"
ZERO="0x0000000000000000000000000000000000000000"

read_record() { python3 -c "import json,sys; print(json.load(open('$RECORD'))['$1'])"; }
done_step() { [ "$(read_record "$1")" != "$ZERO" ]; }
log() { printf '\n== %s\n' "$*"; }

check_chain() {
  local got
  got="$(cast chain-id --rpc-url "$1")"
  [ "$got" = "$2" ] || { echo "RPC $1 is chain $got, expected $2" >&2; exit 1; }
}

check_chain "$REACTIVE_RPC_URL" 1597
check_chain "$HYPEREVM_RPC_URL" 999
check_chain "$BASE_RPC_URL" 8453

if done_step reactive; then
  log "1/4 HedgeReactive already at $(read_record reactive)"
else
  log "1/4 HedgeReactive on Reactive mainnet"
  forge script script/Deploy.s.sol:DeployReactive --rpc-url "$REACTIVE_RPC_URL" --broadcast --slow
fi
REACTIVE="$(read_record reactive)"

if done_step hedgerFactory; then
  log "2/4 HedgerFactory already at $(read_record hedgerFactory)"
else
  log "2/4 HedgerFactory on HyperEVM (deployer must be on big blocks)"
  PROXY=0x754120EC7a6eF81E4c5c835AA603C63Da64693E6
  USDC=0xb88339CB7199b77E23DB6E890353E22632Ba630f
  CDW=0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24
  [ -n "$(cast code "$PROXY" --rpc-url "$HYPEREVM_RPC_URL" | sed 's/^0x$//')" ] || { echo "callback proxy missing" >&2; exit 1; }
  OUT="$(forge create src/hyperevm/HedgerFactory.sol:HedgerFactory \
    --rpc-url "$HYPEREVM_RPC_URL" --private-key "$PRIVATE_KEY" --broadcast \
    --constructor-args "$PROXY" "$REACTIVE" "$USDC" "$CDW" 1 "$(cast keccak ETH)" 50000000)"
  echo "$OUT"
  FACTORY="$(echo "$OUT" | awk '/Deployed to:/ {print $3}')"
  HEDGER_FACTORY="$FACTORY" forge script script/Deploy.s.sol:VerifyHedgerFactory --rpc-url "$HYPEREVM_RPC_URL"
fi

if done_step vault; then
  log "3/4 StrategyVault already at $(read_record vault)"
else
  log "3/4 StrategyVault on Base"
  forge script script/Deploy.s.sol:DeployVault --rpc-url "$BASE_RPC_URL" --broadcast --slow
fi

INITIALIZED="$(cast call "$REACTIVE" 'vaultsInitialized()(bool)' --rpc-url "$REACTIVE_RPC_URL")"
if [ "$INITIALIZED" = "true" ]; then
  log "4/4 vault already trusted on HedgeReactive"
else
  log "4/4 initVaults on Reactive mainnet"
  forge script script/Deploy.s.sol:InitVaults --rpc-url "$REACTIVE_RPC_URL" --broadcast --slow
fi

log "deployed"
cat "$RECORD"
