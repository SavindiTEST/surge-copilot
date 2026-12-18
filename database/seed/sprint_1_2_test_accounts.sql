-- =====================================================================
-- Sprint 1.2 TEST accounts (fictional, for local testing only)
--
-- Run AFTER database/migrations/sprint_1_2.sql, in the Supabase SQL Editor.
-- Creates one login per new role (SYS-01b). Safe to re-run: existing
-- emails are skipped.
--
-- Replace CHANGE_ME below with a test password before running, and do not
-- commit it. Never use a real person's password here.
-- =====================================================================

do $$
declare
  v_password text := 'CHANGE_ME';
  acct record;
  new_id uuid;
begin
  if v_password = 'CHANGE_ME' then
    raise exception 'Set a test password in v_password first';
  end if;

  for acct in
    select * from (values
      ('savindi.interviewer@test.com', 'Test Interviewer One', 'interviewer'),
      ('savindi.interviewer2@test.com', 'Test Interviewer Two', 'interviewer'),
      ('savindi.manager@test.com', 'Test Hiring Manager', 'hiring_manager'),
      ('savindi.management@test.com', 'Test Management User', 'management')
    ) as t(email, full_name, role)
  loop
    if exists (select 1 from auth.users where email = acct.email) then
      raise notice 'Skipping % (already exists)', acct.email;
      continue;
    end if;

    new_id := gen_random_uuid();

    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at,
      confirmation_token, email_change, email_change_token_new, recovery_token
    ) values (
      '00000000-0000-0000-0000-000000000000', new_id,
      'authenticated', 'authenticated', acct.email,
      extensions.crypt(v_password, extensions.gen_salt('bf')),
      now(), '{"provider":"email","providers":["email"]}', '{}',
      now(), now(), '', '', '', ''
    );

    insert into auth.identities (
      id, user_id, provider_id, identity_data, provider,
      last_sign_in_at, created_at, updated_at
    ) values (
      gen_random_uuid(), new_id, new_id::text,
      jsonb_build_object('sub', new_id::text, 'email', acct.email, 'email_verified', true),
      'email', now(), now(), now()
    );

    insert into public.profiles (id, full_name, role)
    values (new_id, acct.full_name, acct.role)
    on conflict (id) do update
      set full_name = excluded.full_name,
          role = excluded.role;
  end loop;
end $$;

-- Check: should list the 4 test accounts with their roles.
select u.email, p.full_name, p.role
from auth.users u
join public.profiles p on p.id = u.id
where u.email like 'savindi.%@test.com'
order by p.role, u.email;
