# Configuring AWS from Cloud Shell

A **prompt is not a shell script**: pasting prose into a terminal runs every line as a
command, which is where the `command not found` lines come from. Pick one of these three
routes — the first needs no pasting at all.

## 1. Run the script (recommended)

`scripts/configure-aws.sh` does the whole configuration and is safe to re-run:

```sh
bash scripts/configure-aws.sh --check   # report only: what is set, what is missing
bash scripts/configure-aws.sh           # ask for what is missing, then apply
```

It reads the Lambda's current environment and **merges** rather than replaces (the trap:
`update-function-configuration --environment` overwrites the whole map every time), sets
the 90-second timeout, runs `scripts/setup-resume-bucket.sh`, then checks the public API.
It never prints a value it was given — only names, and lengths for keys.

To get it into Cloud Shell, either:

- **Cloud Shell → Actions → Upload file**, pick `scripts/configure-aws.sh` from your local
  checkout, then `bash configure-aws.sh`; or
- from a clone: `git clone <repo> && cd find-jobs && bash scripts/configure-aws.sh`.

## 2. If you only want to paste (environment only, no bucket, no checks)

Paste this whole block at once. It asks for the missing values (hidden where they are
secret) and merges them into the Lambda's current environment:

```sh
set -euo pipefail
F=find-jobs-api; R=us-east-1
t=$(mktemp); kv=$(mktemp); chmod 600 "$t" "$kv"
trap 'rm -f "$t" "$kv"' EXIT
aws lambda get-function-configuration --region "$R" --function-name "$F" \
  --query Environment.Variables --output json > "$t"
echo "Now set: $(python3 -c 'import json,sys;print(len(json.load(open(sys.argv[1])) or {}))' "$t") variables"
ask(){
  if python3 -c 'import json,sys;e=json.load(open(sys.argv[1])) or {};sys.exit(0 if e.get(sys.argv[2]) else 1)' "$t" "$1"; then
    echo "  $1: already set"; return 0; fi
  case "$1" in *KEY*|*PASSWORD*) printf '  %s (hidden, Enter to skip): ' "$1"; read -rs v; echo ;;
    *) printf '  %s (Enter to skip): ' "$1"; read -r v ;; esac
  if [ -n "$v" ]; then printf '%s=%s\n' "$1" "$v" >> "$kv"; else echo "    still missing"; fi
}
for n in GOOGLE_CLIENT_ID TYPESAFE_API_KEY PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE; do ask "$n"; done
printf 'PGSSL=on\nSITE_ORIGIN=https://jobs.ypatodkar.com\n' >> "$kv"
python3 - "$t" "$kv" <<MERGE
import json,sys
e=json.load(open(sys.argv[1])) or {}
for line in open(sys.argv[2]):
    k,_,v=line.rstrip("\n").partition("=")
    if k and v: e[k]=v
json.dump({"Variables":e},open(sys.argv[1],"w"))
MERGE
aws lambda update-function-configuration --region "$R" --function-name "$F" \
  --environment "file://$t" --timeout 90 --query LastUpdateStatus --output text
aws lambda wait function-updated --region "$R" --function-name "$F"
python3 -c 'import json,sys;print("set:", ", ".join(sorted(json.load(open(sys.argv[1]))["Variables"])))' "$t"
```

## 3. A CLI-capable agent

If this Cloud Shell session has an agent that can run commands, the block at the end of
this file is the long form — discovery, questions, merge, bucket, CI policy, migration,
verification, report. Never paste it into the shell itself.

---

```
You are configuring the AWS side of a job-board project in this repo (owner/repo:
<owner>/find-jobs). I am running you in AWS Cloud Shell, so the AWS CLI already has
working credentials. Work idempotently and verify every change.

## Ground rules (do not break these)

- Never print, echo, log or commit a secret value: API keys, the database password,
  the Google client ID's secret (there is none — only the public client ID), tokens.
  Print only the variable NAME and whether it is set: "GOOGLE_CLIENT_ID: set (69 chars)".
  When a command needs a value, pass it through a temp file created with
  `umask 077`, and delete it afterwards.
- Do not create, rotate or delete IAM access keys. Do not make any bucket or resource
  public. Do not delete or recreate any resource. Do not touch anything outside the
  resources named below.
- If a required value is missing and you cannot read it from this repo, stop and ask me
  for it — one value at a time, telling me which variable it is for. Never invent one,
  never reuse another project's value.
- Keep `--region us-east-1` explicit on every call. If a command fails, show the exact
  error and stop; do not try five variations of it.

## Step 0 — read-only discovery (change nothing yet)

1. `aws sts get-caller-identity` — print the account id and ARN.
2. Lambda: `aws lambda get-function-configuration --function-name find-jobs-api
   --query '{Runtime:Runtime,Timeout:Timeout,Memory:MemorySize,Role:Role,Vpc:VpcConfig,
   Env:Environment.Variables}' --output json`, and `aws lambda get-function-url-config
   --function-name find-jobs-api` (it fails cleanly if there is no Function URL).
   Print a table of the environment variable NAMES with set/missing and nothing else.
3. The role's policies: `aws iam list-attached-role-policies --role-name
   find-jobs-api-role` and `aws iam list-role-policies --role-name find-jobs-api-role`.
4. The database: `aws rds describe-db-instances --query
   'DBInstances[].[DBInstanceIdentifier,Engine,Endpoint.Address,VpcSecurityGroups]'`.
   If the Lambda is in a VPC, also show its subnets and whether they have a route to a
   NAT gateway or internet gateway with `aws ec2 describe-route-tables`.
5. Buckets: `aws s3 ls` and, for the site bucket `find-jobs-site-<account>`, whether
   `_scraper/` exists.
Report these findings in a short table. Then continue.

## Step 1 — ask me for what is missing

Ask me, one at a time, for any of these that step 0 showed missing. Name the variable
before each question so I know what I am pasting.

Required:
- GOOGLE_CLIENT_ID — the Google *web* client ID, ends in .apps.googleusercontent.com
- TYPESAFE_API_KEY — or, instead, AI_PROVIDER=gemini and GEMINI_API_KEY, plus
  GEMINI_MODEL if I give one
- PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE — the Postgres behind the API
Optional, only if I say I want them:
- ALLOWED_ORIGINS (comma-separated site origins for analytics CORS)
- ADMIN_TOKEN (gates GET /counts)
- MATCH_HOURLY_BUDGET, MATCH_DAILY_LIMIT, MATCH_FEEDBACK_BONUS,
  MATCH_FEEDBACK_UNLOCKS, MATCH_UNLIMITED_EMAILS (resume-match limits)
- RESEND_API_KEY, FEEDBACK_TO, FEEDBACK_FROM (feedback emails only)

## Step 2 — write the environment, merging with what is there

`aws lambda update-function-configuration --environment` REPLACES the entire
environment map. So:

1. Read the current map into a 0600 temp file:
   `tmp=$(mktemp); chmod 600 "$tmp"; aws lambda get-function-configuration
   --function-name find-jobs-api --query 'Environment.Variables' --output json > "$tmp"`
2. Merge into that JSON with this exact snippet (jq is not guaranteed in Cloud Shell;
   node is present because this repo needs it). The second argument is the JSON of the
   values I gave you, with PGSSL and SITE_ORIGIN added — keep it on one line:

       node -e '
         const fs = require("fs");
         const vars = JSON.parse(fs.readFileSync(process.argv[1], "utf8")) || {};
         Object.assign(vars, JSON.parse(process.argv[2]));
         fs.writeFileSync(process.argv[1], JSON.stringify({ Variables: vars }));
       ' "$tmp" '{"PGSSL":"on","SITE_ORIGIN":"https://jobs.ypatodkar.com"}'

   Keep every other key that was already there, and add the ones I gave you.
3. Write `{"Variables": {...}}` back to the temp file and apply it with
   `aws lambda update-function-configuration --function-name find-jobs-api
   --environment "file://${tmp}"`, then `aws lambda wait function-updated`.
4. Re-read the configuration and print the NAME check table again. Confirm every
   required name is now set and that no previously-set name disappeared (compare the
   before/after name lists explicitly). Delete the temp file.

## Step 3 — runtime settings that the API needs

- Timeout must be 90 seconds: set it if it is not.
- The function must reach Google (token verification), TypeSafe and
  https://jobs.ypatodkar.com over IPv6 from its VPC. If step 0 showed no NAT/IGW route
  for its subnets, tell me and stop — that is an infrastructure decision, not a config tweak.
- If the function has a Function URL, its CORS `AllowOrigins` must include
  https://jobs.ypatodkar.com (and any localhost origin is fine to drop in production).

## Step 4 — the resume bucket (scripted, idempotent)

If this repo is checked out here, run `scripts/setup-resume-bucket.sh` and show its
output. It creates `find-jobs-resumes-<account>` private + encrypted + TLS-only, grants
`find-jobs-api-role` access under `resumes/`, and sets RESUME_BUCKET while preserving the
rest of the Lambda's environment. If the repo is not checked out, ask me before doing
those steps by hand — they are what that script does and it is already reviewed.

## Step 5 — the CI principal

GitHub Actions deploys the site and saves the scraper registry, so the IAM principal
whose access keys are in this repo's GitHub secrets needs:
- s3:GetObject, s3:PutObject on arn:aws:s3:::find-jobs-site-<account>/_scraper/*
- s3:ListBucket (to tell a missing object from a denied one) on
  arn:aws:s3:::find-jobs-site-<account>
- whatever the existing site deploy already uses (do not remove any of it)
Show the current policy statements for the IAM user or role the deploy uses. If you
cannot tell which principal that is, stop and ask me — do not guess, and do not print
its access key.

## Step 6 — database migration

Invoke the migrate action and check it:
`aws lambda invoke --function-name find-jobs-api --cli-binary-format raw-in-base64-out
 --payload '{"releaseAction":"migrate"}' /tmp/migrate.json` then read /tmp/migrate.json
and confirm it says ok. If the deployed code predates the migration support, tell me and
stop (releasing new code is my call, not yours).

## Step 7 — verify from outside

- `curl -s https://jobs.ypatodkar.com/api/auth/config` — must return a non-null
  clientId. If it still returns null, the variable is not reaching the code: show the
  Lambda's last 20 CloudWatch log lines for the error, with no secret values in them.
- `curl -s -o /dev/null -w '%{http_code}' https://jobs.ypatodkar.com/api/resumes` —
  expect 401 when signed out.
- `aws lambda get-function-configuration --function-name find-jobs-api
  --query 'LastUpdateStatus'` — expect Successful.

## Step 8 — report

End with one table: variable → set/missing; resource (Lambda, role policy, bucket,
Function URL CORS, CI policy) → changed / already correct / needs my decision. No secret
values anywhere in your output. Then tell me the single next thing I should do.
```

---

## After it finishes

1. Open <https://jobs.ypatodkar.com/> and sign in with Google. If Google answers
   "origin is not allowed", `https://jobs.ypatodkar.com` is missing from the OAuth
   client's **Authorized JavaScript origins** — that is a Google Console change, not an
   AWS one.
2. Upload a resume once; if it fails with a 5xx, `RESUME_BUCKET` or the role policy is
   the suspect, and the CloudWatch log line names which.
3. Any code change (a new route, a new environment variable the code reads) still needs
   the manual release in README → **Releasing the API**; environment changes alone do not.
4. When serving the site from CloudFront (`E2UWC3H0KQG837`), run `bash scripts/configure-cloudfront.sh`
   so `/api/auth/*`, `/api/apply*`, `/api/applied`, `/api/scrape`, `/api/sync*`,
   `/api/resumes*`, `/api/match*`, `/api/tailor*`, `/api/notifications*`, `/api/push*`,
   and `/api/telegram/*` route to the Lambda Function URL instead of hitting S3 (403).
5. To enable the Telegram bot (interactive link auto-apply + alerts), run
   `bash scripts/setup-telegram.sh` in Cloud Shell.
