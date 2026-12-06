#!/usr/bin/env bash
#
# One-off migration helper: deploy the export action to the Lambda and run it.
#
#   bash scripts/export-aws.sh
#
# Prints the export JSON at the end (per-table row counts + presigned S3 URLs,
# valid 1 h). Safe to re-run: the export is idempotent.
set -euo pipefail

FUNCTION=find-jobs-api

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

echo "== running the export (reads every table from RDS, uploads to S3)"
aws lambda invoke --function-name "$FUNCTION" --cli-binary-format raw-in-base64-out \
  --payload '{"releaseAction":"export"}' /tmp/export.json --query StatusCode --output text

echo "== export result — copy everything below into the chat"
cat /tmp/export.json
