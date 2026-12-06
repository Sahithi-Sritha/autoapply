#!/usr/bin/env bash
#
# One-off migration helper: deploy the export action to the Lambda and run it.
#
#   bash scripts/export-aws.sh          # export every table, print the JSON
#   bash scripts/export-aws.sh smoke    # run the Lambda's connectivity smoke test
#
# Prints the export JSON at the end (per-table row counts + presigned S3 URLs,
# valid 1 h). Safe to re-run: the export is idempotent.
set -euo pipefail

FUNCTION=find-jobs-api
ACTION='{"releaseAction":"export"}'
OUT=/tmp/export.json
if [ "${1:-}" = smoke ]; then
  ACTION='{"releaseAction":"smoke"}'
  OUT=/tmp/smoke.json
fi

cd "$(dirname "$0")/.."

[ -f aws/lambda/package-lock.json ] || { echo "run me from inside the cloned repo"; exit 1; }
aws sts get-caller-identity --query Account --output text >/dev/null || { echo "no AWS credentials here"; exit 1; }

echo "== installing lambda dependencies"
npm ci --silent --prefix aws/lambda

echo "== packaging aws/function.zip"
node scripts/package-api.js

echo "== deploying to $FUNCTION"
aws lambda update-function-code --function-name "$FUNCTION" --zip-file fileb://aws/function.zip --query LastUpdateStatus --output text
aws lambda wait function-updated-v2 --function-name "$FUNCTION"
echo "deployed."

echo "== running the $([ "${1:-}" = smoke ] && echo smoke test || echo export)"
aws lambda invoke --function-name "$FUNCTION" --cli-binary-format raw-in-base64-out \
  --payload "$ACTION" "$OUT" --query StatusCode --output text

echo "== result — copy everything below into the chat"
cat "$OUT"
