-- Optional. Removes the empty candidate records left behind by uploads that
-- failed before this was fixed: a candidate and an application with no CV file.
-- Run in the Supabase SQL Editor. Deleting cannot be undone.

-- Step 1: look at what would be removed. Running this file changes nothing.
select c.full_name, a.applied_at, a.intake_batch
from public.applications a
join public.candidates c on c.id = a.candidate_record_id
where a.intake_batch is not null
  and a.notice_accepted_at is null
  and not exists (select 1 from public.cv_documents d where d.application_id = a.id)
order by a.applied_at;

-- Step 2: if every row above is a failed upload, select the statement below
-- (without the leading dashes) and run it. Applications go with the candidate.
-- A candidate with any other application is kept.
--
-- delete from public.candidates c
-- where exists (
--   select 1 from public.applications a
--   where a.candidate_record_id = c.id
-- )
-- and not exists (
--   select 1 from public.applications a
--   where a.candidate_record_id = c.id
--     and (a.intake_batch is null
--       or a.notice_accepted_at is not null
--       or exists (select 1 from public.cv_documents d where d.application_id = a.id))
-- );
