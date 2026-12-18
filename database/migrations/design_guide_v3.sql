-- HireLens design guide v3: columns the 37-screen design needs.
-- Run once in the Supabase SQL editor after sprint_1_2_hirelens.sql.
-- Every statement is safe to run again.

-- Screen 4: retention and AI-use notice version are set per position and
-- inherited by every CV uploaded to it.
alter table public.positions add column if not exists retention_months integer not null default 12
  check (retention_months between 1 and 24);
alter table public.positions add column if not exists notice_version text;

-- Screen 5: each skill carries points (must haves share 80, nice to haves 20).
-- When set, points replace the importance weight in the CV score.
alter table public.job_requirements add column if not exists points integer
  check (points is null or points between 0 and 100);

-- Screens 7-9: CVs are uploaded in a batch, then consent is recorded per CV
-- with its source and proof. Until consent is confirmed a CV is stored but
-- never read, scored or ranked.
alter table public.applications add column if not exists intake_batch uuid;
alter table public.applications add column if not exists consent_source text
  check (consent_source is null or consent_source in ('job_advert_form', 'email_reply', 'agency', 'phone_call', 'email_sent'));
alter table public.applications add column if not exists consent_proof text;
create index if not exists applications_intake_batch_idx on public.applications (intake_batch);

-- Screens 31-32: legal hold and retention extension (6 or 12 months, at
-- most 24 in total, proof required).
alter table public.applications add column if not exists retention_hold boolean not null default false;
alter table public.applications add column if not exists retention_hold_reason text;
alter table public.applications add column if not exists retention_extended_months integer not null default 0
  check (retention_extended_months between 0 and 24);

-- Screen 17: the interviewer booked for each interview.
alter table public.applications add column if not exists interviewer_id uuid references public.profiles(id) on delete set null;
create index if not exists applications_interviewer_idx on public.applications (interviewer_id, interview_at);

-- Screen 19: AI-written questions are labelled "AI draft" until a person edits them.
alter table public.interview_questions add column if not exists ai_written boolean not null default false;
alter table public.interview_questions add column if not exists edited boolean not null default false;

-- Screen 20: the shared rubric uses the five criteria in the design guide.
-- Rows keep their ids, so existing scores stay linked.
update public.rubric_criteria set name = 'Technical knowledge', description = 'Explains code clearly, knows why it works' where name = 'Technical depth';
update public.rubric_criteria set description = 'Breaks a problem down and tests ideas' where name = 'Problem solving';
update public.rubric_criteria set description = 'Clear, listens, checks understanding' where name = 'Communication';
update public.rubric_criteria set name = 'Teamwork', description = 'Works with others, handles disagreement' where name = 'Collaboration & mentoring';
update public.rubric_criteria set name = 'Learning mindset', description = 'Curious, acts on feedback' where name = 'Role fit (skills vs. approved list)';

-- Screen 24: the main reason and a snapshot of what the manager viewed are stored with the decision.
alter table public.hiring_decisions add column if not exists main_reason text;
alter table public.hiring_decisions add column if not exists snapshot jsonb;

-- Screens 28 and 29: outcome messages know their outcome and tone, and wait 30 seconds
-- (so HR can undo) before they are sent.
alter table public.outcome_messages add column if not exists kind text;
alter table public.outcome_messages add column if not exists tone text;
alter table public.outcome_messages add column if not exists send_after timestamptz;
alter table public.outcome_messages add column if not exists send_options jsonb;
alter table public.outcome_messages alter column template_id drop not null;
create index if not exists outcome_messages_pending_idx on public.outcome_messages (status, send_after);

-- Screen 30: data requests keep a checklist, a due date and a pseudonymous
-- label, so the entry still reads after the candidate's data is deleted.
alter table public.data_requests add column if not exists checklist jsonb not null default '{}'::jsonb;
alter table public.data_requests add column if not exists candidate_code text;
alter table public.data_requests add column if not exists candidate_label text;
alter table public.data_requests add column if not exists notify_email text;
alter table public.data_requests add column if not exists due_at timestamptz;

-- Screens 31-32: proof of the candidate's agreement to keep their CV longer,
-- and when a pending-consent reminder was last sent.
alter table public.applications add column if not exists retention_proof jsonb;
alter table public.applications add column if not exists retention_reminded_at timestamptz;
