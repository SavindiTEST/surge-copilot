-- =====================================================================
-- HireLens UI alignment (Sprint 1.2, part 2)
-- Owner: Savindi Ranasinghe
--
-- Run ONCE in the Supabase SQL Editor AFTER sprint_1_2.sql.
-- Safe to re-run: every change uses IF NOT EXISTS / ON CONFLICT guards.
-- No Sprint 1.1 data is deleted.
--
-- What changes (from the HireLens UI prototype):
--   * Candidates are NOT system users. HR adds candidates and uploads
--     their CVs. A new `candidates` table holds people without accounts,
--     and applications point to it (existing applications are linked to
--     a candidate record copied from their old candidate profile).
--   * Positions get a reference (SG-ENG-0001), department, location and
--     a versioned skills list (HR-02): requirement_versions.
--   * Skills get an importance (High / Med / Low).
--   * Each CV gets a hidden-text security scan, quoted evidence per skill
--     with strength (Strong / Met / Partial / Missing) and an OCR
--     confidence.
--   * Pipeline gains a "Manager review" stage.
--   * Interview questions get a title, CV-gap label, minutes and
--     follow-ups; question packs can be shared with the panel.
--   * Settings, report exports, HR notes and HR admins.
--
-- Security model is unchanged: RLS on, no browser access to new tables,
-- the NestJS backend (service_role, server-side only) checks every role.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- Backend privileges needed by the HireLens screens
-- ---------------------------------------------------------------------
grant select, insert, update on public.positions to service_role;
grant select, insert, update on public.job_requirements to service_role;
grant select, insert on public.audit_logs to service_role;
grant select, update on public.profiles to service_role;
grant insert on public.profiles to service_role;

-- ---------------------------------------------------------------------
-- HR admins (Users & roles screen)
-- ---------------------------------------------------------------------
alter table public.profiles
  add column if not exists is_admin boolean not null default false;

-- Existing HR accounts become admins so someone can manage users.
update public.profiles set is_admin = true where role = 'hr' and is_admin = false;

-- ---------------------------------------------------------------------
-- Candidates without accounts
-- ---------------------------------------------------------------------
create sequence if not exists public.candidate_number_seq start 1;

create table if not exists public.candidates (
  id uuid primary key default gen_random_uuid(),
  candidate_number int not null unique default nextval('public.candidate_number_seq'),
  full_name text not null check (char_length(trim(full_name)) between 1 and 200),
  name_source text not null default 'hr' check (name_source in ('hr', 'cv', 'file')),
  email text check (email is null or char_length(email) <= 320),
  phone text check (phone is null or char_length(phone) <= 50),
  legacy_profile_id uuid unique references public.profiles(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.applications
  add column if not exists candidate_record_id uuid references public.candidates(id) on delete cascade;

-- Copy every existing candidate profile that has an application.
insert into public.candidates (full_name, name_source, email, legacy_profile_id)
select p.full_name, 'hr', u.email, p.id
from public.profiles p
join auth.users u on u.id = p.id
where p.id in (select distinct candidate_id from public.applications where candidate_id is not null)
on conflict (legacy_profile_id) do nothing;

update public.applications a
set candidate_record_id = c.id
from public.candidates c
where c.legacy_profile_id = a.candidate_id
  and a.candidate_record_id is null;

-- New applications are created by HR for a candidate record, so the old
-- account link becomes optional.
alter table public.applications alter column candidate_id drop not null;

create unique index if not exists applications_candidate_record_position_key
  on public.applications (candidate_record_id, position_id)
  where candidate_record_id is not null;

-- AI-use notice confirmation recorded by HR (HR-11 / CAN-02)
alter table public.applications
  add column if not exists notice_confirmed_by uuid references public.profiles(id) on delete set null,
  add column if not exists interview_at timestamptz,
  add column if not exists identity_revealed_at timestamptz;

-- Blind screening: identity is revealed to HR only once shortlisted.
update public.applications
set identity_revealed_at = stage_updated_at
where identity_revealed_at is null
  and stage in ('shortlisted', 'interview', 'offer', 'hired');

-- ---------------------------------------------------------------------
-- Pipeline: add the "Manager review" stage
-- ---------------------------------------------------------------------
alter table public.applications drop constraint if exists applications_stage_check;
alter table public.applications
  add constraint applications_stage_check
  check (stage in ('applied', 'screened', 'shortlisted', 'interview', 'manager_review', 'offer', 'hired', 'closed'));

alter table public.message_templates drop constraint if exists message_templates_stage_check;
alter table public.message_templates
  add constraint message_templates_stage_check
  check (stage in ('applied', 'screened', 'shortlisted', 'interview', 'manager_review', 'offer', 'hired', 'closed'));

-- ---------------------------------------------------------------------
-- Positions: reference, department, location, skills-list version
-- ---------------------------------------------------------------------
create sequence if not exists public.position_number_seq start 1;

alter table public.positions
  add column if not exists reference text,
  add column if not exists department text,
  add column if not exists location text,
  add column if not exists requirements_version int not null default 0,
  add column if not exists closed_at timestamptz;

update public.positions
set reference = 'SG-GEN-' || lpad(nextval('public.position_number_seq')::text, 4, '0')
where reference is null;

create unique index if not exists positions_reference_key on public.positions (reference);

-- Approved positions created in Sprint 1.1 start at version 1.
update public.positions
set requirements_version = 1
where status = 'approved' and requirements_version = 0;

-- Skills: importance, order and soft removal (keeps old evidence intact)
alter table public.job_requirements
  add column if not exists importance text not null default 'medium',
  add column if not exists sort_order int not null default 0,
  add column if not exists is_removed boolean not null default false;

alter table public.job_requirements drop constraint if exists job_requirements_importance_check;
alter table public.job_requirements
  add constraint job_requirements_importance_check
  check (importance in ('high', 'medium', 'low'));

update public.job_requirements
set importance = case when requirement_type = 'must_have' then 'high' else 'low' end
where importance = 'medium';

-- HR-02: every saved/approved skills list is a version
create table if not exists public.requirement_versions (
  id uuid primary key default gen_random_uuid(),
  position_id uuid not null references public.positions(id) on delete cascade,
  version int not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'approved', 'superseded')),
  items jsonb not null default '[]'::jsonb,
  change_summary text,
  generation_method text not null default 'hr' check (generation_method in ('ai', 'rules', 'hr')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  unique (position_id, version)
);

-- Snapshot of every approved Sprint 1.1 list as version 1
insert into public.requirement_versions (position_id, version, status, items, change_summary, generation_method, approved_at)
select p.id, 1, 'approved',
  coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'skill_name', r.skill_name, 'requirement_type', r.requirement_type,
      'importance', r.importance, 'sort_order', r.sort_order) order by r.created_at)
    from public.job_requirements r
    where r.position_id = p.id and r.is_approved = true and r.is_removed = false
  ), '[]'::jsonb),
  'Approved in Sprint 1.1', 'ai', p.updated_at
from public.positions p
where p.status = 'approved'
on conflict (position_id, version) do nothing;

-- ---------------------------------------------------------------------
-- CV processing details
-- ---------------------------------------------------------------------
alter table public.cv_documents
  add column if not exists file_format text,
  add column if not exists ocr_confidence numeric,
  add column if not exists attention_reason text,
  add column if not exists processing_started_at timestamptz,
  add column if not exists processed_at timestamptz,
  add column if not exists uploaded_by uuid references public.profiles(id) on delete set null,
  add column if not exists page_count int;

alter table public.parsed_profiles
  add column if not exists structured jsonb,
  add column if not exists years_experience numeric,
  add column if not exists requirements_version int not null default 0,
  add column if not exists score numeric,
  add column if not exists score_with_hidden numeric,
  add column if not exists extraction_method text;

alter table public.matching_results
  add column if not exists strength text,
  add column if not exists quote text,
  add column if not exists location text,
  add column if not exists method text;

alter table public.matching_results drop constraint if exists matching_results_strength_check;
alter table public.matching_results
  add constraint matching_results_strength_check
  check (strength is null or strength in ('strong', 'met', 'partial', 'missing'));

-- Hidden-text defence (HR-05): one scan per CV document
create table if not exists public.cv_security_scans (
  id uuid primary key default gen_random_uuid(),
  cv_document_id uuid not null unique references public.cv_documents(id) on delete cascade,
  findings jsonb not null default '[]'::jsonb,
  flagged boolean not null default false,
  hidden_word_count int not null default 0,
  status text not null default 'open' check (status in ('open', 'reviewed', 'escalated', 'clear')),
  review_note text,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

-- HR notes on a candidate profile
create table if not exists public.application_notes (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  note text not null check (char_length(trim(note)) between 1 and 2000),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Interviews
-- ---------------------------------------------------------------------
alter table public.interview_questions
  add column if not exists title text,
  add column if not exists gap_label text,
  add column if not exists minutes int not null default 8,
  add column if not exists follow_ups jsonb not null default '[]'::jsonb;

alter table public.interview_questions drop constraint if exists interview_questions_minutes_check;
alter table public.interview_questions
  add constraint interview_questions_minutes_check check (minutes between 1 and 60);

alter table public.position_core_questions
  add column if not exists minutes int not null default 5;

alter table public.interview_question_packs
  add column if not exists shared_at timestamptz,
  add column if not exists shared_by uuid references public.profiles(id) on delete set null;

alter table public.interview_summaries
  add column if not exists edit_count int not null default 0;

-- INT-02 "Save draft": submitted scores are immutable, so unsubmitted
-- scorecards live here until the interviewer submits them.
create table if not exists public.interview_scorecard_drafts (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  interviewer_id uuid not null references public.profiles(id) on delete cascade,
  scores jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (application_id, interviewer_id)
);

-- ---------------------------------------------------------------------
-- Hiring decisions: rationale may be shared with HR
-- ---------------------------------------------------------------------
alter table public.hiring_decisions
  add column if not exists share_with_hr boolean not null default true;

-- ---------------------------------------------------------------------
-- Outcome messages: templates owned by HR, approval checklist
-- ---------------------------------------------------------------------
alter table public.message_templates
  add column if not exists created_by uuid references public.profiles(id) on delete set null,
  add column if not exists sort_order int not null default 0;

alter table public.outcome_messages
  add column if not exists checklist jsonb not null default '{}'::jsonb;

-- Templates from the HireLens prototype ({{candidate_name}}, {{position}})
insert into public.message_templates (stage, name, subject, body, sort_order) values
('shortlisted', 'Shortlisted — next steps', 'Next steps for your {{position}} application',
'Dear {{candidate_name}},

Thank you for applying for the {{position}} role. We are pleased to let you know that you have been shortlisted for the next stage.

Our team will contact you shortly to arrange an interview at a time that suits you.

With our best wishes,
The Hiring Team', 1),
('interview', 'Interview invitation', 'Interview invitation — {{position}}',
'Dear {{candidate_name}},

We would like to invite you to an interview for the {{position}} role. The conversation will focus on your experience and the skills listed for the role.

Please reply to this email with two or three times that work for you this week.

With our best wishes,
The Hiring Team', 2),
('closed', 'Not progressing — after screening', 'Your application for {{position}}',
'Dear {{candidate_name}},

Thank you for your interest in the {{position}} role and for the time you put into your application.

After careful consideration, we have decided not to move forward with your application at this time. This decision was made by our hiring team.

We would be glad to keep your details for future roles — just reply to this email to let us know.

With our best wishes,
The Hiring Team', 3),
('closed', 'Not progressing — after interview', 'Your application for {{position}}',
'Dear {{candidate_name}},

Thank you for the time and care you put into your application and for speaking with our team.

After careful consideration, we have decided not to move forward with your application for the {{position}} role at this time. This was a close decision and was made by our hiring team.

We would be glad to keep your details for future roles — just reply to this email to let us know.

With our best wishes,
The Hiring Team', 4),
('offer', 'Offer', 'Your offer for {{position}}',
'Dear {{candidate_name}},

Thank you for the time you invested throughout our interview process. We are delighted to offer you the {{position}} role.

A member of our team will contact you shortly with the full details of the offer.

With our best wishes,
The Hiring Team', 5)
on conflict (name) do update
  set stage = excluded.stage,
      subject = excluded.subject,
      body = excluded.body,
      sort_order = excluded.sort_order,
      is_active = true
  where public.message_templates.created_by is null;

-- Older Sprint 1.2 templates used {{position_title}}; HireLens uses {{position}}
update public.message_templates
set subject = replace(subject, '{{position_title}}', '{{position}}'),
    body = replace(body, '{{position_title}}', '{{position}}');

-- Keep the prototype's five templates first in the list
update public.message_templates set is_active = false
where name not in (
  'Shortlisted — next steps', 'Interview invitation', 'Not progressing — after screening',
  'Not progressing — after interview', 'Offer'
) and created_by is null;

-- ---------------------------------------------------------------------
-- Ranking validation (HR-09): several recruiters, thresholds, metrics
-- ---------------------------------------------------------------------
alter table public.ranking_validations
  add column if not exists recruiters jsonb not null default '[]'::jsonb,
  add column if not exists metrics jsonb not null default '{}'::jsonb,
  add column if not exists thresholds jsonb not null default '{}'::jsonb,
  add column if not exists sample_size int;

-- ---------------------------------------------------------------------
-- Settings (notice text, stalled-stage threshold, validation thresholds)
-- ---------------------------------------------------------------------
create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.app_settings (key, value) values
('ai_notice', jsonb_build_object(
  'version', '1.0',
  'points', jsonb_build_array(
    jsonb_build_object('title', 'AI reads and ranks CVs',
      'text', 'An AI system reads your CV, extracts your skills and experience and ranks applications against the skills list for the role.'),
    jsonb_build_object('title', 'People make every hiring decision',
      'text', 'Recruiters and hiring managers decide who is shortlisted, interviewed and hired. AI never accepts or rejects you.'),
    jsonb_build_object('title', 'Identity is hidden during screening',
      'text', 'Your name, gender, age, photo and university are hidden from the ranking process.'),
    jsonb_build_object('title', 'How long we keep your data',
      'text', 'Kept for 6–12 months after the position closes, then deleted unless you consent to keep it.')
  ))),
('pipeline', jsonb_build_object('stalled_days', 5)),
('validation_thresholds', jsonb_build_object(
  'spearman', 0.75, 'top_overlap', 7, 'top_k', 10, 'kappa', 0.70, 'max_rank_gap', 12))
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- Management report exports (MGT-02)
-- ---------------------------------------------------------------------
create table if not exists public.report_exports (
  id uuid primary key default gen_random_uuid(),
  reports jsonb not null default '[]'::jsonb,
  format text not null check (format in ('csv', 'pdf')),
  range_from date,
  range_to date,
  department text,
  filename text not null,
  scheduled boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.report_schedules (
  id uuid primary key default gen_random_uuid(),
  reports jsonb not null default '[]'::jsonb,
  format text not null check (format in ('csv', 'pdf', 'both')),
  department text,
  created_by uuid references public.profiles(id) on delete cascade,
  active boolean not null default true,
  last_run_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Lock down the new tables
-- ---------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'candidates',
    'requirement_versions',
    'cv_security_scans',
    'application_notes',
    'app_settings',
    'report_exports',
    'report_schedules',
    'interview_scorecard_drafts'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

grant usage, select on sequence public.candidate_number_seq to service_role;
grant usage, select on sequence public.position_number_seq to service_role;

commit;

-- Quick check: should show 8 tables and how many candidates were linked.
select 'tables' as check, count(*)::text as result
from information_schema.tables
where table_schema = 'public'
  and table_name in ('candidates', 'requirement_versions', 'cv_security_scans',
    'application_notes', 'app_settings', 'report_exports', 'report_schedules',
    'interview_scorecard_drafts')
union all
select 'applications linked to a candidate', count(*)::text
from public.applications where candidate_record_id is not null
union all
select 'applications in total', count(*)::text from public.applications;
