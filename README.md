# Find Jobs

Engineering roles at venture-backed companies, in one list: jobs.ypatodkar.com.

It tracks US venture firms and accelerators and keeps a permanent company registry. Portfolio
boards discover companies weekly; saved company boards (Ashby, Greenhouse, Lever)
refresh twice daily. Companies can also be added directly by URL. Roles are kept for 19 US metros plus remote, deduplicated, and classified so
that only computing roles stay.

A second list, `in.html`, holds roles in India: the Indian openings of the same
companies, two Indian firms' boards (Peak XV, 3one4), and the companies in 41 Indian
investors' portfolios, read company by company.

The country switcher at the left of the site header (a flag and the country's name)
opens a menu that moves between the two lists and remembers the choice in the browser.
The home page opens the remembered list. Without a choice, a
first visit on India's time zone opens the India list (and remembers it), with a note
saying why and a link back. A browser that has used the site before stays on the US
list, with a note about India until it picks. Links with filters open as shared. The
rules are in `web/src/lib/country.js` and the start-up script in `web/index.html`.

## Where things are

```
web/        the site: React pages (Vite). src/pages/ is one file per page,
            src/JobsWorkspace.jsx the job list and description pane both job pages use,
            src/components/ the site's parts, built from shadcn/ui (src/components/ui/,
            Tailwind CSS; web/DESIGN.md is the design contract), src/lib/ the logic,
            src/styles/app.css the theme,
            public/ files served as they are (og.png, robots.txt, featured.json).
scraper/    the scrape: VC boards, company ATS boards, classification (Jev), the
            payloads the site reads. scrape.js runs it.
shared/     code the scraper, the API and the site all use: description handling
            (description.js) and the Jev client (jev.js, requirements.js).
aws/        the API: a Lambda (aws/lambda/) on Postgres, for accounts, saved state,
            resumes, matching and analytics. schema.sql and migrations/ are its database.
deploy/     the Cloudflare Pages worker that forwards /api/auth, /api/sync, /api/resumes
            and /api/match to the Lambda.
scripts/    dev-server.js (local API), build.js (the deployable site), refresh.js,
            stats.js, feature-pick.js, package-api.js, and the validation scripts.
test/       unit tests (*.test.js), the browser test (jd-ux.e2e.cjs) and a database
            integration test.
docs/       the change log and the database diagram.
config/     companies.json: reviewed bootstrap company identities, no job content.
            india-portfolio.json: Indian portfolio websites and the careers systems
            first found on them, which seed state.portfolio.
autoapply/ the auto-apply lane: alpha-hunt (vendored, MIT) driven by a company list
            generated from the registry; see autoapply/README.md.
data/       not in git: the durable scraper-state.json registry and last successful
            postings, latest results/descriptions, and the Jev classification cache.
```

## Run it locally

```bash
node scraper/scrape.js                      # due discovery, then saved company boards
node scripts/dev-server.js                  # the API and data on :4173
npm ci --prefix web && npm run dev --prefix web
```

Then open <http://localhost:5173>: the pages, with `api/*` forwarded to the dev server.
Only `web/` has dependencies; everything else needs Node 18+ and nothing more.
Sign-in and resume matching also need a local Postgres (`findjobs_dev`) and the keys
in `.env` (`GOOGLE_CLIENT_ID`, `TYPESAFE_API_KEY`); without them the rest works.

`node scripts/dev-server.js` on its own also serves the last page build (web/dist) at
<http://localhost:4173>, which is how the site will look deployed.

## Refresh the live feed

The scrape runs twice a day on GitHub Actions. To run one now:

```bash
scripts/refresh.js              # dispatch, then watch it to completion
scripts/refresh.js --no-watch   # dispatch and get your prompt back
scripts/refresh.js --status     # last few runs, dispatch nothing
```

It fires `workflow_dispatch` on `.github/workflows/deploy.yml`. Needs `gh auth login`.

The same two things — start a run, watch the recent ones — are on the scrape dashboard
at `admin.html` (not linked from the public navigation). Deployed, its "Scrape now"
dispatches the workflow through the Pages worker, which needs three environment
variables set on the Pages project: `GH_REPO` ("owner/repo"), `GH_SCRAPE_TOKEN` (a
token with `actions:write`) and `SCRAPE_ADMIN_KEY` (the key the page asks for; kept in
the browser's localStorage only). Locally, the dev server answers `/api/scrape` by
running `node scraper/scrape.js --jobs-only` on this machine instead, logging to
`data/scrape-dev.log`.

## Sign-in with Google

Sign-in is optional: without it the lists, filters and saved jobs still work, in the
browser only. With it, opened/saved jobs and filters, resumes and their match results
belong to an account instead, kept in Postgres — and the Applied page can tell whose
applications these are.

The only setting is the **Google web client ID**. There is no client secret and no
redirect URI: the page runs Google's Identity Services script, Google hands it a signed
ID token, and the Lambda verifies that token's audience against the same client ID
(`aws/lambda/google-id.cjs`). `GET /api/auth/config` hands the ID to the page; when it
is absent the header simply draws no account button.

### The ID itself

1. In [Google Cloud Console](https://console.cloud.google.com/apis/credentials) pick (or
   create) a project, then **Credentials → Create credentials → OAuth client ID → Web
   application**.
2. Under **Authorized JavaScript origins** add every address the site is served from —
   an origin is scheme + host + port, with no path and no trailing slash:

   ```
   http://localhost:4173
   http://localhost:5173
   https://jobs.ypatodkar.com
   ```

   Skip `localhost:5173` if you only open the built site on :4173. A missing origin is the
   usual cause of "The given origin is not allowed for the given client ID".
3. Leave **Authorized redirect URIs** empty.
4. The OAuth consent screen must exist (External is fine, and "Testing" works while the
   only users are you — add yourself under **Test users**).

### Locally

```sh
# .env, beside GOOGLE_CLIENT_ID, TYPESAFE_API_KEY and the PGHOST..PGDATABASE block
GOOGLE_CLIENT_ID=1234567890-abc123.apps.googleusercontent.com
```

Then restart `node scripts/dev-server.js` — it reads `.env` at start, not per request —
and open <http://localhost:4173>: the account button appears once `/api/auth/config`
answers with the ID. The token is verified server-side, so a page run from `:5173`
through Vite's proxy works too; only the origin list above has to include it.

Accounts also need Postgres (`findjobs_dev`, schema in `aws/schema.sql`, credentials in
`.env`). Without it the config still answers and sign-in fails on the first write.

### Deployed

Set the same variable on the Lambda. `update-function-configuration` replaces the whole
environment map, so read it back first and add the one key:

```sh
aws lambda get-function-configuration --region us-east-1 --function-name find-jobs-api \
  --query 'Environment.Variables' --output json > /tmp/env.json
jq '.GOOGLE_CLIENT_ID = "1234567890-abc123.apps.googleusercontent.com"' /tmp/env.json > /tmp/env.new.json
aws lambda update-function-configuration --region us-east-1 --function-name find-jobs-api \
  --environment "Variables=$(jq -c . /tmp/env.new.json)"
aws lambda wait function-updated --region us-east-1 --function-name find-jobs-api
```

Check it answered before believing it:

```sh
curl -s https://jobs.ypatodkar.com/api/auth/config   # {"clientId":"1234567890-abc123…"}
```

The site's own domain must already be in the origin list, and `SITE_ORIGIN` on the Lambda
must match it — that is what the session cookie's CORS/`Secure` rules are built from.

## Deploy

Every push to `main`, and each scheduled run, does the same
(`.github/workflows/deploy.yml`):

```bash
npm ci --prefix web && npm run build --prefix web   # the pages -> web/dist
node --test test/*.test.js
node scraper/scrape.js                               # -> data/
node scripts/build.js                                # pages + data -> dist/
```

and publishes `dist/` to Cloudflare Pages (which jobs.ypatodkar.com points at) and to
S3 behind CloudFront (a copy, ready for a DNS move).

### Serving from Render (the current production host)

The site and the whole account API run as one Node service on Render
(`aws/server.mjs`, defined in `render.yaml`): pages from `web/dist`, every
dynamic `/api/*` route from the same handlers the Lambda used, and the static
job data (`api/*.json`) proxied from the CloudFront distribution in front of
the S3 bucket, cached in-process. Deploys of code are git pushes; a scrape
needs no deploy, because the proxy reads whatever the workflow just published.

The GitHub-Actions side points at it with `SITE_API_URL` (repo variable, used by
`autoapply/smart-apply.js`) and the browser needs nothing: every fetch is
relative, same-origin. To move production DNS, point `jobs.ypatodkar.com` at
the Render service and add the domain in Render's dashboard.

`scripts/build.js` writes the data the dev server answers dynamically as real files at
the same paths, so the pages work the same in both places:

| | |
|---|---|
| `api/results.json` | every firm and its role count |
| `api/all-jobs.json` | every role, deduplicated |
| `api/firm/<id>.json` | one per firm |
| `api/desc/<shard>.json` | job descriptions, a few per file |

Schedule: `0 18,0 * * *` UTC, which is 11am/5pm PDT in summer and 10am/4pm PST in
winter. GitHub disables cron workflows after 60 days without a push.

## The pages

- `index.html`: every role, 45 per page, or grouped by company. A company backed by
  several investors appears once, tagged with each.
- `firms.html`: the 70 investors and their role counts.
- `firm.html?id=<firm>`: one investor's roles, or why its board cannot be read.
- `about.html`.
- `in.html`: roles in India, from `api/in/all-jobs.json`, with a Company HQ filter
  (India / United States / Other) that starts with all three ticked, and no salary
  filter (its floors are in dollars).
- `applied.html`: every posting the auto-apply bot has sent, or stopped on, and how far
  each has got — a four-step track (submitted, screening, interviewing, offer) with a
  status you can move by hand as replies arrive. The list is `data/applied.json`, kept by
  the machine running the bot (`scripts/dev-server.js` writes a row whenever `/api/apply`
  finishes); deployed, the worker answers `501` and the page says where the list lives.

Filters combine with AND across filters and OR within one, and each offers only values
that still return roles under the others, with counts. The URL describes the view, so
a filtered list can be shared; saved filters can be shared as a `?f=` link.

## How scraping works

1. **Discovery** (`scraper/registry-pipeline.js`): successful portfolio boards are
   revisited after seven days. Failed discovery retries after one day and keeps the
   previous successful observations. Company identity and investor memberships are
   retained even when a portfolio stops mentioning the company.
2. **Job refresh** (`scraper/ats.js`): saved Ashby, Greenhouse and Lever identifiers
   are fetched directly on every scheduled run. A successful empty response removes
   old jobs but retains the company. Failed or malformed responses retain jobs and
   descriptions with their original `lastVerifiedAt` and `stale: true`.
   When a board provides an ETag, the next refresh sends it back. A 304 response
   verifies the saved listings without downloading the feed again. Each board gets
   a full download at least weekly, and sooner if the parser or its inputs change.
3. **Careers resolution and repair** (`scraper/careers.js`): new unresolved companies
   follow website/careers links to supported boards. After three consecutive ATS
   failures, a replacement is tried and must return a valid API response before it
   replaces the old board. Attempts are limited to 24 companies per run, four at a
   time, with a seven-day cooldown and oldest attempts first. Remaining work stays
   queued. Unsupported ATS jobs use the latest successful weekly VC snapshot.
4. **Employee counts**: when at least 30 days old, counts are refreshed from the next
   successful discovery observation with a source URL and observation date. Missing
   counts stay unknown; absent evidence never receives a new verification date.
   There is no independent headcount provider, so companies absent from discovery
   retain dated evidence until another source is added.
5. **Classification** (`scraper/classify.js`): new postings go to Jev in batches of
   30. Content-based cached labels apply to both portfolio and independent companies.
   The model provider is switchable: `AI_PROVIDER=gemini` sends the same typed
   questions through Google's Gemini API (`shared/gemini.js`, key
   `GEMINI_API_KEY`) instead of TypeSafe's, and cached answers never cross providers.
6. **India** (`scraper/india.js`, `scraper/portfolio.js`): every board and company is
   read for India as well as the US, and a role in both gets a row in each list (the
   US row keeps its id). Indian portfolios are read weekly for each company's website;
   up to 60 new or month-old websites a run are checked for a careers system, and
   those on a supported one (Ashby, Greenhouse, Lever, Keka, Workable, SmartRecruiters,
   Recruitee, BambooHR) join the registry. A company only Indian sources list is read
   for India alone, so nothing they add reaches the US list. Where a company is based
   (`hq`) is the country most of its openings are in; a `.in` website settles it, and
   with no openings to go by, an Indian investor's company counts as Indian.
7. **JSearch** (`scraper/jsearch.js`): when `JSEARCH_API_KEY` is set (RapidAPI), three
   queries read the public job boards — LinkedIn, Indeed, Glassdoor, ZipRecruiter —
   for recent early-career postings the portfolios never reach. Rows are filtered
   through the same role and city matchers, keyed as `acme_jsearch_<posting id>`, and
   merged into `directJobs`; where an ATS board lists the same opening, the ATS row
   wins. Missing key, a failed query or a rate limit skips or trims the phase without
   failing the scrape, and the summary lands in `results.jsearch`.

The CLI supports separate operations:

```bash
node scraper/scrape.js --discover-only     # discovery only, if due
node scraper/scrape.js --discover --discover-only  # force discovery now
node scraper/scrape.js --jobs-only         # fetch saved company boards and due repairs
node scripts/companies.js list
node scripts/companies.js seed            # initialize from saved results + descriptions
node scripts/companies.js add https://example.com --name "Example"
node scripts/companies.js add https://jobs.ashbyhq.com/example --name "Example" --website https://example.com
node scripts/companies.js export-seed     # update config/companies.json for review/commit
```

Adding a URL saves the company, resolves its board and fetches matching jobs. Run a
job refresh to regenerate the local feed. Changes remain local until deployed;
exporting the seed includes new company identities in the next deployment. On
restore, newly added seed identities merge into the registry without resetting
existing jobs, failure history or metadata. The initial seed came from the local
October 14, 2026 snapshot; its employee counts are dated observations, not fresh checks.

`data/scraper-state.json` is written atomically under a local operation lock. It keeps
company metadata, sources, headcount evidence, discovery timestamps, failure counts,
and the last successful postings, including descriptions. CI restores and saves a
gzipped snapshot at `s3://find-jobs-site-075521919080/_scraper/state.json.gz`, retaining
`previous.json.gz` for recovery. The deploy excludes `_scraper/*` from deletion.
These snapshots contain public job/company data only and are stored in the site
bucket, not a private account-data store. Classification alone uses Actions cache.
The CI AWS principal needs `s3:GetObject` and `s3:PutObject` for this prefix (and
bucket listing access to distinguish missing objects from denied access).

Missing remote state bootstraps from `config/companies.json`; access errors and
corrupt state fail the run instead of silently resetting the catalogue. If a process
is killed, remove `data/scraper-state.json.lock` only after confirming it has stopped.

Cities, role patterns and exclusions are in `scraper/boards.js`; the keep/skip rule is
`scraper/match.js`. Every role has a stable id (`scraper/id.js`) from the ATS's own
posting id where there is one.

## Accounts, resumes and analytics

Google sign-in (optional) keeps opened jobs, saved jobs and saved filters on the
account, and enables resume matching: a resume is read in the browser
(`web/src/lib/resume-import.js`), its text is stored in Postgres, and Jev scores it
against a job's description. Each account gets a daily number of checks. Keeping the
original file as well (in a private S3 bucket) is on only for browsers that have
visited with `?upload=files`, while it is tried out.

Clicks, likes, feedback and saved-filter reports go to the same Lambda's analytics
routes and Postgres. `node scripts/stats.js` reports on them (it reads the database
credentials from the Lambda's configuration, so it runs from an allowed IP).

## Reviewing company suggestions

Visitors can write a suggestion in one field, including a company name, website, or careers link
beside the All jobs / Companies tabs. Signed-out visitors can submit. [View the form](docs/company-suggestion.png).
With PostgreSQL connection settings for the portal, read the newest suggestions first:

```sh
psql -X -x -f scripts/company-suggestions.sql
```

The private report includes the original inputs, submission time, browser and page
context, approximate country when supplied by the edge, and the account name and email
for signed-in submissions. Review submissions before adding a company to the registry.

## Releasing the API

The site deploys itself; the API is released by hand.

```sh
npm ci --omit=dev --prefix aws/lambda
node scripts/package-api.js
aws lambda update-function-code --region us-east-1 --function-name find-jobs-api --zip-file fileb://aws/function.zip
aws lambda wait function-updated --region us-east-1 --function-name find-jobs-api
aws lambda invoke --region us-east-1 --function-name find-jobs-api --cli-binary-format raw-in-base64-out --payload '{"releaseAction":"migrate"}' /tmp/find-jobs-migration.json
node -e 'const r=require("/tmp/find-jobs-migration.json"); if(!r.ok) process.exit(1)'
```

The Lambda's handler is `aws/lambda/index.handler`. It needs a 90-second timeout,
outbound HTTPS (Google, TypeSafe, the site's description files) over IPv6 from its
VPC, and these settings: the Google web client ID, the TypeSafe key, the Postgres
credentials, `PGSSL=on`, `SITE_ORIGIN=https://jobs.ypatodkar.com` and `RESUME_BUCKET`.
The resume bucket is created once with `scripts/setup-resume-bucket.sh`. Release the
API before a site change that needs a new route.

Checks before a release:

```sh
node --test test/*.test.js
node test/match-feedback.integration.cjs   # isolated Postgres; needs initdb/pg_ctl
node test/jd-ux.e2e.cjs                    # the page build in a browser; needs Playwright
```

After a release, check `/api/auth/config`, a signed-out `/api/resumes` (401), a real
Google sign-in, a resume upload and removal, and one analysis with a test resume.
