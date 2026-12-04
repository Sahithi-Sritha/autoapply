#!/usr/bin/env python3
"""Remember the answers to questions alpha-hunt could not answer.

The page's Auto-apply button shows the questions a form asked when a run came back
"needs your review"; the ones you fill in are appended to qa.yaml here, so the next
run (this button and the scheduled hunt alike) answers them instead of asking again.

Reads one JSON document on stdin:

    {"answers": [{"question": "Why do you want to work here?", "answer": "..."}]}

Writes nothing but a RESULT: {...} line on stdout, so scripts/dev-server.js can pass
the outcome straight back to the browser:

    RESULT: {"saved": 2, "skipped": 1, "path": "autoapply/qa.yaml", "entries": [...]}

Questions already present in qa.yaml (same phrase, ignoring case and spacing) are
skipped rather than duplicated. The file's leading comments are kept: new entries are
appended as YAML, not re-serialised from the parsed document.
"""

import json
import os
import re
import sys

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
QA_PATH = os.path.join(HERE, "qa.yaml")

# A match phrase must be a plain substring of the question text as the bot reads it,
# minus the decorations forms add: the "required" asterisk, a trailing colon, and the
# whitespace inner_text() leaves behind.
def phrase_for(question: str) -> str:
    phrase = re.sub(r"[*:]+", " ", question)
    phrase = re.sub(r"\s+", " ", phrase).strip().lower()
    return phrase.rstrip("?").strip()


def already_covered(phrase: str, qa: list) -> bool:
    for entry in qa:
        for existing in entry.get("match") or []:
            e = " ".join(str(existing).lower().split()).rstrip("?").strip()
            if e and (e == phrase or e in phrase or phrase in e):
                return True
    return False


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        print("RESULT: " + json.dumps({"error": "expected JSON on stdin"}))
        return 2

    answers = payload.get("answers") if isinstance(payload, dict) else payload
    if not isinstance(answers, list):
        print("RESULT: " + json.dumps({"error": "answers must be a list"}))
        return 2

    try:
        with open(QA_PATH, "r") as f:
            qa = yaml.safe_load(f) or []
        if not isinstance(qa, list):
            qa = []
    except FileNotFoundError:
        qa = []

    new_entries = []
    skipped = 0
    for item in answers:
        if not isinstance(item, dict):
            continue
        question = str(item.get("question") or "").strip()
        answer = str(item.get("answer") or "").strip()
        if not question or not answer:
            continue
        phrase = phrase_for(question)
        if not phrase:
            continue
        # A template answer ("<YES or NO ...>") is a reminder to fill in, not an
        # answer: match_answer() ignores it, so storing one would keep the question
        # unanswered. Refuse it here rather than pretend it was saved.
        if answer.startswith("<") and answer.endswith(">"):
            print("RESULT: " + json.dumps({"error": f"That is still a placeholder, not an answer: {question}"}))
            return 2
        if already_covered(phrase, qa) or any(phrase_for(e["question"]) == phrase for e in new_entries):
            skipped += 1
            continue
        new_entries.append({"match": [phrase], "answer": answer, "question": question})

    if new_entries:
        block = yaml.safe_dump(
            [{"match": e["match"], "answer": e["answer"]} for e in new_entries],
            sort_keys=False,
            allow_unicode=True,
            width=1000,
        )
        with open(QA_PATH, "a") as f:
            # Keep the file's own formatting: one blank line between entries, and a
            # newline first if the last entry did not end with one.
            try:
                if os.path.getsize(QA_PATH) > 0:
                    with open(QA_PATH, "rb") as check:
                        check.seek(-1, os.SEEK_END)
                        if check.read(1) != b"\n":
                            f.write("\n")
            except OSError:
                pass
            f.write("\n" + block)

    print("RESULT: " + json.dumps({
        "saved": len(new_entries),
        "skipped": skipped,
        "path": os.path.relpath(QA_PATH, os.path.join(HERE, "..")),
        "entries": [{"question": e["question"], "answer": e["answer"]} for e in new_entries],
    }))
    return 0


if __name__ == "__main__":
    sys.exit(main())
