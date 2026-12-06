#!/usr/bin/env bash
#
# Configure CloudFront to route dynamic /api/* paths to the Lambda Function URL
# while keeping static /api/*.json assets on S3.
#
#   bash scripts/configure-cloudfront.sh            # add/update Lambda origin & behaviors
#   bash scripts/configure-cloudfront.sh --check    # report current routing; changes nothing
#
# Why this exists: S3 returns HTTP 403 for POST requests (/api/apply) and missing
# dynamic paths (/api/auth/config). Routing those exact dynamic paths through
# CloudFront to the Lambda Function URL keeps session cookies first-party and fixes
# 403/missing-sign-in on the CloudFront distribution.
set -euo pipefail

REGION=us-east-1
FUNCTION=find-jobs-api
DIST_ID="${CLOUDFRONT_DIST_ID:-E2UWC3H0KQG837}"

# CloudFront is a global service: pin every cloudfront call to us-east-1 so a
# non-default Cloud Shell region cannot return an empty managed-policy list.
cf() { aws cloudfront --region "$REGION" "$@"; }
CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1

die() { echo "ERROR: $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

have aws || die "the aws CLI is not on PATH (run this inside AWS Cloud Shell)"
have python3 || die "python3 is not on PATH"

umask 077
cfg_json=$(mktemp)
out_json=$(mktemp)
pol_json=$(mktemp)
orp_json=$(mktemp)
trap 'rm -f "$cfg_json" "$out_json" "$pol_json" "$orp_json"' EXIT

LAMBDA_URL=$(aws lambda get-function-url-config --region "$REGION" --function-name "$FUNCTION" --query 'FunctionUrl' --output text 2>/dev/null || true)
[ -n "$LAMBDA_URL" ] || die "could not read FunctionUrl for ${FUNCTION} in ${REGION}"
LAMBDA_HOST=$(python3 -c 'import sys,urllib.parse; print(urllib.parse.urlparse(sys.argv[1]).hostname)' "$LAMBDA_URL")

# Look the managed policies up by name from the full list: some CLI builds answer
# `--type managed` with an empty Items list, so do not depend on the filter.
find_policy_id() {  # <json-file> <name-list-file> <policy-name>
  python3 - "$1" "$2" "$3" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception as exc:
    print(f"__ERROR__ unparsable policy list: {exc}"); raise SystemExit
for key in ("CachePolicyList", "OriginRequestPolicyList"):
    items = (d.get(key) or {}).get("Items") or []
    ids = [i["CachePolicy" if key == "CachePolicyList" else "OriginRequestPolicy"]["Id"]
           for i in items if i.get("CachePolicy", i.get("OriginRequestPolicy", {})).get("Name") == sys.argv[3]]
    if ids:
        print(ids[0]); raise SystemExit
print("__NONE__")
PY
}

cf list-cache-policies --output json > "$pol_json" 2>"$pol_json.err" \
  || die "list-cache-policies failed: $(cat "$pol_json.err")"
CACHE_DISABLED_ID=$(find_policy_id "$pol_json" /dev/null Managed-CachingDisabled)
[ "$CACHE_DISABLED_ID" = "__ERROR__"* ] 2>/dev/null && die "$CACHE_DISABLED_ID"

if [ "$CACHE_DISABLED_ID" = "__NONE__" ]; then
  echo "Signed-in identity: $(aws sts get-caller-identity --query '[Account, Arn]' --output text 2>/dev/null || echo unknown)" >&2
  echo "Cache policies visible to this account:" >&2
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("\n".join(sorted(i["CachePolicy"]["Name"] for i in (d.get("CachePolicyList") or {}).get("Items") or [])) or "  (none returned)")' "$pol_json" >&2
  die "could not find Managed-CachingDisabled cache policy"
fi

cf list-origin-request-policies --output json > "$orp_json" 2>"$orp_json.err" \
  || die "list-origin-request-policies failed: $(cat "$orp_json.err")"
ALL_VIEWER_EXCEPT_HOST_ID=$(find_policy_id "$orp_json" /dev/null Managed-AllViewerExceptHostHeader)
if [ "$ALL_VIEWER_EXCEPT_HOST_ID" = "__NONE__" ]; then
  echo "Origin request policies visible to this account:" >&2
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("\n".join(sorted(i["OriginRequestPolicy"]["Name"] for i in (d.get("OriginRequestPolicyList") or {}).get("Items") or [])) or "  (none returned)")' "$orp_json" >&2
  die "could not find Managed-AllViewerExceptHostHeader origin request policy"
fi

cf get-distribution-config --id "$DIST_ID" --output json > "$cfg_json" \
  || die "could not read distribution $DIST_ID (check the id / your permissions)"

PATTERNS=(
  "/api/auth/*"
  "/api/sync*"
  "/api/resumes*"
  "/api/match*"
  "/api/company-suggestions"
  "/api/apply*"
  "/api/applied"
  "/api/notifications*"
  "/api/tailor*"
  "/api/scrape"
  "/api/push*"
  "/api/telegram/*"
)

if [ "$CHECK_ONLY" = "1" ]; then
  python3 - "$cfg_json" "$LAMBDA_HOST" "${PATTERNS[@]}" <<'PY'
import json, sys
raw = json.load(open(sys.argv[1]))
cfg = raw["DistributionConfig"]
lambda_host = sys.argv[2]
patterns = sys.argv[3:]
origins = {o["Id"]: o["DomainName"] for o in cfg.get("Origins", {}).get("Items", [])}
print("Origins:")
for oid, dom in origins.items():
    print(f"  {oid}: {dom}")
behaviors = {b["PathPattern"]: b["TargetOriginId"] for b in (cfg.get("CacheBehaviors") or {}).get("Items", [])}
print("Dynamic API behaviors:")
for p in patterns:
    tid = behaviors.get(p)
    ok = tid and origins.get(tid) == lambda_host
    print(f"  {p}: {tid or 'MISSING'} ({'ok' if ok else 'NEEDS UPDATE'})")
PY
  exit 0
fi

ETAG=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["ETag"])' "$cfg_json")

python3 - "$cfg_json" "$out_json" "$LAMBDA_HOST" "$CACHE_DISABLED_ID" "$ALL_VIEWER_EXCEPT_HOST_ID" "${PATTERNS[@]}" <<'PY'
import json, sys
raw = json.load(open(sys.argv[1]))
cfg = raw["DistributionConfig"]
out_path, lambda_host, cache_id, req_policy_id = sys.argv[2:6]
patterns = sys.argv[6:]
origin_id = "find-jobs-api-lambda"

origins = cfg.setdefault("Origins", {}).setdefault("Items", [])
lambda_origin = {
    "Id": origin_id,
    "DomainName": lambda_host,
    "OriginPath": "",
    "CustomHeaders": {"Quantity": 0},
    "CustomOriginConfig": {
        "HTTPPort": 80,
        "HTTPSPort": 443,
        "OriginProtocolPolicy": "https-only",
        "OriginSslProtocols": {"Quantity": 1, "Items": ["TLSv1.2"]},
        "OriginReadTimeout": 60,
        "OriginKeepaliveTimeout": 5,
    },
    "ConnectionAttempts": 3,
    "ConnectionTimeout": 10,
    "OriginShield": {"Enabled": False},
}
replaced = False
for i, o in enumerate(origins):
    if o.get("Id") == origin_id or o.get("DomainName") == lambda_host:
        origin_id = o["Id"]
        lambda_origin["Id"] = origin_id
        origins[i] = lambda_origin
        replaced = True
        break
if not replaced:
    origins.append(lambda_origin)
cfg["Origins"]["Quantity"] = len(origins)

existing = list((cfg.get("CacheBehaviors") or {}).get("Items") or [])
by_pattern = {b["PathPattern"]: b for b in existing}
other = [b for b in existing if b["PathPattern"] not in patterns]

new_behaviors = []
for p in patterns:
    new_behaviors.append({
        "PathPattern": p,
        "TargetOriginId": origin_id,
        "TrustedSigners": {"Enabled": False, "Quantity": 0},
        "TrustedKeyGroups": {"Enabled": False, "Quantity": 0},
        "ViewerProtocolPolicy": "redirect-to-https",
        "AllowedMethods": {
            "Quantity": 7,
            "Items": ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"],
            "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]},
        },
        "SmoothStreaming": False,
        "Compress": True,
        "LambdaFunctionAssociations": {"Quantity": 0},
        "FunctionAssociations": {"Quantity": 0},
        "FieldLevelEncryptionId": "",
        "CachePolicyId": cache_id,
        "OriginRequestPolicyId": req_policy_id,
    })

all_behaviors = new_behaviors + other
cfg["CacheBehaviors"] = {"Quantity": len(all_behaviors), "Items": all_behaviors}
json.dump(cfg, open(out_path, "w"))
PY

echo "Updating CloudFront distribution ${DIST_ID} to route dynamic /api/* paths to ${LAMBDA_HOST}..."
cf update-distribution --id "$DIST_ID" --if-match "$ETAG" --distribution-config "file://${out_json}" >/dev/null
echo "Done. CloudFront is deploying the updated behaviors (takes 1-3 minutes)."
