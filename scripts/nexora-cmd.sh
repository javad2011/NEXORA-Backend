#!/data/data/com.termux/files/usr/bin/bash
# nexora-cmd: Send a terminal command to the NEXORA Execution Device (Redmi Note 10 Pro)
# Usage: nexora-cmd "command" [--device <device-id>] [--fallback]
# Requires: jq, curl (and optionally websocat for WebSocket mode)

set -euo pipefail
umask 077

# --- Configuration ---
NEXORA_DIR="${HOME}/.nexora"
TOKEN_FILE="${NEXORA_DIR}/device_token"
URL_FILE="${NEXORA_DIR}/backend_url"
DEVICE_FILE="${NEXORA_DIR}/executor_device_id"

BACKEND_URL=""
if [ -f "$URL_FILE" ]; then
  BACKEND_URL="$(cat "$URL_FILE" | tr -d '[:space:]')"
fi
if [ -z "$BACKEND_URL" ]; then
  BACKEND_URL="https://nexora-backend-gc8v.onrender.com"
fi
# Drop a trailing slash so endpoint paths do not contain a double slash.
BACKEND_URL="${BACKEND_URL%/}"

# Convert https to wss for WebSocket
WS_URL="${BACKEND_URL/https:/wss:}"
WS_URL="${WS_URL/http:/ws:}"

DEVICE_ID=""
if [ -f "$DEVICE_FILE" ]; then
  DEVICE_ID="$(cat "$DEVICE_FILE" | tr -d '[:space:]')"
fi

FALLBACK=0
COMMAND=""

# --- Parse arguments ---
while [ $# -gt 0 ]; do
  case "$1" in
    --device)
      DEVICE_ID="$2"
      shift 2
      ;;
    --fallback)
      FALLBACK=1
      shift
      ;;
    --url)
      BACKEND_URL="$2"
      WS_URL="${BACKEND_URL/https:/wss:}"
      WS_URL="${WS_URL/http:/ws:}"
      shift 2
      ;;
    *)
      if [ -z "$COMMAND" ]; then
        COMMAND="$1"
      else
        COMMAND="$COMMAND $1"
      fi
      shift
      ;;
  esac
done

if [ -z "$COMMAND" ]; then
  echo "Usage: nexora-cmd \"command\" [--device <device-id>] [--fallback]"
  echo "Example: nexora-cmd \"ls -la /sdcard\""
  exit 1
fi

if [ -z "$DEVICE_ID" ]; then
  echo "Error: No executor device ID configured."
  echo "Set it with: echo '<device-id>' > ${DEVICE_FILE}"
  echo "Or use: nexora-cmd --device <device-id> \"command\""
  exit 1
fi

if [ ! -f "$TOKEN_FILE" ]; then
  echo "Error: Device token not found at ${TOKEN_FILE}"
  echo "Store it securely with: mkdir -p ${NEXORA_DIR} && chmod 700 ${NEXORA_DIR}"
  echo "Then write the token: printf '%s' '<token>' > ${TOKEN_FILE} && chmod 600 ${TOKEN_FILE}"
  exit 1
fi

# Private Termux storage: restrict permissions.
mkdir -p "$NEXORA_DIR"
chmod 700 "$NEXORA_DIR" 2>/dev/null || true
chmod 600 "$TOKEN_FILE" 2>/dev/null || true

TOKEN="$(cat "$TOKEN_FILE" | tr -d '[:space:]')"

# A device token is 32 bytes encoded as base64url = 43 characters (no padding).
# A shorter value is usually a truncated copy; fail early without exposing it.
if [ "${#TOKEN}" -ne 43 ]; then
  echo "Error: device token has ${#TOKEN} characters; expected 43. Re-pair this device to obtain a full token."
  exit 1
fi

# The executor device id must be the device's UUID (the "id" field returned by
# GET /api/v1/devices), not its deviceUid. A wrong value makes the backend
# reject the request with "Request validation failed".
if ! printf '%s' "$DEVICE_ID" | grep -Eq '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'; then
  echo "Error: executor device ID is not a valid UUID: ${DEVICE_ID}"
  echo "Use the device's 'id' (UUID) from GET /api/v1/devices, not its deviceUid."
  exit 1
fi

# Generate a request ID
REQUEST_ID="req-$(date +%s)-$$"

# Record submission timestamp (ms)
SUBMIT_TS=$(date +%s%3N 2>/dev/null || echo "$(($(date +%s) * 1000))")

# --- WebSocket mode ---
run_websocket() {
  if ! command -v websocat >/dev/null 2>&1; then
    echo "[info] websocat not found, falling back to HTTP polling"
    return 1
  fi

  local ws_endpoint="${WS_URL}/api/v1/devices/${DEVICE_ID}/terminal/stream"

  # Build the command JSON
  local cmd_json
  cmd_json=$(jq -n \
    --arg cmd "$COMMAND" \
    --arg dev "$DEVICE_ID" \
    --arg rid "$REQUEST_ID" \
    --argjson ts "$SUBMIT_TS" \
    '{type: "command", command: $cmd, targetDeviceId: $dev, requestId: $rid, clientTimestamp: $ts}')

  echo "[queued] sending command via WebSocket (secure handshake)..."

  local input_file out_file
  input_file=$(mktemp)
  out_file=$(mktemp)
  chmod 600 "$input_file" "$out_file"
  # Secure handshake: token is sent in the first message, never in the URL.
  printf '%s\n' "{\"type\":\"auth\",\"token\":\"${TOKEN}\"}" > "$input_file"
  printf '%s\n' "$cmd_json" >> "$input_file"

  # Keep stdin open so the connection stays alive until the result arrives.
  (
    cat "$input_file"
    sleep 300
  ) | timeout 310 websocat "$ws_endpoint" > "$out_file" 2>/dev/null &
  local ws_pid=$!

  # Wait for a result message (or timeout).
  local waited=0
  while [ $waited -lt 300 ]; do
    if grep -q '"type":"result"' "$out_file" 2>/dev/null; then
      break
    fi
    if ! kill -0 "$ws_pid" 2>/dev/null; then
      break
    fi
    sleep 1
    waited=$((waited + 1))
  done

  kill "$ws_pid" 2>/dev/null || true
  wait "$ws_pid" 2>/dev/null || true

  local output
  output=$(cat "$out_file" 2>/dev/null)
  rm -f "$input_file" "$out_file"

  # Parse queued response
  local queued_line
  queued_line=$(echo "$output" | grep '"type":"queued"' | head -1)
  if [ -n "$queued_line" ]; then
    RUN_ID=$(echo "$queued_line" | jq -r '.runId // empty')
    echo "[queued] runId=${RUN_ID}"
  else
    # auth failure or queue failure
    echo "$output" | grep '"type":"error"' | head -1 | jq -r '.message // "unknown error"' 2>/dev/null
    return 1
  fi

  # Print stdout chunks
  echo "$output" | while IFS= read -r line; do
    local msg_type
    msg_type=$(echo "$line" | jq -r '.type // empty' 2>/dev/null)
    case "$msg_type" in
      stdout)
        echo "$line" | jq -r '.chunk // empty' 2>/dev/null | tr -d '\n'
        ;;
      stderr)
        echo "$line" | jq -r '.chunk // empty' 2>/dev/null | tr -d '\n' >&2
        ;;
    esac
  done

  # Print result
  local result_line
  result_line=$(echo "$output" | grep '"type":"result"' | head -1)
  if [ -n "$result_line" ]; then
    local status exit_code
    status=$(echo "$result_line" | jq -r '.status // "unknown"')
    exit_code=$(echo "$result_line" | jq -r '.exitCode // "null"')
    echo ""
    echo "[${status}] exit code ${exit_code}"

    local stdout stderr
    stdout=$(echo "$result_line" | jq -r '.stdout // ""')
    stderr=$(echo "$result_line" | jq -r '.stderr // ""')
    if [ -n "$stdout" ]; then
      echo "--- stdout ---"
      echo "$stdout"
    fi
    if [ -n "$stderr" ]; then
      echo "--- stderr ---"
      echo "$stderr"
    fi

    echo "--- timings ---"
    local sub queue del exec res
    sub=$(echo "$result_line" | jq -r '.timings.submissionMs // "—"' 2>/dev/null)
    # submissionMs is in queued message, not result; pull from queued_line
    sub=$(echo "$queued_line" | jq -r '.timings.submissionMs // "—"' 2>/dev/null)
    queue=$(echo "$queued_line" | jq -r '.timings.queueMs // "—"' 2>/dev/null)
    del=$(echo "$result_line" | jq -r '.timings.deliveryMs // "—"' 2>/dev/null)
    exec=$(echo "$result_line" | jq -r '.timings.executionMs // "—"' 2>/dev/null)
    res=$(echo "$result_line" | jq -r '.timings.resultDeliveryMs // "—"' 2>/dev/null)
    echo "  Submission:      ${sub} ms"
    echo "  Backend queue:   ${queue} ms"
    echo "  Delivery:        ${del} ms"
    echo "  Termux exec:     ${exec} ms"
    echo "  Result delivery: ${res} ms"
  fi

  return 0
}

# --- HTTP fallback mode ---
run_http() {
  echo "[info] Using HTTP polling fallback"

  # Submit command (device token accepted via x-device-token or Authorization Bearer)
  local submit_resp
  submit_resp=$(curl -s -X POST "${BACKEND_URL}/api/v1/devices/${DEVICE_ID}/terminal" \
    -H "x-device-token: ${TOKEN}" \
    -H "Content-Type: application/json" \
    -d "{\"command\": $(echo "$COMMAND" | jq -Rs .)}" 2>/dev/null)

  RUN_ID=$(echo "$submit_resp" | jq -r '.id // empty')
  if [ -z "$RUN_ID" ]; then
    RUN_ID=$(echo "$submit_resp" | jq -r '.runId // empty')
  fi
  if [ -z "$RUN_ID" ]; then
    echo "[error] Failed to queue command"
    echo "$submit_resp" | jq -r '.error.message // .message // "unknown error"' 2>/dev/null
    echo "$submit_resp" | jq -r '.error.details[]? | "  - \(.path): \(.message)"' 2>/dev/null
    return 1
  fi

  echo "[queued] runId=${RUN_ID} (HTTP fallback)"

  # Poll for result
  local max_polls=150
  local poll_count=0
  while [ $poll_count -lt $max_polls ]; do
    sleep 2
    poll_count=$((poll_count + 1))

    local poll_resp
    poll_resp=$(curl -s "${BACKEND_URL}/api/v1/devices/${DEVICE_ID}/terminal/${RUN_ID}" \
      -H "x-device-token: ${TOKEN}" 2>/dev/null)

    local status
    status=$(echo "$poll_resp" | jq -r '.status // "pending"')

    if [ "$status" = "completed" ] || [ "$status" = "failed" ]; then
      local exit_code stdout stderr
      exit_code=$(echo "$poll_resp" | jq -r '.exitCode // "null"')
      stdout=$(echo "$poll_resp" | jq -r '.stdout // ""')
      stderr=$(echo "$poll_resp" | jq -r '.stderr // ""')

      echo "[${status}] exit code ${exit_code}"

      if [ -n "$stdout" ]; then
        echo "--- stdout ---"
        echo "$stdout"
      fi
      if [ -n "$stderr" ]; then
        echo "--- stderr ---"
        echo "$stderr"
      fi

      echo "--- timings ---"
      echo "  (HTTP fallback: polling-based, timing precision limited)"
      return 0
    fi
  done

  echo "[timeout] No result after 5 minutes"
  return 1
}

# --- Main ---
RUN_ID=""

if [ "$FALLBACK" -eq 1 ]; then
  run_http
else
  if ! run_websocket; then
    echo "[info] WebSocket failed, trying HTTP fallback..."
    run_http
  fi
fi
