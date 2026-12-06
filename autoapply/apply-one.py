#!/usr/bin/env python3
"""Apply to exactly one posting — the per-job "Auto-apply" button's backend.

The button (web/src/components/DetailPane.jsx) reaches this two ways:
  - locally: scripts/dev-server.js POST /api/apply runs it right here, so the
    result comes straight back to the browser;
  - deployed: the Pages worker dispatches the Auto-apply workflow with
    APPLY_JOB_URL set, and this script runs in CI instead of the full hunt.

Reads the generated config.yaml (applicant details) and qa.yaml (canned answers),
runs alpha-hunt's form filler for the one posting, pings Telegram with the
outcome, and records the posting in data/seen_jobs.json so the scheduled hunt
never repeats it.

    APPLY_JOB_URL=https://... APPLY_JOB_TITLE="..." APPLY_JOB_COMPANY="..." \
      python3 apply-one.py

Set APPLY_DRY_RUN=1 to fill the form and stop before the submit click — the
safe way to try the button on a new form. Prints one line
  RESULT: {"status": "...", "detail": "...", "questions": [...], "filled": [...], "resume": "..."}
for the dev server to parse; status is submitted | needs_review | dry_run | error,
and questions lists what the form asked that qa.yaml could not answer.
"""

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "alpha-hunt", "src"))

import yaml  # noqa: E402
from apply import apply_to_job, load_qa  # noqa: E402
from notify import send_telegram, format_applied, format_needs_review  # noqa: E402
from state import load_seen, save_seen  # noqa: E402


def main():
    url = os.environ.get("APPLY_JOB_URL") or ""
    title = os.environ.get("APPLY_JOB_TITLE") or ""
    company = os.environ.get("APPLY_JOB_COMPANY") or ""
    if len(sys.argv) > 1 and not url:
        url = sys.argv[1]
    if len(sys.argv) > 2 and not title:
        title = sys.argv[2]
    if len(sys.argv) > 3 and not company:
        company = sys.argv[3]
    if not url or not url.startswith(("http://", "https://")):
        print("RESULT: " + json.dumps({"status": "error", "detail": "no posting URL was given"}))
        return 2

    try:
        with open(os.path.join(HERE, "config.yaml"), "r") as f:
            cfg = yaml.safe_load(f) or {}
    except FileNotFoundError:
        print("RESULT: " + json.dumps({"status": "error", "detail": "config.yaml is missing — run generate-config.py first"}))
        return 2

    applicant = cfg.get("applicant") or {}
    # The dashboard's tailored resume for this exact job, when the caller made one:
    # it replaces the static resume.pdf in the repo for this application only.
    if os.environ.get("APPLY_RESUME_FILE"):
        applicant["resume_path"] = os.environ["APPLY_RESUME_FILE"]
    # The caller may hand a merged question bank (repo qa.yaml + the site's saved
    # answers); otherwise the repo file alone, as before.
    qa = load_qa(os.environ.get("APPLY_QA_PATH") or os.path.join(HERE, "qa.yaml"))
    job = {
        "id": f"manual:{url}",
        "title": title or "(untitled posting)",
        "company_name": company or "(unknown company)",
        "location": "",
        "url": url,
    }

    result = apply_to_job(job, applicant, qa, dry_run=os.environ.get("APPLY_DRY_RUN") == "1")
    status, detail = result["status"], result["detail"]

    seen = load_seen()
    seen.add(job["id"])  # either way: never re-offer this posting automatically
    save_seen(seen)

    if status == "submitted":
        send_telegram(format_applied(job))
    else:
        send_telegram(format_needs_review(job, detail))

    # questions: what the form asked that qa.yaml could not answer, so the page can
    # show them and take the answers back (save-answers.py writes them to qa.yaml).
    # filled: what went into which field, and resume: which file was uploaded, so the
    # Applied page can say what the bot actually did — not just that it ran.
    print("RESULT: " + json.dumps({
        "status": status,
        "detail": detail,
        "questions": result.get("questions", []),
        "filled": result.get("filled", []),
        "resume": result.get("resume"),
        "company": job["company_name"],
        "title": job["title"],
    }))
    return 0


if __name__ == "__main__":
    sys.exit(main())
