# Auto-apply

Every two hours, a GitHub Actions run applies for you to fresh roles at companies
this site already tracks — using [alpha-hunt](https://github.com/mr-ravi26/alpha-hunt)
(vendored under `alpha-hunt/`, MIT), driven by the company registry the site's own
scraper maintains.

## How the pieces fit

```
data/scraper-state.json          the site's registry: every company + its ATS + board token
        │
        ▼  autoapply/generate-config.py
autoapply/config.yaml            generated: companies whose recent postings match your profile
        │                        + your applicant details, keywords, caps (from profile.yaml)
        ▼  alpha-hunt/src/main.py
autoapply/data/seen_jobs.json    what was already applied to / notified, so nothing repeats
```

- **Auto-apply lane** — Greenhouse / Lever / Ashby forms are filled with your
  details and submitted **only when every required field can be answered**
  confidently. Anything ambiguous is never guessed: you get a Telegram ping to
  finish it by hand.
- **The Auto-apply button** on a posting runs the same filler for that one role.
  Run it from the local dev server and a "needs your review" answer lists the
  exact questions the form asked; answer them in the dialog and
  `save-answers.py` appends them to `qa.yaml`, so the next run — the button or
  the scheduled hunt — fills them in instead of asking again.
- **Notify-only lane** (optional, off by default) — Adzuna broad search sends
  matches to Telegram without applying.

## One-time setup

1. Fill in `profile.yaml` — especially `applicant` (your real details) and
   `level`/`roles` (what you're eligible for; these pick the companies).
2. Copy your resume to `autoapply/resume.pdf` (the path `profile.yaml` points at).
3. Copy `qa_template.yaml` (in the upstream repo) to `autoapply/qa.yaml` and add
   answers for the employer-specific questions you expect — work authorization,
   years of experience, and so on. This is what lets the bot submit instead of
   always deferring to you.
4. Create a Telegram bot via @BotFather and add these repo secrets:
   `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (AWS keys are already used by the
   deploy workflow; Adzuna's are optional).
5. Push. The `Auto-apply` workflow starts on its schedule; you can also run it
   from the Actions tab, or `gh workflow run auto-apply`.

## Files

| Path | What | Committed? |
|---|---|---|
| `profile.yaml` | your details + eligibility rules | yes (private repo only) |
| `resume.pdf`, `qa.yaml` | your resume and canned answers | yes (private repo only) |
| `config.yaml` | generated every run | no — regenerated |
| `data/` | seen-jobs state | yes, by the workflow itself |
| `alpha-hunt/` | the vendored bot (MIT) | yes |
| `save-answers.py` | appends the answers you give the review dialog to `qa.yaml` | yes |
| `data/applied.json` | every posting applied to, and its status — read by applied.html | yes |

## Honest limits

- Automated form submission sits in gray territory with some ATS providers; the
  bot's design mitigates the obvious failure modes (no guessing, no duplicate
  applications, per-run caps), but an employer can always tell — and a bad
  application is still your name on it. Keep `auto_submit_only_if_fully_answered`
  off and the caps low.
- The company list is only as good as the last scrape; run the scrape when the
  registry feels stale.
- Forms change. When a company's form confuses the filler you'll see it in the
  needs-review pings, not in a bad submission.
