#!/usr/bin/env bash
# fix-counter-collision.sh — Diagnose and fix shared-counter collisions on MirrorChain
# Usage: ./scripts/fix-counter-collision.sh <contract_address> <slot_hex>
# See docs/ARCHITECTURE.md#shared-counter-collision for background.

set -euo pipefail

CONTRACT="${1:-}"
SLOT="${2:-}"

if [[ -z "$CONTRACT" || -z "$SLOT" ]]; then
  echo "Usage: $0 <contract_address> <slot_hex>"
  echo "Example: $0 0x58daec3116aae6D93017bAAea7749052E8a04fA7 0x8"
  exit 1
fi

# Load admin secret from .env
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$SCRIPT_DIR/../.env"
if [[ -f "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$ENV_FILE"
fi

if [[ -z "${ADMIN_SECRET:-}" ]]; then
  echo "ERROR: ADMIN_SECRET not set. Set it in $ENV_FILE or export it."
  exit 1
fi

LOCAL_RPC="http://127.0.0.1:9045"
UPSTREAM_RPC="http://127.0.0.1:8547"
CAST="/home/arise/.foundry/bin/cast"
TARGET="0x10000000000000000000000000"  # 2^100

echo "=== Shared-Counter Collision Diagnostic ==="
echo "Contract: $CONTRACT"
echo "Slot:     $SLOT"
echo ""

# Read local slot value
LOCAL_HEX=$(curl -sf -X POST "$LOCAL_RPC" \
  -H "Content-Type: application/json" \
  -d "{\"jsonrpc\":\"2.0\",\"method\":\"eth_getStorageAt\",\"params\":[\"$CONTRACT\",\"$SLOT\",\"latest\"],\"id\":1}" \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['result'])" 2>/dev/null || echo "ERROR")

if [[ "$LOCAL_HEX" == "ERROR" ]]; then
  echo "ERROR: Failed to read local slot"
  exit 1
fi

# Read upstream slot value
UPSTREAM_HEX=$(curl -sf -X POST "$UPSTREAM_RPC" \
  -H "Content-Type: application/json" \
  -d "{\"jsonrpc\":\"2.0\",\"method\":\"eth_getStorageAt\",\"params\":[\"$CONTRACT\",\"$SLOT\",\"latest\"],\"id\":1}" \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['result'])" 2>/dev/null || echo "ERROR")

if [[ "$UPSTREAM_HEX" == "ERROR" ]]; then
  echo "WARNING: Failed to read upstream slot (upstream may be down)"
  UPSTREAM_HEX="unknown"
fi

# Convert hex to decimal
hex_to_dec() {
  if command -v "$CAST" &>/dev/null; then
    "$CAST" to-dec "$1" 2>/dev/null || python3 -c "print(int('$1', 16))"
  else
    python3 -c "print(int('$1', 16))"
  fi
}

LOCAL_DEC=$(hex_to_dec "$LOCAL_HEX")
echo "Local value:    $LOCAL_HEX ($LOCAL_DEC)"

if [[ "$UPSTREAM_HEX" != "unknown" ]]; then
  UPSTREAM_DEC=$(hex_to_dec "$UPSTREAM_HEX")
  echo "Upstream value: $UPSTREAM_HEX ($UPSTREAM_DEC)"
else
  echo "Upstream value: (unavailable)"
fi

echo ""

# Check if already fixed (≥ 2^100)
TWO_POW_100=$(python3 -c "print(2**100)")
if python3 -c "import sys; sys.exit(0 if int('$LOCAL_DEC') >= $TWO_POW_100 else 1)" 2>/dev/null; then
  echo "Already fixed — local counter is at or above 2^100."
  echo "Current value: $LOCAL_DEC"
  exit 0
fi

echo "LOCAL COUNTER IS BELOW 2^100 — collision risk detected."
if [[ "$UPSTREAM_HEX" != "unknown" ]]; then
  if python3 -c "import sys; sys.exit(0 if int('$LOCAL_DEC') <= int('$UPSTREAM_DEC') else 1)" 2>/dev/null; then
    echo "WARNING: Local ($LOCAL_DEC) <= Upstream ($UPSTREAM_DEC) — ACTIVE COLLISION!"
  else
    echo "Local ($LOCAL_DEC) > Upstream ($UPSTREAM_DEC) — not yet colliding, but will eventually."
  fi
fi

echo ""
echo "Proposed fix: Set slot $SLOT to 2^100 ($TARGET)"
read -rp "Apply fix? [y/N] " confirm
if [[ "$confirm" != "y" && "$confirm" != "Y" ]]; then
  echo "Aborted."
  exit 0
fi

# Apply the fix
RESULT=$(curl -sf -X POST "$LOCAL_RPC" \
  -H "Content-Type: application/json" \
  -H "X-Mirror-Admin: $ADMIN_SECRET" \
  -d "{\"jsonrpc\":\"2.0\",\"method\":\"mirror_setStorageAt\",\"params\":[\"$CONTRACT\",\"$SLOT\",\"$TARGET\"],\"id\":1}" \
  | python3 -c "import sys,json; r=json.load(sys.stdin); print(r.get('result','ERROR'))" 2>/dev/null || echo "ERROR")

if [[ "$RESULT" != "true" ]]; then
  echo "ERROR: mirror_setStorageAt failed (result: $RESULT)"
  exit 1
fi

echo "Fix applied."

# Verify
VERIFY_HEX=$(curl -sf -X POST "$LOCAL_RPC" \
  -H "Content-Type: application/json" \
  -d "{\"jsonrpc\":\"2.0\",\"method\":\"eth_getStorageAt\",\"params\":[\"$CONTRACT\",\"$SLOT\",\"latest\"],\"id\":1}" \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['result'])" 2>/dev/null || echo "ERROR")

VERIFY_DEC=$(hex_to_dec "$VERIFY_HEX")
echo "Verified — slot $SLOT is now: $VERIFY_HEX ($VERIFY_DEC)"

if python3 -c "import sys; sys.exit(0 if int('$VERIFY_DEC') >= $TWO_POW_100 else 1)" 2>/dev/null; then
  echo "SUCCESS: Counter is at 2^100. Collision permanently resolved."
else
  echo "WARNING: Value does not match expected 2^100. Investigate manually."
  exit 1
fi
