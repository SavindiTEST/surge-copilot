# HireLens: AI-Assisted Hiring Copilot

A recruitment support system that helps HR screen CVs with evidence, while people make every decision.

## Academic Project

- Institution: APIIT Sri Lanka
- Module: COMP50074 — Professional Practice and Project Management
- Project Type: Group Software Development Project

## What it does

Staff sign in with one of four roles: **HR**, **Interviewer**, **Hiring manager** or **Management**. Candidates do not have accounts, and the system sends no email.

- HR creates a position, gets a suggested skills list from the job description and approves it.
- HR records how candidates gave consent, then uploads CVs in bulk. CVs still waiting for consent are stored but not read.
- Hidden or manipulative text is detected and flagged. Flagged CVs are never rejected automatically.
- CVs are scored against the approved list with evidence, during blind screening.
- HR ranks and shortlists. The AI never shortlists, rejects or hires.
- Interviews, decisions, messages, data requests, retention and reports follow.

## Technology

| Part | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Backend | NestJS, Node.js, TypeScript |
| Database, sign-in, file storage | Supabase |
| AI | Google Gemini API |
| CV reading | PDF.js, Mammoth, Tesseract.js (OCR) |

## Project structure

- `backend/` — NestJS API.
- `frontend/` — React app.
- `database/` — migrations, sample data and database notes.
- `docs/` — [screens](docs/HIRELENS_UI.md) and [Sprint 1.2 notes](docs/SPRINT_1_2.md).

## Setup

You need Node.js, npm, Git, and access to the team's Supabase project. This repository does not include a full database export, so a brand new Supabase project cannot be built from it alone.

### 1. Get the code

```bash
git clone <repository-url>
cd <repository-folder>
```

### 2. Database

On a database that does not have them yet, run these in the Supabase SQL Editor, in this order:

1. `database/migrations/sprint_1_2.sql`
2. `database/migrations/sprint_1_2_hirelens.sql`
3. `database/migrations/design_guide_v3.sql`
4. `database/migrations/consent_after_upload.sql`
5. `database/migrations/audit_log_protection.sql`

### 3. Backend

```bash
cd backend
npm install
```

Copy `backend/.env.example` to `backend/.env` and fill in the values. Ask a teammate for the keys privately. **Never commit `.env`.**

| Variable | Purpose |
|---|---|
| `PORT` | Backend port (3000) |
| `SUPABASE_URL` | Supabase project address |
| `SUPABASE_KEY` | Publishable key |
| `SUPABASE_SECRET_KEY` | Secret server key |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini access |
| `AI_CV_EXTRACTION_ENABLED` | `true` to let AI read CVs (identity details are removed first). Use fictional CVs only. |
| `AI_INTERVIEW_ASSIST_ENABLED` | AI help for interview questions and summaries |
| `DATA_RETENTION_MONTHS`, `RETENTION_JOB_ENABLED` | Automatic deletion |
| `SEED_PASSWORD` | Only for the sample data script |

```bash
npm run build
npm start
```

### 4. Frontend

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. Keep both terminals running. In Windows PowerShell, use `npm.cmd` if `npm` is blocked.

## Signing in

Choose the tab that matches the account's role and use an `@surge.global` email. Ask the person who set up the database for the login details. Users are signed out after 30 minutes without activity.

- `node database/seed/surge_sample_data.mjs` creates sample accounts and data. It overwrites the sample staff passwords with `SEED_PASSWORD`, so agree with your team before running it.
- `node backend/change-logins.js` changes four sample accounts to role-based emails.

## Sprint 1

| Story | Feature |
|---|---|
| TECH-01 | Project setup and CV parsing |
| SYS-01 | Login with a role, sign-out after inactivity |
| SYS-02 | Audit log |
| HR-01 | Create a position and generate requirements |
| HR-02 | Approve the skills list |
| HR-11 | Candidate consent for AI use: source, optional proof file, Confirmed / Pending / Withdrawn |
| HR-10 | Bulk CV upload (each email is filled in from the CV; HR types it only if none is found) |
| HR-05 | Hidden-text defence |
| HR-03 | Structured profile and scoring with evidence |
| HR-06 | Blind screening |
| HR-04 | Ranking and manual shortlisting |

## Sprint 2 and 3

The other functional stories in the product backlog are also built: SYS-01b, HR-13, HR-10b, HR-14, INT-01, INT-02, INT-03, HR-07, HM-01, HM-02, HR-08, HR-12, HR-15, HR-16, MGT-01, MGT-02 and HR-09.

Two points to know:

- Interview notes are optional. INT-02 asks for a note on every score; the team chose to require the five scores only.
- HR-13 re-scoring never starts by itself. HR starts it from the ranking.

## Testing

Testing so far has been manual. Automated tests are planned for Sprint 2. Check a change builds with `npm run build` in both `backend` and `frontend`.

## Responsible AI

- AI-generated requirements need human approval.
- Identity details are removed from CV text before the AI reads it. The removal is rule-based, so test it with fictional CVs and do not treat it as guaranteed.
- Evidence must be found in the CV.
- No shortlisting, rejection or hiring happens without a person.
