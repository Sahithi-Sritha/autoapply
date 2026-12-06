#!/usr/bin/env python3
"""Prepare candidate jobs (with descriptions) and extracted resume text for smart-apply.js.

Reads config.yaml, qa.yaml, seen_jobs.json, and resume.pdf (via pypdf when available),
fetches live Greenhouse/Lever/Ashby boards WITH descriptions, filters unseen eligible
roles, and prints JSON to stdout (or writes to the path in argv[1]).
"""

import html
import json
import re
import os
import sys
from pathlib import Path

import requests
import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "alpha-hunt" / "src"))

from state import filter_new_jobs, load_seen  # noqa: E402

TIMEOUT = 15


def extract_resume_text(pdf_path: Path) -> str:
    txt_path = pdf_path.with_suffix(".txt")
    if txt_path.exists():
        text = txt_path.read_text(encoding="utf-8", errors="ignore").strip()
        if len(text) >= 100:
            return text
    if not pdf_path.exists():
        return ""
    try:
        from pypdf import PdfReader

        reader = PdfReader(str(pdf_path))
        return "\n".join((page.extract_text() or "") for page in reader.pages).strip()
    except Exception as exc:
        print(f"[warn] could not read {pdf_path.name}: {exc}", file=sys.stderr)
        return ""


def fetch_board_with_descriptions(company: dict) -> list[dict]:
    ats = company.get("ats")
    token = company.get("board_token")
    name = company.get("name", token or "Unknown")
    out = []
    if ats == "greenhouse":
        r = requests.get(
            f"https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true",
            timeout=TIMEOUT,
        )
        r.raise_for_status()
        for j in r.json().get("jobs", []):
            out.append({
                "id": f"greenhouse:{token}:{j['id']}",
                "title": j.get("title", ""),
                "location": (j.get("location") or {}).get("name", ""),
                "url": j.get("absolute_url", ""),
                "ats": "greenhouse",
                "company_name": name,
                "html": html.unescape(j.get("content") or ""),
            })
    elif ats == "lever":
        r = requests.get(
            f"https://api.lever.co/v0/postings/{token}?mode=json",
            timeout=TIMEOUT,
        )
        r.raise_for_status()
        for j in r.json():
            sections = "".join(
                f"<h3>{html.escape(str(sec.get('text') or ''))}</h3>{sec.get('content') or ''}"
                for sec in (j.get("lists") or [])
            )
            desc = (j.get("description") or "") + sections + (j.get("additional") or "")
            out.append({
                "id": f"lever:{token}:{j['id']}",
                "title": j.get("text", ""),
                "location": (j.get("categories") or {}).get("location", ""),
                "url": j.get("hostedUrl", ""),
                "ats": "lever",
                "company_name": name,
                "html": desc,
            })
    elif ats == "ashby":
        r = requests.get(
            f"https://api.ashbyhq.com/posting-api/job-board/{token}",
            timeout=TIMEOUT,
        )
        r.raise_for_status()
        for j in r.json().get("jobs", []):
            out.append({
                "id": f"ashby:{token}:{j['id']}",
                "title": j.get("title", ""),
                "location": j.get("location", ""),
                "url": j.get("jobUrl", ""),
                "ats": "ashby",
                "company_name": name,
                "html": j.get("descriptionHtml") or j.get("descriptionPlain") or "",
            })
    return out


def fetch_single_job_description(url: str) -> dict:
    """Best-effort description fetch for an explicit URL (manual or Telegram).

    ATS pages carry hundreds of KB of scripts and styles before the posting text:
    Wayground's Lever page is 726 KB with the description far past the first 60 KB,
    which used to leave the scorer nothing to read ("No requirements could be
    found"). So strip the noise first, then cap what is left."""
    info = {"url": url, "title": "", "company_name": "", "html": "", "ats": None}
    try:
        r = requests.get(url, timeout=TIMEOUT, headers={"user-agent": "Mozilla/5.0"})
        if r.ok:
            html = r.text
            html = re.sub(r"(?is)<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", html)
            html = re.sub(r"(?s)<!--.*?-->", " ", html)
            info["html"] = html[:200000]
    except Exception:
        pass
    return info


def main():
    os.chdir(HERE)
    with open(HERE / "config.yaml", "r") as f:
        cfg = yaml.safe_load(f) or {}
    with open(HERE / "profile.yaml", "r") as f:
        profile = yaml.safe_load(f) or {}

    single_url = (os.environ.get("APPLY_JOB_URL") or "").strip()
    applicant = cfg.get("applicant") or profile.get("applicant") or {}
    resume_path = HERE / (applicant.get("resume_path") or "resume.pdf")
    resume_text = extract_resume_text(resume_path)
    settings = cfg.get("settings") or profile.get("settings") or {}
    min_score = int(settings.get("min_score") or 80)
    max_apps = int(settings.get("max_applications_per_run") or 5)

    if single_url:
        single = fetch_single_job_description(single_url)
        single["title"] = os.environ.get("APPLY_JOB_TITLE") or single["title"]
        single["company_name"] = os.environ.get("APPLY_JOB_COMPANY") or single["company_name"]
        payload = {
            "mode": "single",
            "minScore": min_score,
            "maxApps": 1,
            "resumeText": resume_text,
            "candidates": [single],
        }
    else:
        seen = load_seen()
        all_jobs = []
        for co in cfg.get("companies") or []:
            try:
                all_jobs.extend(fetch_board_with_descriptions(co))
            except Exception as exc:
                print(f"[warn] failed {co.get('name')}: {exc}", file=sys.stderr)
        fresh = filter_new_jobs(
            all_jobs,
            seen,
            cfg.get("keywords") or [],
            cfg.get("locations") or [],
            cfg.get("exclude_keywords") or [],
            cfg.get("must_include_all") or [],
        )
        payload = {
            "mode": "cron",
            "minScore": min_score,
            "maxApps": max_apps,
            "resumeText": resume_text,
            "candidates": fresh[:25],
        }

    out_json = json.dumps(payload)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(out_json, encoding="utf-8")
    else:
        print(out_json)
    return 0


if __name__ == "__main__":
    sys.exit(main())
