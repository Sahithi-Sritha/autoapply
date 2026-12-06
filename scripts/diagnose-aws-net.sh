#!/usr/bin/env bash
#
# Diagnose (and where standard, fix) the Lambda's outbound networking.
#
#   bash scripts/diagnose-aws-net.sh
#
# Read-only except for two additive, reversible fixes applied only when the
# corresponding problem is detected:
#   1. Security group egress: if the Lambda's SG has no outbound rule, every
#      HTTPS call times out while the in-VPC database keeps working — exactly
#      the smoke result we saw. The fix adds the default all-egress rule.
#   2. S3 gateway endpoint: lets the Lambda reach S3 from inside the VPC with
#      no internet at all. Free, and removable with delete-vpc-endpoints.
# Then it re-runs the Lambda smoke test so the result is visible immediately.
set -euo pipefail

REGION=us-east-1
FUNCTION=find-jobs-api
PY="python3 -c"

echo "== lambda network configuration"
cfg=$(aws lambda get-function-configuration --function-name "$FUNCTION" --region "$REGION" --output json)
VPC_ID=$($PY "import json,sys; c=json.loads(sys.argv[1]); print(c.get('VpcConfig',{}).get('VpcId',''))" "$cfg")
SUBNETS=$($PY "import json,sys; c=json.loads(sys.argv[1]); print(' '.join(c.get('VpcConfig',{}).get('SubnetIds',[])))" "$cfg")
LSGS=$($PY "import json,sys; c=json.loads(sys.argv[1]); print(' '.join(c.get('VpcConfig',{}).get('SecurityGroupIds',[])))" "$cfg")
echo "VPC: ${VPC_ID:-<none>}  subnets: ${SUBNETS:-<none>}  security groups: ${LSGS:-<none>}"

if [ -z "$VPC_ID" ]; then
  echo "The Lambda is NOT in a VPC, so egress should be open — pasting this output is still useful."
  exit 0
fi

echo "== security group egress rules"
for SG in $LSGS; do
  OUT=$(aws ec2 describe-security-groups --region "$REGION" --group-ids "$SG" \
    --query 'SecurityGroups[0].IpPermissionsEgress' --output json)
  COUNT=$($PY "import json,sys; print(len(json.loads(sys.argv[1])))" "$OUT")
  echo "$SG has $COUNT egress rule(s)"
  if [ "$COUNT" = "0" ]; then
    echo "  -> no egress at all: adding the default all-outbound rule"
    aws ec2 authorize-security-group-egress --region "$REGION" --group-id "$SG" \
      --ip-permissions 'IpProtocol=-1,IpRanges=[{CidrIp=0.0.0.0/0}],Ipv6Ranges=[{CidrIpv6=::/0}]' >/dev/null \
      && echo "  added (all traffic outbound; this is the AWS default for new security groups)"
  fi
done

echo "== S3 gateway endpoint for this VPC"
EPS=$(aws ec2 describe-vpc-endpoints --region "$REGION" \
  --filters "Name=vpc-id,Values=$VPC_ID" "Name=service-name,Values=com.amazonaws.$REGION.s3" \
  --query 'VpcEndpoints[].VpcEndpointId' --output text)
if [ -n "$EPS" ] && [ "$EPS" != "None" ]; then
  echo "present: $EPS"
else
  echo "none — creating one (free, no internet needed, delete with 'aws ec2 delete-vpc-endpoints')"
  ROUTE_TABLES=$(aws ec2 describe-route-tables --region "$REGION" \
    --filters "Name=vpc-id,Values=$VPC_ID" \
    --query 'RouteTables[].RouteTableId' --output text)
  echo "route tables: $ROUTE_TABLES"
  aws ec2 create-vpc-endpoint --region "$REGION" --vpc-id "$VPC_ID" \
    --service-name "com.amazonaws.$REGION.s3" \
    --route-table-ids $ROUTE_TABLES \
    --query 'VpcEndpoint.VpcEndpointId' --output text
fi

echo "== re-running the Lambda smoke test"
aws lambda invoke --function-name "$FUNCTION" --cli-binary-format raw-in-base64-out \
  --payload '{"releaseAction":"smoke"}' /tmp/smoke.json --query StatusCode --output text
cat /tmp/smoke.json
echo
