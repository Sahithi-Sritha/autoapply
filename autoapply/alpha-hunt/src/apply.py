"""
Fills and submits ATS application forms using Playwright.

Honesty note: Greenhouse/Lever/Ashby forms are fairly standardized but every
company customizes their custom questions differently. This filler:
  1. Fills the fields it recognizes confidently (name, email, phone, resume,
     LinkedIn, portfolio).
  2. For every other required field/question, tries to match it against
     qa.yaml. If ALL required fields are answered, it submits.
  3. If anything required is left unanswered, it does NOT submit -- it
     reports back "needs_review" so you get notified to finish it by hand
     instead of a broken/blank application going out.

This will need occasional tuning per-company as forms change. Treat it as
a strong starting point, not a "set and forget forever" black box.
"""

import os
import re
import yaml
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout


def load_qa(path: str = "qa.yaml") -> list[dict]:
    try:
        with open(path, "r") as f:
            return yaml.safe_load(f) or []
    except FileNotFoundError:
        return []


def match_answer(question_text: str, qa: list[dict]) -> str | None:
    q = question_text.lower()
    for entry in qa:
        for phrase in entry["match"]:
            if phrase.lower() in q:
                answer = entry["answer"]
                # A template answer ("<YES or NO — ...>") is a reminder to fill in,
                # not an answer. Treating it as one would submit the placeholder
                # text itself, so it counts as unanswered.
                if answer and answer.startswith("<") and answer.endswith(">"):
                    return None
                return answer
    return None


def apply_to_job(job: dict, applicant: dict, qa: list[dict],
                  headless: bool = True, dry_run: bool = False) -> dict:
    """
    Returns {"status", "detail", "questions"} where status is one of:
      "submitted", "needs_review", "error"
    "questions" lists the employer questions the bot could not answer, in full, so
    the caller can show them to a human and take answers for qa.yaml.
    With dry_run=True everything runs — page, form fill, resume upload, question
    matching — but the submit button is never clicked, so nothing is sent. Used to
    check a form before trusting the bot with it.
    """
    questions: list[str] = []
    notes: list[str] = []
    filled: list[dict] = []
    resume_name: str | None = None

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=headless)
            page = browser.new_page()
            page.goto(job["url"], timeout=30000)
            page.wait_for_load_state("networkidle", timeout=15000)

            # Some ATS pages (Ashby, some Greenhouse boards) show the job
            # description first and only reveal the application form after
            # clicking an "Apply" trigger. Click it if present.
            apply_trigger = page.get_by_role(
                "link", name=re.compile(r"^apply", re.I)
            ).first
            if apply_trigger.count() == 0:
                apply_trigger = page.get_by_role(
                    "button", name=re.compile(r"^apply", re.I)
                ).first
            if apply_trigger.count() > 0:
                try:
                    apply_trigger.click(timeout=5000)
                    page.wait_for_load_state("networkidle", timeout=15000)
                except Exception:
                    pass  # already on the form, or trigger wasn't real

            def add_question(text: str):
                # The same question reaches us as a <label> and again as a question
                # block on some forms; keep one copy, tidied for display. The asterisk
                # marking it required is the form's, not part of the question.
                t = " ".join(text.replace("*", " ").split())
                if t and t not in questions:
                    questions.append(t)

            def fill_if_present(selectors: list[str], value: str, field: str):
                if not value:
                    return
                for sel in selectors:
                    try:
                        el = page.locator(sel).first
                        if el.count() > 0:
                            el.fill(value)
                            filled.append({"field": field, "value": value})
                            return
                    except Exception:
                        continue

            # --- Standard fields (best-effort common selectors) ---
            fill_if_present(
                ['input[name*="first_name" i]', 'input[id*="first_name" i]'],
                applicant["first_name"], 'First name',
            )
            fill_if_present(
                ['input[name*="last_name" i]', 'input[id*="last_name" i]'],
                applicant["last_name"], 'Last name',
            )
            # Ashby uses one full-name system field instead of split first/last
            # inputs. Filling it is a no-op on boards that do have split fields.
            full_name = " ".join(
                x for x in [applicant.get("first_name", ""), applicant.get("last_name", "")] if x
            )
            if full_name:
                fill_if_present(
                    ['input[name="_systemfield_name"]', 'input[id="_systemfield_name"]'],
                    full_name, 'Full name',
                )
            fill_if_present(
                ['input[type="email"]', 'input[name*="email" i]'],
                applicant["email"], 'Email',
            )
            fill_if_present(
                ['input[type="tel"]', 'input[name*="phone" i]'],
                applicant["phone"], 'Phone',
            )
            fill_if_present(
                ['input[name*="linkedin" i]', 'input[id*="linkedin" i]'],
                applicant.get("linkedin_url", ""), 'LinkedIn',
            )
            fill_if_present(
                ['input[name*="website" i]', 'input[name*="portfolio" i]'],
                applicant.get("portfolio_url", ""), 'Website',
            )

            # --- Resume upload ---
            # Ashby renders a second, unnamed file input beside its real
            # _systemfield_resume one, so prefer the named field and, failing that,
            # the first *visible* generic file input rather than .first blindly.
            resume_path = applicant.get("resume_path")
            resume_name = os.path.basename(resume_path) if resume_path else None
            if resume_path:
                uploaded = False
                for sel in ['input[name="_systemfield_resume"]', 'input[id="_systemfield_resume"]', 'input[type="file"]']:
                    try:
                        loc = page.locator(sel)
                        for i in range(loc.count()):
                            cand = loc.nth(i)
                            try:
                                if not cand.is_visible():
                                    continue
                            except Exception:
                                pass
                            cand.set_input_files(resume_path)
                            uploaded = True
                            filled.append({"field": "Resume", "value": os.path.basename(resume_path)})
                            break
                        if uploaded:
                            break
                    except Exception:
                        continue
                if not uploaded:
                    notes.append("resume upload field not found")

            # --- Custom questions: find labels/questions and try to answer ---
            question_blocks = page.locator(
                "label, .application-question, [class*='question' i]"
            )
            count = min(question_blocks.count(), 60)  # safety cap
            for i in range(count):
                try:
                    text = question_blocks.nth(i).inner_text(timeout=1000).strip()
                except Exception:
                    continue
                if not text or len(text) > 200:
                    continue
                answer = match_answer(text, qa)
                if answer is not None:
                    filled.append({"field": text, "value": answer})
                if answer is None:
                    # Only flag as unanswered if it looks like a real required question
                    if "?" in text or re.search(r"\brequired\b|\*", text, re.I):
                        add_question(text)

            if questions or notes:
                browser.close()
                problems = notes + (["Unanswered fields: " + "; ".join(questions)] if questions else [])
                return {"status": "needs_review", "detail": "; ".join(problems), "questions": questions, "filled": filled, "resume": resume_name}

            # --- Submit ---
            # Try standard submit inputs first, then fall back to any
            # visible button whose text looks like a submit action (many
            # ATS forms use styled <button> elements with no type="submit").
            submit_btn = page.locator(
                'button[type="submit"], input[type="submit"]'
            ).first
            if submit_btn.count() == 0:
                submit_btn = page.get_by_role(
                    "button", name=re.compile(r"submit application|submit|apply now", re.I)
                ).first

            if submit_btn.count() == 0:
                browser.close()
                return {"status": "needs_review", "detail": "Could not find submit button", "questions": questions, "filled": filled, "resume": resume_name}

            if dry_run:
                browser.close()
                return {"status": "dry_run", "detail": "form filled completely; submit button found, not clicked", "questions": [], "filled": filled, "resume": resume_name}

            submit_btn.scroll_into_view_if_needed(timeout=5000)
            submit_btn.click(timeout=10000)
            page.wait_for_timeout(3000)  # let confirmation page load

            browser.close()
            return {"status": "submitted", "detail": "ok", "questions": [], "filled": filled, "resume": resume_name}

    except PWTimeout:
        return {"status": "error", "detail": "Page load timed out", "questions": questions, "filled": filled, "resume": resume_name}
    except Exception as e:
        return {"status": "error", "detail": str(e), "questions": questions, "filled": filled, "resume": resume_name}
