#!/usr/bin/env python3
"""The 15-minute pre-flight: is there anything new worth applying to?

Cheap on purpose — plain HTTP, no browser. Fetches the tracked companies' boards,
filters against seen_jobs.json exactly like the hunt does, and prints one line

  PICK: {"new": N, "broad": M, "scrape_requested": bool}

- N > 0:   run the hunt (the workflow installs Playwright and applies).
- N == 0:  look for new postings through the broad keyword search (Adzuna, when
           configured) so the loop is not blind between site scrapes; those come
           back as notifications, not applications.
- Both empty AND no scrape requested in the last two hours: ask the site's own
  scraper to run (workflow_dispatch on deploy.yml), so fresh postings arrive.
"""

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "alpha-hunt" / "src"))

import yaml  # noqa: E402
from sources import fetch_all_company_jobs, fetch_adzuna_jobs  # noqa: E402
from state import filter_new_jobs, load_seen, save_seen  # noqa: E402

STATE = HERE / "data" / "last-scrape-request.txt"
SCRAPE_MIN_GAP_HOURS = 2.0


def main():
    with open(HERE / "config.yaml") as f:
        cfg = yaml.safe_load(f) or {}
    keywords = cfg.get("keywords", [])
    locations = cfg.get("locations", [])
    exclude = cfg.get("exclude_keywords", [])
    must = cfg.get("must_include_all", [])

    seen = load_seen()
    jobs = fetch_all_company_jobs(cfg.get("companies", []))
    fresh = filter_new_jobs(jobs, seen, keywords, locations, exclude, must)

    broad = []
    broad_cfg = cfg.get("broad_search") or {}
    if not fresh and broad_cfg.get("enabled") and os.environ.get("ADZUNA_APP_ID"):
        for kw in keywords[:3]:
            broad.extend(fetch_adzuna_jobs(kw, broad_cfg.get("country", "in"), results=10) or [])
        broad = filter_new_jobs(broad, seen, keywords, locations, exclude, must)

    # Ask the site's scraper for fresh postings at most once every two hours, and
    # only when both lanes came up dry.
    scrape_requested = False
    if not fresh and not broad:
        try:
            last = float(STATE.read_text().strip())
        except (OSError, ValueError):
            last = 0.0
        now = datetime.now(timezone.utc).timestamp()
        if now - last > SCRAPE_MIN_GAP_HOURS * 3600:
            scrape_requested = True
            STATE.parent.mkdir(parents=True, exist_ok=True)
            STATE.write_text(str(now))
            # The boards were just read; mark nothing — seen only gains entries the
            # hunt (or a notification) actually handled.

    # Broad postings are notifications, not applications: remember them so the same
    # posting is not surfaced every fifteen minutes.
    if broad:
        seen.update(j["id"] for j in broad)
        save_seen(seen)

    verdict = {"new": len(fresh), "broad": len(broad), "scrape_requested": scrape_requested}
    print("PICK: " + json.dumps(verdict))
    # GitHub Actions step outputs, when running inside a workflow.
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            for k, v in verdict.items():
                f.write(f"{k}={int(v) if isinstance(v, bool) else v}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
