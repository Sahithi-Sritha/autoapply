#!/usr/bin/env bash
#
# Configure the Telegram bot webhook and Lambda environment variables so:
#   1. Sending any job URL to your bot auto-applies via GitHub Actions.
#   2. Auto-apply results & needs-review prompts arrive on Telegram.
#
#   bash scripts/setup-telegram.sh
#
set -euo pipefail

REGION=us-east-1
FUNCTION=find-jobs-api

die() { echo "ERROR: $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

have aws || die "aws CLI not found (run this in AWS Cloud Shell)"
have python3 || die "python3 not found"
have curl || die "curl not found"

umask 077
env_json=$(mktemp)
trap 'rm -f "$env_json"' EXIT

printf "1. Paste your Telegram Bot Token (from @BotFather): " >&2
read -rs BOT_TOKEN
echo >&2
[ -n "$BOT_TOKEN" ] || die "Bot token is required"

echo "Checking bot identity..."
ME=$(curl -sS "https://api.telegram.org/bot${BOT_TOKEN}/getMe")
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d.get("ok"), d; print("  Bot: @" + d["result"]["username"])' "$ME"

echo "Trying to detect your chat ID (send any message like 'hi' to the bot first if empty)..."
UPDATES=$(curl -sS "https://api.telegram.org/bot${BOT_TOKEN}/getUpdates")
DETECTED_CHAT=$(python3 -c '
import json, sys
d = json.loads(sys.argv[1])
chats = [str(u["message"]["chat"]["id"]) for u in d.get("result", []) if u.get("message", {}).get("chat", {}).get("id")]
print(chats[-1] if chats else "")
' "$UPDATES" || true)

if [ -n "$DETECTED_CHAT" ]; then
  printf "2. Detected TELEGRAM_CHAT_ID=%s — press Enter to use it or type another: " "$DETECTED_CHAT" >&2
  read -r INPUT_CHAT || true
  CHAT_ID="${INPUT_CHAT:-$DETECTED_CHAT}"
else
  printf "2. Enter your TELEGRAM_CHAT_ID (numeric): " >&2
  read -r CHAT_ID
fi
[ -n "$CHAT_ID" ] || die "TELEGRAM_CHAT_ID is required"

WEBHOOK_SECRET=$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')

echo "Updating Lambda ${FUNCTION} environment..."
aws lambda get-function-configuration --region "$REGION" --function-name "$FUNCTION" \
  --query 'Environment.Variables' --output json > "$env_json"

LAMBDA_URL=$(aws lambda get-function-url-config --region "$REGION" --function-name "$FUNCTION" --query 'FunctionUrl' --output text)
WEBHOOK_URL="${LAMBDA_URL%/}/api/telegram/webhook"

python3 - "$env_json" "$BOT_TOKEN" "$CHAT_ID" "$WEBHOOK_SECRET" <<'PY'
import json, sys
path, token, chat_id, secret = sys.argv[1:5]
env = json.load(open(path)) or {}
env["TELEGRAM_BOT_TOKEN"] = token
env["TELEGRAM_CHAT_ID"] = chat_id
env["TELEGRAM_WEBHOOK_SECRET"] = secret
json.dump({"Variables": env}, open(path, "w"))
PY

aws lambda update-function-configuration --region "$REGION" --function-name "$FUNCTION" \
  --environment "file://${env_json}" >/dev/null
aws lambda wait function-updated --region "$REGION" --function-name "$FUNCTION"

echo "Registering Telegram webhook at ${WEBHOOK_URL}..."
RES=$(curl -sS -X POST "https://api.telegram.org/bot${BOT_TOKEN}/setWebhook" \
  -H "content-type: application/json" \
  -d "{\"url\":\"${WEBHOOK_URL}\",\"secret_token\":\"${WEBHOOK_SECRET}\"}")
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d.get("ok"), d; print("  Webhook registered:", d.get("description"))' "$RES"

echo
echo "Done! Also add these two GitHub Actions secrets in your repo settings:"
echo "  TELEGRAM_BOT_TOKEN = (the token you pasted)"
echo "  TELEGRAM_CHAT_ID   = ${CHAT_ID}"
echo
echo "Now send /help or any job link to your bot on Telegram!"
