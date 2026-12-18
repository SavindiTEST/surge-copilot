-- =====================================================================
-- AI-Assisted Hiring Copilot - Sprint 1.2 database migration
-- Owner: Savindi Ranasinghe (Sprint 1.2)
--
-- Run ONCE in the Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- The script is written to be safe to re-run: it uses IF NOT EXISTS and
-- ON CONFLICT where possible and does not delete any Sprint 1.1 data.
--
-- Security model for the new Sprint 1.2 tables:
--   * Row Level Security is ENABLED on every new table.
--   * No policies are created for anon/authenticated, so browsers can never
--     read or write these tables directly (deny by default).
--   * Only the NestJS backend (service_role key, server-side only) accesses
--     them, and every endpoint checks the user's role and ownership/assignment
--     before reading or writing.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- SYS-01b: Interviewer, Hiring Manager and Management roles
-- ---------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select conname
    from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.profiles drop constraint %I', r.conname);
  end loop;
end $$;

alter table public.profiles
  add constraint profiles_role_check
  check (role in ('hr', 'candidate', 'interviewer', 'hiring_manager', 'management'));

-- The backend must read staff names/roles (assignments, comparison view).
-- service_role is only ever used on the server.
grant select on public.profiles to service_role;

-- The backend needs these privileges for pipeline updates, data deletion
-- requests (HR-12 / CAN-04) and the retention job. RLS still applies to
-- browser roles; service_role is server-side only.
grant select, insert, update, delete on
  public.applications,
  public.cv_documents,
  public.parsed_profiles,
  public.matching_results,
  public.security_flags
to service_role;

grant select on public.positions, public.job_requirements to service_role;
grant insert on public.audit_logs to service_role;

-- ---------------------------------------------------------------------
-- Position assignments (who interviews / who is hiring manager)
-- ---------------------------------------------------------------------
create table if not exists public.position_assignments (
  id uuid primary key default gen_random_uuid(),
  position_id uuid not null references public.positions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  assignment_role text not null check (assignment_role in ('interviewer', 'hiring_manager')),
  assigned_by uuid references public.profiles(id) on delete set null,
  assigned_at timestamptz not null default now(),
  unique (position_id, user_id, assignment_role)
);

-- ---------------------------------------------------------------------
-- HR-07 pipeline stages, CAN-02 notice/retention, CAN-04 withdrawal
-- ---------------------------------------------------------------------
alter table public.applications
  add column if not exists stage text not null default 'applied',
  add column if not exists stage_updated_at timestamptz not null default now(),
  add column if not exists closed_reason text,
  add column if not exists source text not null default 'candidate_portal',
  add column if not exists notice_version text,
  add column if not exists notice_accepted_at timestamptz,
  add column if not exists retention_until timestamptz,
  add column if not exists consent_withdrawn_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'applications_stage_check'
      and conrelid = 'public.applications'::regclass
  ) then
    alter table public.applications
      add constraint applications_stage_check
      check (stage in ('applied', 'screened', 'shortlisted', 'interview', 'offer', 'hired', 'closed'));
  end if;
end $$;

-- Back-fill existing Sprint 1.1 applications.
update public.applications
set stage = case status
    when 'shortlisted' then 'shortlisted'
    when 'under_review' then 'screened'
    when 'not_shortlisted' then 'screened'
    else 'applied'
  end
where stage = 'applied'
  and status in ('shortlisted', 'under_review', 'not_shortlisted');

update public.applications
set retention_until = applied_at + interval '12 months'
where retention_until is null;

create table if not exists public.application_stage_history (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  from_stage text,
  to_stage text not null,
  reason text,
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now()
);

create index if not exists idx_stage_history_application
  on public.application_stage_history (application_id, changed_at);

-- ---------------------------------------------------------------------
-- INT-01 Tailored interview question packs
-- ---------------------------------------------------------------------
create table if not exists public.position_core_questions (
  id uuid primary key default gen_random_uuid(),
  position_id uuid not null references public.positions(id) on delete cascade,
  question_text text not null check (char_length(trim(question_text)) between 5 and 1000),
  sort_order int not null default 0,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.interview_question_packs (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null unique references public.applications(id) on delete cascade,
  position_id uuid not null references public.positions(id) on delete cascade,
  requirements_fingerprint text not null,
  generation_method text not null,
  generated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.interview_questions (
  id uuid primary key default gen_random_uuid(),
  pack_id uuid not null references public.interview_question_packs(id) on delete cascade,
  question_text text not null check (char_length(trim(question_text)) between 5 and 1000),
  question_type text not null check (question_type in ('gap', 'custom')),
  requirement_id uuid references public.job_requirements(id) on delete set null,
  skill_name text,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- INT-02 Shared rubric and immutable interviewer scores
-- ---------------------------------------------------------------------
create table if not exists public.rubric_criteria (
  id uuid primary key default gen_random_uuid(),
  position_id uuid not null references public.positions(id) on delete cascade,
  name text not null,
  description text,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.interview_evaluations (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  interviewer_id uuid not null references public.profiles(id) on delete cascade,
  submitted_at timestamptz not null default now(),
  unique (application_id, interviewer_id)
);

create table if not exists public.interview_scores (
  id uuid primary key default gen_random_uuid(),
  evaluation_id uuid not null references public.interview_evaluations(id) on delete cascade,
  criterion_id uuid not null references public.rubric_criteria(id) on delete cascade,
  score int not null check (score between 1 and 5),
  note text not null check (char_length(trim(note)) > 0),
  unique (evaluation_id, criterion_id)
);

-- Scores are saved exactly as entered: no UPDATE is ever allowed
-- (not by the AI, not by the backend, not by anyone).
create or replace function public.prevent_update()
returns trigger
language plpgsql
as $$
begin
  raise exception '% records cannot be modified once saved', tg_table_name;
end;
$$;

drop trigger if exists trg_interview_scores_immutable on public.interview_scores;
create trigger trg_interview_scores_immutable
  before update on public.interview_scores
  for each row execute function public.prevent_update();

drop trigger if exists trg_interview_evaluations_immutable on public.interview_evaluations;
create trigger trg_interview_evaluations_immutable
  before update on public.interview_evaluations
  for each row execute function public.prevent_update();

-- ---------------------------------------------------------------------
-- INT-03 AI summary of interview notes (interviewer approves)
-- ---------------------------------------------------------------------
create table if not exists public.interview_summaries (
  id uuid primary key default gen_random_uuid(),
  evaluation_id uuid not null unique references public.interview_evaluations(id) on delete cascade,
  overall_impression text not null default '',
  strengths jsonb not null default '[]'::jsonb,
  concerns jsonb not null default '[]'::jsonb,
  evidence jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'approved')),
  generation_method text not null,
  flagged_terms jsonb not null default '[]'::jsonb,
  edited_by_interviewer boolean not null default false,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- HM-02 Final decision (append-only)
-- ---------------------------------------------------------------------
create table if not exists public.hiring_decisions (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  decided_by uuid references public.profiles(id) on delete set null,
  decision text not null check (decision in ('hire', 'do_not_hire', 'on_hold')),
  reason text not null check (char_length(trim(reason)) >= 20),
  created_at timestamptz not null default now()
);

drop trigger if exists trg_hiring_decisions_immutable on public.hiring_decisions;
create trigger trg_hiring_decisions_immutable
  before update on public.hiring_decisions
  for each row execute function public.prevent_update();

-- ---------------------------------------------------------------------
-- HR-08 Outcome message templates and messages
-- ---------------------------------------------------------------------
create table if not exists public.message_templates (
  id uuid primary key default gen_random_uuid(),
  stage text not null check (stage in ('applied', 'screened', 'shortlisted', 'interview', 'offer', 'hired', 'closed')),
  name text not null unique,
  subject text not null,
  body text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.message_templates (stage, name, subject, body) values
('applied', 'Application received',
 'Your application for {{position_title}}',
 E'Dear {{candidate_name}},\n\nThank you for applying for the {{position_title}} role. We have received your application and our team will review it carefully.\n\nWe will contact you again once a decision has been made about the next step.\n\nKind regards,\nThe Recruitment Team'),
('shortlisted', 'Shortlisted for interview',
 'Next steps for {{position_title}}',
 E'Dear {{candidate_name}},\n\nThank you for your interest in the {{position_title}} role. We are pleased to let you know that you have been shortlisted for an interview.\n\nWe will contact you shortly to arrange a suitable time.\n\nKind regards,\nThe Recruitment Team'),
('interview', 'Interview invitation',
 'Interview invitation: {{position_title}}',
 E'Dear {{candidate_name}},\n\nWe would like to invite you to an interview for the {{position_title}} role. The interview will focus on the skills and experience described in the job description.\n\nPlease reply to confirm your availability.\n\nKind regards,\nThe Recruitment Team'),
('offer', 'Offer',
 'Offer for {{position_title}}',
 E'Dear {{candidate_name}},\n\nThank you for the time you spent with us during the selection process. We are delighted to offer you the {{position_title}} role.\n\nA member of our team will contact you with the details of the offer.\n\nKind regards,\nThe Recruitment Team'),
('hired', 'Welcome',
 'Welcome to the team',
 E'Dear {{candidate_name}},\n\nWe are very happy that you have accepted the {{position_title}} role. We will be in touch with the details of your first day.\n\nKind regards,\nThe Recruitment Team'),
('closed', 'Unsuccessful application',
 'Your application for {{position_title}}',
 E'Dear {{candidate_name}},\n\nThank you for applying for the {{position_title}} role and for the time you invested in your application.\n\nAfter careful consideration, we will not be progressing your application further on this occasion. This decision was difficult and does not reflect on your value as a professional.\n\nWe wish you every success in your career and encourage you to apply for future roles that match your skills.\n\nKind regards,\nThe Recruitment Team')
on conflict (name) do nothing;

create table if not exists public.outcome_messages (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  template_id uuid references public.message_templates(id) on delete set null,
  stage text not null,
  subject text not null,
  body text not null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'sent')),
  ai_drafted boolean not null default false,
  recipient_email text,
  delivery_channel text,
  created_by uuid references public.profiles(id) on delete set null,
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- CAN-04 / HR-12 Data copy, deletion and consent withdrawal requests
-- ---------------------------------------------------------------------
create table if not exists public.data_requests (
  id uuid primary key default gen_random_uuid(),
  reference_code text not null unique,
  application_id uuid references public.applications(id) on delete set null,
  candidate_id uuid references public.profiles(id) on delete set null,
  position_id uuid references public.positions(id) on delete set null,
  request_type text not null check (request_type in ('copy', 'deletion', 'withdrawal', 'retention_expiry')),
  status text not null default 'logged' check (status in ('logged', 'completed')),
  source text not null check (source in ('candidate', 'hr', 'system')),
  notes text,
  logged_by uuid references public.profiles(id) on delete set null,
  completed_by uuid references public.profiles(id) on delete set null,
  completed_at timestamptz,
  outcome text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- HR-09 AI ranking validation against experienced recruiters
-- ---------------------------------------------------------------------
create table if not exists public.ranking_validations (
  id uuid primary key default gen_random_uuid(),
  position_id uuid not null references public.positions(id) on delete cascade,
  top_k int not null check (top_k >= 1),
  recruiter_ranking jsonb not null,
  ai_ranking jsonb not null,
  overlap_count int not null,
  agreement_pct numeric(5, 2) not null,
  rank_correlation numeric(6, 3),
  target_pct numeric(5, 2) not null,
  passed boolean not null,
  differences jsonb not null default '[]'::jsonb,
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Lock down every new table: RLS on, browser roles have no access,
-- server role (backend) has full access.
-- ---------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'position_assignments',
    'application_stage_history',
    'position_core_questions',
    'interview_question_packs',
    'interview_questions',
    'rubric_criteria',
    'interview_evaluations',
    'interview_scores',
    'interview_summaries',
    'hiring_decisions',
    'message_templates',
    'outcome_messages',
    'data_requests',
    'ranking_validations'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

commit;

-- Quick check (should list the 14 new tables):
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'position_assignments', 'application_stage_history', 'position_core_questions',
    'interview_question_packs', 'interview_questions', 'rubric_criteria',
    'interview_evaluations', 'interview_scores', 'interview_summaries',
    'hiring_decisions', 'message_templates', 'outcome_messages',
    'data_requests', 'ranking_validations'
  )
order by table_name;
