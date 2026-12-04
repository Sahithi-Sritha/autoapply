#!/usr/bin/env python3
"""Generate alpha-hunt's config.yaml from this site's own company registry.

The scraper (scraper/registry.js) keeps a durable registry of every company it
has ever found, each with the ATS it publishes on and its board token. That is
exactly the list alpha-hunt's config asks you to maintain by hand — so this
script builds it from the registry instead: companies whose recent postings fall
in the roles and level you say you're eligible for, ranked by how many such
postings they have, capped at max_companies.

Everything else in the config — applicant details, keywords, locations,
exclusions, caps — comes straight from autoapply/profile.yaml, which you edit.

    python3 autoapply/generate-config.py [state-file] [out-file]

Defaults: data/scraper-state.json → autoapply/config.yaml.
Run inside autoapply/ as the working directory in CI; the paths above are
resolved relative to this file's directory, not the cwd.
"""

import json
import os
import sys
import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_STATE = os.path.join(HERE, "..", "data", "scraper-state.json")
DEFAULT_PROFILE = os.path.join(HERE, "profile.yaml")
DEFAULT_OUT = os.path.join(HERE, "config.yaml")

# alpha-hunt knows how to fill exactly these three ATSes' forms.
SUPPORTED_ATS = {"ashby", "greenhouse", "lever"}


def load_yaml(path):
    with open(path, "r") as f:
        return yaml.safe_load(f) or {}


def company_matches(co, profile):
    """True when a registry company has recent postings in the eligible roles/level."""
    level = profile.get("level", "any")
    roles = set(profile.get("roles") or [])
    countries = set(profile.get("countries") or ["US", "IN"])
    hits = 0
    for job in co.get("lastJobs") or []:
        if job.get("country") not in countries:
            continue
        if level != "any" and job.get("career") not in (level, None, "unclear"):
            continue
        job_roles = set(job.get("roles") or [])
        if roles and not (job_roles & roles):
            continue
        hits += 1
    return hits


def pick_companies(state, profile):
    """Registry companies alpha-hunt can act on, best candidates first."""
    max_companies = int(profile.get("max_companies") or 40)
    scored = []
    for co in (state.get("companies") or {}).values():
        key = co.get("key") or ""
        ats, _, slug = key.partition(":")
        if ats not in SUPPORTED_ATS or not slug:
            continue
        hits = company_matches(co, profile)
        if hits > 0:
            scored.append((hits, co["company"], ats, slug))
    scored.sort(key=lambda s: (-s[0], s[1].lower()))
    return [
        {"name": name, "ats": ats, "board_token": slug}
        for _, name, ats, slug in scored[:max_companies]
    ]


def build_config(state, profile):
    cfg = {
        "keywords": profile.get("keywords") or [],
        "locations": profile.get("locations") or [],
        "exclude_keywords": profile.get("exclude_keywords") or [],
        "companies": pick_companies(state, profile),
        "applicant": profile.get("applicant") or {},
        "settings": profile.get("settings") or {},
        "broad_search": profile.get("broad_search") or {"enabled": False},
    }
    if not cfg["companies"]:
        print(
            "warning: no registry company matched the profile's roles/level — "
            "alpha-hunt will run but have nothing to apply to",
            file=sys.stderr,
        )
    return cfg


def main():
    state_path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_STATE
    out_path = sys.argv[2] if len(sys.argv) > 2 else DEFAULT_OUT
    if not os.path.exists(state_path):
        print(f"no scraper state at {state_path} — run the scrape first", file=sys.stderr)
        return 1
    with open(state_path, "r") as f:
        state = json.load(f)
    profile = load_yaml(DEFAULT_PROFILE)
    cfg = build_config(state, profile)
    with open(out_path, "w") as f:
        yaml.safe_dump(cfg, f, sort_keys=False, allow_unicode=True)
    print(f"wrote {out_path}: {len(cfg['companies'])} companies from the registry")
    return 0


if __name__ == "__main__":
    sys.exit(main())
