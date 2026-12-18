# Sprint 1.2 — Implementation Guide

Owner: Savindi Ranasinghe (CB015432)

This document explains what was built in Sprint 1.2, how to set it up, and
how to test every story against its acceptance criteria.

> **Update:** the UI was rebuilt to match the HireLens prototype. Run
> `sprint_1_2_hirelens.sql` after `sprint_1_2.sql`, and see
> [HIRELENS_UI.md](HIRELENS_UI.md) for the new screens and routes.

---

## 1. Setup (one time)

1. **Run the database migration.**
   Supabase Dashboard → SQL Editor → New query → paste
   `database/migrations/sprint_1_2.sql` → **Run**.
   The last query lists the 14 new tables. The script is safe to re-run and
   does not delete Sprint 1.1 data.
2. **Create the test accounts for the new roles.**
   Run `database/seed/sprint_1_2_test_accounts.sql` the same way. It creates:

   | Email | Role |
   |---|---|
   | `savindi.interviewer@test.com` | Interviewer |
   | `savindi.interviewer2@test.com` | Interviewer |
   | `savindi.manager@test.com` | Hiring Manager |
   | `savindi.management@test.com` | Management |

   The password is set at the top of that file.
3. **Install and run** (from the project root):
   ```
   cd backend
   npm install
   npm run build
   npm start
   ```
   ```
   cd frontend
   npm install
   npm run dev
   ```
4. Optional settings are documented at the bottom of `backend/.env.example`
   (AI assistance switch, retention period, retention job).

---

## 2. Security model

- New tables have **Row Level Security enabled with no browser policies**:
  the browser can never read or write them directly.
- Only the NestJS backend (server-side secret key) reads/writes them, and
  every endpoint checks:
  - the user's **role** (`hr`, `candidate`, `interviewer`, `hiring_manager`, `management`);
  - **ownership** (HR can act only on positions they created — the same rule
    as Sprint 1.1 blind screening);
  - **assignment** (interviewers and hiring managers only see positions HR
    assigned them to).
- Every important action is written to `audit_logs` (SYS-02).
- Interview scores and hiring decisions are **immutable** (a database
  trigger blocks any UPDATE).
- The AI never makes or changes a decision. All AI output (questions,
  summaries, messages) is a draft that a person edits and approves, and each
  has a non-AI fallback if Gemini is unavailable.

---

## 3. Stories and where to find them

| Story | Where in the app | Backend module |
|---|---|---|
| SYS-01b Roles | Login routes each role to its own portal; HR → **Interview Team** tab | `common/roles.ts`, `team/` |
| HR-07 Pipeline stages | HR → **Pipeline & Messages** | `pipeline/` |
| CAN-03 Status page | Candidate → **My Application Status** | `pipeline/` (`GET /pipeline/mine`) |
| INT-01 Question pack | Interviewer → Open candidate → **Interview question pack** | `interviews/` |
| INT-02 Rubric scoring | Interviewer → **Shared scoring rubric** | `interviews/` |
| INT-03 AI summary | Interviewer → after scoring → **Summarise my notes** | `interviews/`, `ai/` |
| HM-01 Compare | Hiring Manager portal (HR: **Shortlist Comparison** tab) | `hiring/` |
| HM-02 Final decision | Hiring Manager portal → **Final decision** | `hiring/` |
| HR-08 Outcome messages | HR → Pipeline → **Messages** | `messages/` |
| CAN-02 AI notice | Candidate → notice above Available Positions | `privacy/notice.ts` |
| CAN-04 / HR-12 Data requests | Candidate → **My Data and Privacy**; HR → **Data Requests** | `privacy/` |
| MGT-01 Dashboard | Management portal (HR: **Reports** tab) | `reports/` |
| MGT-02 Export | **Export CSV / Export PDF** buttons | `reports/` |
| HR-09 Validation | HR → **AI Validation** | `validation/` |

### Scoring used for ranking (HM-01, HR-09)

`evidence score = (must-have met × 2 + nice-to-have met × 1) / (must-have total × 2 + nice-to-have total × 1)`

It uses only recorded evidence for the candidate's latest processed CV. A
requirement is "met" when Sprint 1.1 matching recorded evidence as `found`.

### Pipeline rules (HR-07)

Applied → Screened → Shortlisted → Interview → Offer → Hired.
Applied can go straight to Shortlisted (blind-screening shortlist).
Any open stage can be **Closed** (reason required). Hired and Closed are final.
Shortlisting in Sprint 1.1 blind screening moves the stage automatically.

---

## 4. Manual test checklist (TEST-01)

Use fictional CVs only.

### SYS-01b
- [ ] Log in with each of the four new accounts → each sees its own portal title.
- [ ] HR → Interview Team → assign both interviewers and the hiring manager to an approved position.
- [ ] Assigning an interviewer account as hiring manager is impossible (only matching roles are listed).
- [ ] An interviewer not assigned to a position sees "not assigned".

### CAN-02 / HR-07 / CAN-03
- [ ] Candidate: Apply button stays disabled until the notice checkbox is ticked.
- [ ] Candidate: after applying, the status page shows **Applied**, the progress bar and "Data kept until".
- [ ] HR: Pipeline → choose the position → candidate appears as **Applied** with no name (blind).
- [ ] HR: choose a "(not allowed)" stage → a warning explains the allowed next stages.
- [ ] HR: choose **Closed** without a reason → warning; with a reason → moves.
- [ ] HR: Stage history shows each move with HR name and date.
- [ ] HR: after **Shortlisted** the candidate's name is revealed.
- [ ] Candidate: status page updates (no HR names or internal reasons shown).

### INT-01 / INT-02 / INT-03
- [ ] Interviewer: open a shortlisted candidate → **Generate pack**.
- [ ] Every "Unverified" requirement has at least one gap question.
- [ ] Core questions are identical for two candidates of the same role.
- [ ] Type a question containing "How old are you?" → save is refused.
- [ ] Remove the only question for a gap → save is refused.
- [ ] Submit scores with one note empty → refused; complete form → submitted and locked.
- [ ] Try submitting again → "already submitted".
- [ ] **Summarise my notes** → summary in fixed format; other users cannot see it yet.
- [ ] Add "We should hire her" to the summary → save refused.
- [ ] Write a note mentioning age/appearance → the summary shows **Flagged for review**.
- [ ] Approve → visible to HR / hiring manager.

### HM-01 / HM-02
- [ ] Hiring manager sees only their assigned positions.
- [ ] Side-by-side table shows evidence score, must-have counts, interview averages, approved summaries.
- [ ] A candidate with a missing interviewer score shows **Incomplete**.
- [ ] Decision with a reason under 20 characters → refused; valid → saved with name and date.
- [ ] HR sees the comparison but cannot record a decision.

### HR-08
- [ ] HR → Messages → choose a template → **Draft with AI** → edit → **Save changes**.
- [ ] Send button only appears after **Approve**.
- [ ] Editing an approved message sends it back to draft.
- [ ] A message containing "married" or "age" cannot be approved.
- [ ] After sending, the candidate sees the message on their status page.

### CAN-04 / HR-12
- [ ] Candidate requests a **copy** → HR completes → both can download the JSON copy.
- [ ] Candidate **withdraws consent** → confirmation shown; candidate disappears from blind screening and AI validation immediately.
- [ ] HR logs a **deletion** → completes → CV, profile, scores, interview records are gone; the request record remains without personal details.
- [ ] HR → Data Requests → **Run check now** reports expired applications (none unless dates are in the past).

### MGT-01 / MGT-02
- [ ] Management portal shows totals, funnel, stage counts, time to hire, source of hire.
- [ ] Date and position filters change the numbers.
- [ ] Export CSV and PDF open without errors and contain no names or individual scores.
- [ ] Each export creates a `report_exported` row in `audit_logs`.

### HR-09
- [ ] HR → AI Validation → order the candidates as the recruiters ranked them (AI scores are hidden).
- [ ] Compare → shows overlap, agreement %, Spearman correlation, differences and pass/below target.
- [ ] Each run is kept in the history.

---

## 5. Known limitations

- No email is sent. HR passes messages on and confirms this in the app.
- "Partly met" is not available yet because Sprint 1.1 matching only records `found` / `unverified`.
- Requirement versioning (HR-02) is not implemented; question packs detect changes to the approved list with a fingerprint and show a warning.
- Personal-characteristic detection is keyword based and may miss or over-flag wording; it supports, not replaces, human review.
