# HireLens UI — Implementation Guide

Owner: Savindi Ranasinghe (CB015432)

The frontend follows the 21-screen **HireLens UI (Light Mode)** prototype for
layout and product model. Its visual style uses the **Surge Global** brand
(see "Design system" below).

### Design system (dark "lens" theme, design v3)

The UI follows the clickable prototype in
[design/hirelens-design-v3.html](design/hirelens-design-v3.html). All styling
lives in `frontend/src/styles/hirelens.css`: tokens at the top, then one class
API that every page uses.

| Token | Value | Used for |
|---|---|---|
| Fonts | HireLens Sans (bundled from the design, `src/assets/fonts`), JetBrains Mono (codes) | All UI text |
| `--bg` | `#0E0808` | Page canvas |
| Panels (`.card`) | `#241416` → `#180D0E` gradient, `#4A2D31` border, 16px radius | Every panel; titles get a red diamond |
| `--primary` / `--brand` | `#D8323B` | Primary buttons, active nav, selected tabs and rows |
| `--purple` | `#B49BFF` | **AI only**: drafted, extracted or scored by AI (`.btn.ai`, `.banner.ai`, purple chips) |
| green / amber / blue | `#3FCF8E` / `#F3B544` / `#6FA8FF` | Status: met, partial, information |

Rules: **red = action and place, violet = AI, green/amber/blue = status.**
Notes (`.banner`) fade their colour in from the left with an icon tile.
Hover is light that moves, never an outline: buttons lift with a light sweep,
rows light up from the left, nav items show a glowing diamond, score buttons
fill like a glass. `prefers-reduced-motion` turns all of it off.

Responsive: below 1100px two-column layouts stack and wide tables scroll inside
their card; below 860px the sidebar becomes a compact top bar.
The app uses its own lens mark rather than the Surge wordmark shown in the prototype.

### Question packs: choose how many questions

On a question pack the interviewer picks **1–10 tailored questions** before
generating (`POST /interviews/:id/pack/generate` with `{ "count": n }`).
Questions aim at CV gaps first, then at strengths worth confirming; if more
questions are asked for than there are topics, topics are asked again from a
different angle and duplicates are skipped. Without `count` the old default
applies (3–4). The interviewer's own questions are kept, and the limit drops so
a pack never exceeds 15 questions. `GET /interviews/:id/pack` returns
`question_count: { min, max, default }` for the picker.

The biggest change from Sprint 1.1: **candidates no longer have accounts.**
HR adds candidates and uploads their CVs for a position. Staff sign in with
one of four roles.

---

## 1. Setup (one time)

1. **Tell Shruthi first.** The Supabase project is shared and labelled PRODUCTION.
2. **Run the migration** in the Supabase SQL Editor, *after* `sprint_1_2.sql`:
   [database/migrations/sprint_1_2_hirelens.sql](../database/migrations/sprint_1_2_hirelens.sql).
   It only adds tables and columns (guarded with `IF NOT EXISTS`), copies the
   old candidate profiles into the new `candidates` table, and makes existing
   HR users HR Admins. Nothing from Sprint 1.1 is deleted.
3. **Install and build** (new packages: `jszip` in the backend, fonts in the frontend):

   ```powershell
   cd backend; npm install; npm run build; npm start
   ```

   ```powershell
   cd frontend; npm install; npm run dev
   ```

4. Open <http://localhost:5173>, choose the **role tab** that matches your account
   (HR / Interviewer / Hiring manager / Management) and sign in.
   Test accounts from `sprint_1_2_test_accounts.sql` still work.

Optional backend settings in `backend/.env`:

| Variable | Purpose |
|---|---|
| `FRONTEND_URL` | Link used in user invitations (default `http://localhost:5173`) |
| `RETENTION_JOB_ENABLED=false` | Turns off the automatic retention deletion job |

HireLens sends no email. For invitations, password links, interview times, outcomes, reminders and data requests it shows HR the wording (or link) to pass on, and HR confirms it in the app. The confirmation is recorded in the audit log.

---

## 2. Screen map (prototype page → route)

| PDF | Screen | Route | Role |
|---|---|---|---|
| 01 | Sign in with a role | `/login` | everyone |
| 02 | HR home | `/hr` | HR |
| 03 | Create position (AI generates skills) | `/hr/positions/new` | HR |
| 04 | Review & approve skills list (versioned) | `/hr/positions/:id/skills` | HR |
| 05 | AI-use notice & confirmation log | `/hr/notice` | HR |
| 06 | Upload CVs & processing queue | `/hr/positions/:id/intake` | HR |
| 07 | Hidden-text defence (security scan) | `/hr/scans/:id` | HR |
| 08 | Ranked candidates (blind view) | `/hr/positions/:id/ranking` | HR |
| 09 | Candidate profile & evidence | `/hr/candidates/:id` | HR |
| 10 | Ranking validation | `/hr/validation` | HR |
| 11 | Pipeline stages (kanban) | `/hr/pipeline?position=:id` | HR |
| 12 | Outcome messages | `/hr/messages` | HR |
| 13 | Tailored question pack | `/interviews/:id/pack` | Interviewer |
| 14 | Rubric scoring & notes | `/interviews/:id/scorecard` | Interviewer |
| 15 | AI summary of interview notes | `/interviews/:id/summary` | Interviewer |
| 16 | Compare candidates side by side | `/hm/positions/:id/compare` | Hiring manager |
| 17 | Record the final decision | `/hm/decisions/:id` | Hiring manager |
| 18 | Management dashboard | `/mgmt` | Management |
| 19 | Export reports | `/mgmt/reports` | Management |
| 20 | Users & roles | `/admin/users` | HR Admin |
| 21 | Audit log | `/hr/audit` | HR |

Supporting screens that the prototype implies: Positions list, Candidates list,
Interview team (`/hr/positions/:id/team`), Data requests (`/hr/privacy`),
Security scans list, My interviews / Question packs / Scorecards / Summaries,
Shortlists (`/hm`), Decisions (`/hm/decisions`), Settings (`/admin/settings`),
invitation / password page (`/auth/callback`).

---

## 3. Human-in-the-loop rules (enforced on the server)

- The AI never shortlists, rejects or recommends. Only HR shortlists; only the
  hiring manager decides, with a rationale of at least 30 characters.
- Identity (name, photo, university) is hidden until a candidate is shortlisted.
- Hidden text in a CV is removed before scoring and flagged for a person to review.
- Interview scores are locked on submit; AI summaries are visible to others only
  after the interviewer approves them, and cannot contain a hire / reject recommendation.
- Outcome messages are sent only after HR ticks all four checklist items.
- Reports and dashboards contain totals only — no names or individual scores.
- Every important action is written to the audit log, which cannot be edited.

---

## 4. How it was checked

- Backend `npm run build` and frontend `tsc -b` + `vite build` pass with no errors.
- The backend starts and maps all 124 routes.
- Screens 01, 02, 07, 08, 11, 14, 16 and 18 were compared side by side with the
  PDF in a browser, using a local mock API with fictional sample data
  (no real database was touched).

**End-to-end test on the real database (after the migration, 15 Dec 2026).**
An automated script drove the whole flow over the API as the four Savindi test
accounts, using fictional CVs (one with hidden white text):
position → versioned skills → interview team → CV upload & processing →
hidden-text scan → blind ranking → shortlist (identity revealed) → pipeline
moves → question pack → scorecard → AI summary → comparison → final decision →
outcome message → ranking validation → data requests & deletion → management
dashboard & CSV/PDF exports → users, settings, audit log. It also checked the
role guards (e.g. an interviewer cannot open Users & roles; an unassigned
interviewer cannot score). First run: 124 of 127 checks passed — two failures
were mistakes in the test script, one was a real gap (question pack, below).
After the fixes, the follow-up runs (15 more checks, including validation
metrics on 5 CVs) all pass. Every screen was then viewed in a browser with that
real data.

Fixes made from this testing:

- **Question pack (INT-01):** a candidate with no CV gaps used to get no tailored
  questions. The pack now always has at least three: gap questions first, then
  green "Verify: <skill>" questions that ask for one specific example of a
  must-have skill the CV claims.
- **Ranking validation (HR-09):** the AI order now breaks ties exactly like the
  Ranked candidates screen, and the "top group" is at most half the sample, so
  top-k overlap and κ measure real agreement on small samples.
- **Speed:** HR home 6.2 s → ~1.9 s, notifications 3.0 s → 1.5 s, comparison
  3.9 s → ~1.9 s (independent database queries now run in parallel).
- **Candidate profile:** work-history dates showed "?–now" and companies kept a
  trailing comma; experience is now shown in whole years ("7 yrs"), as in the prototype.
- Small labels: approved summaries no longer show "AI draft"; the question pack
  title shows the candidate's name once revealed.

All test applications, candidate records and CV files were deleted afterwards
through the app's own deletion flow. The test position "E2E Test Full-Stack
Engineer" (SG-ENG-0005) is **closed**; the backend is not allowed to delete
positions, so remove it in the SQL Editor if wanted (see below). Audit-log
entries from the test remain, because the audit log cannot be edited.

```sql
-- Optional: remove the closed automated-test position completely
begin;
delete from public.position_assignments    where position_id = '65515cd5-2473-4d6a-82ae-f9941e087ffa';
delete from public.position_core_questions where position_id = '65515cd5-2473-4d6a-82ae-f9941e087ffa';
delete from public.rubric_criteria         where position_id = '65515cd5-2473-4d6a-82ae-f9941e087ffa';
delete from public.requirement_versions    where position_id = '65515cd5-2473-4d6a-82ae-f9941e087ffa';
delete from public.job_requirements        where position_id = '65515cd5-2473-4d6a-82ae-f9941e087ffa';
delete from public.positions where id = '65515cd5-2473-4d6a-82ae-f9941e087ffa' and title = 'E2E Test Full-Stack Engineer';
commit;
```

---

## 5. Known limitations

- The old Sprint 1.1 / early Sprint 1.2 screens (`frontend/src/components`,
  `App.css`, `index.css`) and backend folders (`src/applications`, `src/cv`,
  `src/screening`) are no longer used but were kept, because they belong to the
  shared history of the project. They are excluded from the backend build.
- `react-hooks/set-state-in-effect` lint warnings remain (style rule from the
  React Compiler preset); they do not affect the build or behaviour.
- The production JavaScript bundle is ~580 kB (168 kB gzipped); route-level
  code splitting would reduce it.
