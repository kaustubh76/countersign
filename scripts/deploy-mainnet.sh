#!/usr/bin/env bash
# COUNTERSIGN deploy-day kit for BNB Smart Chain (chain 56).
#
#   scripts/deploy-mainnet.sh
#       Read-only: balances, the deployer's nonce, a dry run (predicted addresses and cost), and the
#       standard-JSON inputs for BscScan's free "Verify & Publish" form in notes/verify/. Sends nothing.
#
#   CONFIRM_MAINNET=yes scripts/deploy-mainnet.sh --broadcast
#       Deploys SkillRegistry, Countersign and GuardedExecutor, verifies them on Sourcify, writes
#       DEPLOYMENTS[56], rebuilds the skill bundle, and prints the remaining steps. Set CONFIRM_MAINNET=yes
#       only after the project owner's explicit go-ahead for this broadcast.
#
# Keys come from .env (DEPLOYER_PRIVATE_KEY, ATTESTER_ADDRESS, optional BSC_RPC_URL). Nothing here prints them.
set -euo pipefail
export PATH="$HOME/.foundry/bin:$HOME/Library/pnpm:/opt/homebrew/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
say() { printf '%s\n' "$*"; }
die() { printf '✗ %s\n' "$*" >&2; exit 1; }

[ -f .env ] || die ".env is missing"
set -a; . ./.env; set +a
[ -n "${DEPLOYER_PRIVATE_KEY:-}" ] && [ -n "${ATTESTER_ADDRESS:-}" ] || die ".env needs DEPLOYER_PRIVATE_KEY and ATTESTER_ADDRESS"
RPC="${BSC_RPC_URL:-https://bsc-dataseed.bnbchain.org}"
[ "$(cast chain-id --rpc-url "$RPC")" = "56" ] || die "the RPC is not BNB Smart Chain (56)"
DEPLOYER=$(cast wallet address --private-key "$DEPLOYER_PRIVATE_KEY")

# 1. balances and nonce
DBAL=$(cast balance "$DEPLOYER" --rpc-url "$RPC" --ether)
ABAL=$(cast balance "$ATTESTER_ADDRESS" --rpc-url "$RPC" --ether)
NONCE=$(cast nonce "$DEPLOYER" --rpc-url "$RPC")
say "deployer $DEPLOYER  $DBAL BNB  (nonce $NONCE; fund about 0.003 BNB: ≈0.0003 to deploy, plus endorsing our anchor and headroom)"
say "attester $ATTESTER_ADDRESS  $ABAL BNB  (fund about 0.001 BNB for attest txs)"
[ "$NONCE" = "0" ] || say "! the deployer's nonce is $NONCE, not 0: the addresses will differ from the ones predicted in skills/countersign/countersign.json, which must then be updated before registering"

# 2. dry run
say "── dry run (simulation only) ──"
(cd contracts && forge script script/Deploy.s.sol --rpc-url "$RPC" 2>&1) | grep -E "^  (SkillRegistry|Countersign|GuardedExecutor)|Estimated (gas price|amount)" || die "the dry run failed"
rm -f contracts/deployments/56.json

# 3. standard-JSON inputs for BscScan's web form (compiler v0.8.30; settings are inside each file)
mkdir -p notes/verify
for c in SkillRegistry Countersign GuardedExecutor; do
  (cd contracts && forge verify-contract 0x0000000000000000000000000000000000000001 "src/$c.sol:$c" --chain 56 --show-standard-json-input) > "notes/verify/$c.standard-input.json"
done
say "BscScan form inputs: notes/verify/{SkillRegistry,Countersign,GuardedExecutor}.standard-input.json (compiler v0.8.30)"

if [ "${1:-}" != "--broadcast" ]; then
  say "Dry run only. Nothing was sent."
  exit 0
fi

# 4. broadcast, only with the explicit confirmation
[ "${CONFIRM_MAINNET:-}" = "yes" ] || die "refusing to broadcast: set CONFIRM_MAINNET=yes only after the explicit go-ahead"
node -e 'process.exit(Number(process.argv[1]) >= 0.0008 ? 0 : 1)' "$DBAL" || die "the deployer holds $DBAL BNB; fund it first"
say "── broadcasting to BNB Smart Chain ──"
(cd contracts && forge script script/Deploy.s.sol --rpc-url "$RPC" --broadcast --slow)
DEP="contracts/deployments/56.json"
[ -f "$DEP" ] || die "no $DEP after the broadcast"
get() { node -e 'const j=require(process.argv[1]);console.log(j[process.argv[2]])' "$ROOT/$DEP" "$1"; }
REG=$(get skillRegistry); CS=$(get countersign); EXE=$(get guardedExecutor); AGENT=$(get agentId); OWNER=$(get owner); ATT=$(get attester)
say "SkillRegistry $REG  Countersign $CS  GuardedExecutor $EXE"

# 5. Sourcify (keyless; it is also what lets anyone re-run RL4 on our contracts)
verify() { (cd contracts && forge verify-contract "$1" "$2" --chain 56 --verifier sourcify --constructor-args "$3" --watch) || say "! Sourcify verification of $2 failed; re-run: forge verify-contract $1 $2 --chain 56 --verifier sourcify --constructor-args $3"; }
verify "$REG" src/SkillRegistry.sol:SkillRegistry "$(cast abi-encode 'constructor(address,address,address)' "$AGENT" "$OWNER" "$ATT")"
verify "$CS" src/Countersign.sol:Countersign "$(cast abi-encode 'constructor(address,address)' "$AGENT" "$REG")"
verify "$EXE" src/GuardedExecutor.sol:GuardedExecutor "$(cast abi-encode 'constructor(address)' "$REG")"

# 6. DEPLOYMENTS[56], and the bundle (part of our skill's content hash: from here on it is frozen)
node scripts/patch-deployments.mjs "$DEP"
pnpm build:skill
# (an `a && b` list never trips set -e, so a failure has to stop the script explicitly)
pnpm -r test >/dev/null || die "the tests fail with DEPLOYMENTS[56]: fix them before committing anything"
say "✓ tests pass with DEPLOYMENTS[56]"

say ""
say "Next, in order:"
say "  1. git add packages/core/src/deployments.ts skills/countersign && git commit -m 'deploy: BNB Smart Chain' && git push"
say "  2. scripts/install-check.sh   (the installed skill must hash like the repo)"
say "  3. BscScan → Verify & Publish → Solidity (Standard-Json-Input), v0.8.30, for $REG, $CS, $EXE, with notes/verify/*.json"
say "  4. From kausty.ai (the publisher), after its preview and the owner's yes:"
say "     node skills/countersign/scripts/countersign.mjs register skills/countersign --uri https://github.com/kaustubh76/countersign/tree/\$(git rev-parse HEAD)/skills/countersign --from 0xFcB663BaA6A05e2582975D97558B76f38791B24f --json"
say "  5. The registry's owner (the deployer) endorses our anchor: node skills/countersign/scripts/countersign.mjs endorse <versionId> 0 --json, then cast send (go-ahead first)"
say "  6. pnpm attest <versionId> --from $ATT, push the report, then cast send from the attester key (go-ahead first)"
