#!/usr/bin/env bash
#
# Configure the Lambda's environment, bucket and timeout from AWS Cloud Shell.
#
#   bash scripts/configure-aws.sh            # report, ask for what is missing, apply
#   bash scripts/configure-aws.sh --check    # report only; changes nothing
#
# Why this exists: `aws lambda update-function-configuration --environment` REPLACES the
# whole environment map, so a hand-written one silently drops whatever it forgot — the
# database password included. This reads the current map, merges, and shows the before
# and after NAME lists so a disappearance is visible.
#
# It never prints a value it read or was given: only names, and for a few, the length.
# The merge goes through a 0600 temp file, so no secret lands in a command line, in
# `ps`, or in the shell history.
#
# Needs: the aws CLI with lambda/iam/s3 permissions, python3, bash. Both are in Cloud
# Shell. Idempotent: running it twice changes nothing the second time.
set -euo pipefail

REGION=us-east-1
FUNCTION=find-jobs-api
ROLE=find-jobs-api-role
SITE=https://jobs.ypatodkar.com
CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1

die() { echo "ERROR: $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

have aws || die "the aws CLI is not on PATH (run this inside AWS Cloud Shell)"
have python3 || die "python3 is not on PATH"

umask 077
env_json=$(mktemp)
kv_file=$(mktemp)
trap 'rm -f "$env_json" "$kv_file"' EXIT

# ---- who am I ----------------------------------------------------------------------
ACCOUNT=$(aws sts get-caller-identity --query Account --output text) || die "no working AWS credentials"
ARN=$(aws sts get-caller-identity --query Arn --output text)
echo "Account: $ACCOUNT"
echo "Caller:  $ARN"

# ---- what the Lambda has now (names only) -----------------------------------------
echo
echo "Reading ${FUNCTION} in ${REGION}..."
aws lambda get-function-configuration --region "$REGION" --function-name "$FUNCTION" \
  --query 'Environment.Variables' --output json > "$env_json" 2>/dev/null \
  || die "could not read ${FUNCTION} — wrong region, wrong name, or no lambda:GetFunctionConfiguration"

python3 - "$env_json" <<'PY'
import json, sys
try:
    env = json.load(open(sys.argv[1])) or {}
except Exception:
    env = {}
env = env if isinstance(env, dict) else {}
print(f"Set now: {len(env)} variables")
for key in sorted(env):
    value = env[key]
    shown = f"{len(str(value))} chars" if key.endswith(("KEY", "PASSWORD", "TOKEN")) else "set"
    print(f"  {key}: {shown}")
PY

TIMEOUT=$(aws lambda get-function-configuration --region "$REGION" --function-name "$FUNCTION" \
  --query Timeout --output text)
echo "Timeout: ${TIMEOUT}s (the API needs 90)"

# ---- what is missing ---------------------------------------------------------------
# name|question|secret?  (1 = never echo what is typed)
REQUIRED=(
  "GOOGLE_CLIENT_ID|Google web client ID (ends in .apps.googleusercontent.com)|0"
  "GEMINI_API_KEY|Gemini API key for matching & ATS keyword tailoring|1"
  "TYPESAFE_API_KEY|TypeSafe/Jev API key (press Enter to skip if you use Gemini instead)|1"
  "PGHOST|Postgres host|0"
  "PGPORT|Postgres port|0"
  "PGUSER|Postgres user|0"
  "PGPASSWORD|Postgres password|1"
  "PGDATABASE|Postgres database|0"
  "GH_REPO|GitHub owner/repo for Auto-apply & Scrape dispatch (e.g. user/jobautoapply)|0"
  "GH_SCRAPE_TOKEN|GitHub token with actions:write for dispatching workflows|1"
  "SCRAPE_ADMIN_KEY|Admin key protecting /api/apply and /api/scrape|1"
)

missing_from_env() { python3 -c '
import json,sys
env=json.load(open(sys.argv[1])) or {}
print("" if env.get(sys.argv[2]) else "missing")
' "$env_json" "$1"; }

ask() {
  local name="$1" question="$2" secret="$3" answer=""
  if [ -n "$(missing_from_env "$name")" ]; then
    if [ -n "${!name:-}" ]; then
      answer="${!name}"          # already exported in this shell: use it, never echo it
    elif [ "$CHECK_ONLY" = "1" ]; then
      echo "  $name: MISSING"
      return 0
    else
      if [ "$secret" = "1" ]; then
        printf '%s (input hidden, Enter to skip): ' "$name — $question" >&2
        read -rs answer || true
        echo >&2
      else
        printf '%s — %s (Enter to skip): ' "$name" "$question" >&2
        read -r answer || true
      fi
    fi
    [ -n "$answer" ] || { echo "  $name: still missing"; return 0; }
    printf '%s=%s\n' "$name" "$answer" >> "$kv_file"
    echo "  $name: collected"
  else
    echo "  $name: already set"
  fi
}

echo
echo "Checking the values the API needs:"
for row in "${REQUIRED[@]}"; do
  IFS='|' read -r name question secret <<< "$row"
  ask "$name" "$question" "$secret"
done

# The two that are the same on every deployment.
printf 'PGSSL=on\n' >> "$kv_file"
printf 'SITE_ORIGIN=%s\n' "$SITE" >> "$kv_file"

# Gemini retired gemini-2.5-flash-lite for new users (404 on every call). Force the
# current model even when an older value is already on the Lambda.
if [ "$CHECK_ONLY" != "1" ]; then
  current_model=$(python3 -c 'import json,sys;print((json.load(open(sys.argv[1])) or {}).get("GEMINI_MODEL",""))' "$env_json")
  if [ -z "$current_model" ] || [ "$current_model" = "gemini-2.5-flash-lite" ]; then
    printf 'GEMINI_MODEL=gemini-3.5-flash-lite\n' >> "$kv_file"
    echo "  GEMINI_MODEL: set to gemini-3.5-flash-lite (gemini-2.5-flash-lite was retired)"
  fi
fi

# Auto-generate VAPID keys for PWA mobile Web Push if not already set on Lambda.
if [ "$CHECK_ONLY" != "1" ] && { [ -n "$(missing_from_env VAPID_PUBLIC_KEY)" ] || [ -n "$(missing_from_env VAPID_PRIVATE_KEY)" ]; }; then
  if have node; then
    echo "  VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY: generating P-256 keypair for mobile push..."
    node -e '
      const fs = require("fs");
      const crypto = require("crypto");
      const ecdh = crypto.createECDH("prime256v1");
      ecdh.generateKeys();
      fs.appendFileSync(process.argv[1],
        `VAPID_PUBLIC_KEY=${ecdh.getPublicKey().toString("base64url")}\n` +
        `VAPID_PRIVATE_KEY=${ecdh.getPrivateKey().toString("base64url")}\n`
      );
    ' "$kv_file"
  else
    echo "  VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY: skipped (node not on PATH)"
  fi
fi

if [ "$CHECK_ONLY" = "1" ]; then
  echo
  echo "--check: nothing was changed. Re-run without --check to apply."
  exit 0
fi

# ---- merge, then write -------------------------------------------------------------
echo
echo "Merging into the current environment (nothing already set is removed)..."
BEFORE=$(python3 -c 'import json,sys; print("\n".join(sorted(json.load(open(sys.argv[1])) or {})))' "$env_json")

python3 - "$env_json" "$kv_file" <<'PY'
import json, sys
path, kv = sys.argv[1], sys.argv[2]
env = json.load(open(path)) or {}
for line in open(kv):
    line = line.rstrip("\n")
    if not line or "=" not in line:
        continue
    key, value = line.split("=", 1)
    if key and value:
        env[key] = value
json.dump({"Variables": env}, open(path, "w"))
PY

aws lambda update-function-configuration --region "$REGION" --function-name "$FUNCTION" \
  --environment "file://${env_json}" --timeout 90 \
  --query '{Status:LastUpdateStatus,Timeout:Timeout}' --output json >/dev/null
aws lambda wait function-updated --region "$REGION" --function-name "$FUNCTION"

AFTER=$(aws lambda get-function-configuration --region "$REGION" --function-name "$FUNCTION" \
  --query 'Environment.Variables' --output json > "$env_json"; \
  python3 -c 'import json,sys; print("\n".join(sorted(json.load(open(sys.argv[1])) or {})))' "$env_json")

echo
echo "Variables before → after:"
REMOVED=$(comm -23 <(printf '%s\n' "$BEFORE") <(printf '%s\n' "$AFTER") || true)
ADDED=$(comm -13 <(printf '%s\n' "$BEFORE") <(printf '%s\n' "$AFTER") || true)
[ -n "$ADDED" ] && echo "$ADDED" | sed 's/^/  + /'
[ -n "$REMOVED" ] && { echo "$REMOVED" | sed 's/^/  - /'; die "a variable disappeared — fix it before going on"; }
echo "  $(printf '%s\n' "$AFTER" | wc -l | tr -d ' ') variables set, none removed"

# ---- the resume bucket -------------------------------------------------------------
if [ -f scripts/setup-resume-bucket.sh ]; then
  echo
  echo "Resume bucket (scripts/setup-resume-bucket.sh; idempotent)..."
  # Run from the repo root: the script resolves its paths from its own location, but a
  # VPC/S3 permission problem here must not hide the verification below.
  if ! bash scripts/setup-resume-bucket.sh; then
    echo "  that step failed — the environment above is already saved; fix the bucket and re-run"
  fi
else
  echo
  echo "Not run: scripts/setup-resume-bucket.sh (start this from the repo root for that step)"
fi

# ---- verify ------------------------------------------------------------------------
echo
echo "Checking the public API..."
CONFIG=$(curl -s --max-time 15 "${SITE}/api/auth/config" || true)
echo "  /api/auth/config → ${CONFIG:-<no answer>}"
case "$CONFIG" in
  *'"clientId":"'*|*'"clientId":null'*) ;;
  *) echo "  (that is not the API answering — check the site is up)" ;;
esac

RESUMES=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "${SITE}/api/resumes" || true)
echo "  /api/resumes → HTTP ${RESUMES} (401 when signed out is correct)"

STATUS=$(aws lambda get-function-configuration --region "$REGION" --function-name "$FUNCTION" \
  --query 'LastUpdateStatus' --output text)
echo "  LastUpdateStatus → ${STATUS}"

echo
echo "Done. If clientId is still null, the value reached the function but not the code:"
echo "  aws logs tail /aws/lambda/${FUNCTION} --region ${REGION} --since 10m"
