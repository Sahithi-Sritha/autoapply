#!/usr/bin/env python3
"""Merge the repo's qa.yaml with answers saved on the site, for one run.

The site stores answers in two places that end up in the same bank: the
Targeting page's savedAnswers and the queue's answers (apply_answers). The
runner hands both here as one JSON list on stdin:

    [{"question": "...", "answer": "..."} | {"questionPattern": "...", "answer": "..."}]

    python3 merge-answers.py <output.yaml> < answers.json

Repo entries keep priority: a site answer only fills a question the repo file
does not already cover (same phrase rule as save-answers.py). Placeholder
answers ("<YES or NO ...>") are refused, same as save-answers.py. Writes the
merged bank to the output path and a RESULT: {"added": N, "total": M} line.
"""

import json
import os
import re
import sys

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
QA_PATH = os.path.join(HERE, "qa.yaml")


def phrase_for(question: str) -> str:
    phrase = re.sub(r"[*:]+", " ", question)
    phrase = re.sub(r"\s+", " ", phrase).strip().lower()
    return phrase.rstrip("?").strip()


def main() -> int:
    if len(sys.argv) != 2:
        print("RESULT: " + json.dumps({"error": "usage: merge-answers.py <output.yaml>"}))
        return 2
    out_path = sys.argv[1]
    try:
        payload = json.load(sys.stdin)
    except Exception:
        print("RESULT: " + json.dumps({"error": "expected JSON on stdin"}))
        return 2
    answers = payload if isinstance(payload, list) else payload.get("answers")
    if not isinstance(answers, list):
        answers = []

    try:
        with open(QA_PATH, "r") as f:
            repo = yaml.safe_load(f) or []
    except FileNotFoundError:
        repo = []
    if not isinstance(repo, list):
        repo = []

    covered = set()
    for entry in repo:
        for m in entry.get("match") or []:
            p = phrase_for(str(m))
            if p:
                covered.add(p)

    extra = []
    for item in answers:
        if not isinstance(item, dict):
            continue
        question = str(item.get("question") or item.get("questionPattern") or "").strip()
        answer = str(item.get("answer") or "").strip()
        if not question or not answer:
            continue
        if answer.startswith("<") and answer.endswith(">"):
            continue  # a placeholder is a reminder, not an answer
        phrase = phrase_for(question)
        if not phrase or phrase in covered:
            continue
        covered.add(phrase)
        extra.append({"match": [phrase], "answer": answer})

    with open(out_path, "w") as f:
        yaml.safe_dump(repo + extra, f, sort_keys=False, allow_unicode=True, width=1000)

    print("RESULT: " + json.dumps({"added": len(extra), "total": len(repo) + len(extra)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
