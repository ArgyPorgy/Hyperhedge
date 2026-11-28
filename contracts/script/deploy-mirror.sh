#!/usr/bin/env bash
# Lasna mirror: the same HedgeReactive on Lasna (5318007) watching a Base Sepolia vault and calling back to a
# MirrorHedgerFactory on Base Sepolia. Produces a second, testnet set of loop hashes; HyperCore is simulated.
#
# Required env: PRIVATE_KEY funded with lREACT on Lasna and ETH on Base Sepolia
#   (lREACT: send Sepolia ETH to the faucet 0x2afaFD298b23b62760711756088F75B7409f5967 on Base Sepolia, 1 ETH = 100 lREACT).
# Optional env: LASNA_RPC_URL, BASE_SEPOLIA_RPC_URL, SWAPS.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${PRIVATE_KEY:?set PRIVATE_KEY}"
export DEPLOYMENT=mirror
LASNA_RPC_URL="${LASNA_RPC_URL:-https://lasna-rpc.rnk.dev}"
BASE_SEPOLIA_RPC_URL="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
RECORD="deployments/mirror.json"
ZERO="0x0000000000000000000000000000000000000000"
read_record() { python3 -c "import json; print(json.load(open('$RECORD'))['$1'])"; }
log() { printf '\n== %s\n' "$*"; }

[ "$(cast chain-id --rpc-url "$LASNA_RPC_URL")" = "5318007" ] || { echo "not Lasna" >&2; exit 1; }
[ "$(cast chain-id --rpc-url "$BASE_SEPOLIA_RPC_URL")" = "84532" ] || { echo "not Base Sepolia" >&2; exit 1; }

if [ "$(read_record reactive)" = "$ZERO" ]; then
  log "1/5 HedgeReactive on Lasna (callbacks to Base Sepolia)"
  DEST_CHAIN_ID=84532 REACT_FUNDING="${REACT_FUNDING:-2000000000000000000}" \
    forge script script/Deploy.s.sol:DeployReactive --rpc-url "$LASNA_RPC_URL" --broadcast --slow
fi

if [ "$(read_record vault)" = "$ZERO" ]; then
  log "2/5 mirror pool, MirrorHedgerFactory and vault on Base Sepolia"
  forge script script/Mirror.s.sol:DeployMirrorOrigin --rpc-url "$BASE_SEPOLIA_RPC_URL" --broadcast --slow
fi

REACTIVE="$(read_record reactive)"
if [ "$(cast call "$REACTIVE" 'vaultsInitialized()(bool)' --rpc-url "$LASNA_RPC_URL")" != "true" ]; then
  log "3/5 initVaults on Lasna"
  ORIGIN_CHAIN_ID=84532 ORIGIN_NPM=0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2 \
    forge script script/Deploy.s.sol:InitVaults --rpc-url "$LASNA_RPC_URL" --broadcast --slow
fi

log "4/5 test strategy on Base Sepolia"
forge script script/Mirror.s.sol:MirrorStrategy --rpc-url "$BASE_SEPOLIA_RPC_URL" --broadcast --slow

log "5/5 swaps that cross the band (each is one loop: Base Sepolia -> Lasna -> Base Sepolia)"
sleep 30
SWAPS="${SWAPS:-10}" forge script script/Mirror.s.sol:MirrorSwaps --rpc-url "$BASE_SEPOLIA_RPC_URL" --broadcast --slow

cat "$RECORD"
