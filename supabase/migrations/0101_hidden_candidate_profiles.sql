-- A candidate who switches off "Open to opportunities" ("Hidden from
-- employers") was still readable by anyone, logged out included: 0001's read
-- policy only looked at is_live. From here a hidden profile can be read only by
-- the candidate themselves ("candidates manage own profile", 0001) and by a
-- company that already knows them: they applied to one of its roles, it
-- shortlisted them, or they have exchanged messages.
--
-- Work videos need no change: their read policy (0003) selects from
-- candidate_profiles, so it follows this rule automatically.

-- Whether the caller's own company (owner or active team member) has an
-- application, shortlist or message with this candidate. Messages sent by or to
-- former team members count, matching the shared inbox (0064, 0097).
-- Security definer so the policy below doesn't recurse through the policies on
-- the tables it reads. A caller with no company, logged out included, gets false.
create or replace function public.company_knows_candidate(target_candidate_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  with my_companies as (
    select public.employer_ids_for_user(auth.uid()) as id
  ),
  company_users as (
    select user_id as id from public.employer_profiles
      where id in (select id from my_companies)
    union
    select user_id from public.employer_team_members
      where employer_id in (select id from my_companies) and user_id is not null
    union
    select removed_user_id from public.employer_team_members
      where employer_id in (select id from my_companies) and removed_user_id is not null
  )
  select
    exists (
      select 1 from public.applications a
      join public.roles r on r.id = a.role_id
      where a.candidate_id = target_candidate_id
        and r.employer_id in (select id from my_companies)
    )
    or exists (
      select 1 from public.shortlists s
      where s.candidate_id = target_candidate_id
        and s.employer_id in (select id from my_companies)
    )
    or exists (
      select 1 from public.candidate_profiles c
      join public.messages m
        on (m.sender_id = c.user_id and m.recipient_id in (select id from company_users))
        or (m.recipient_id = c.user_id and m.sender_id in (select id from company_users))
      where c.id = target_candidate_id
    )
$$;

-- anon needs execute too: the policy below is also checked for logged-out
-- visitors (the function just returns false for them).
revoke execute on function public.company_knows_candidate(uuid) from public;
grant execute on function public.company_knows_candidate(uuid) to anon, authenticated;

-- Replaces 0001's policy of the same name.
drop policy if exists "anyone can read live candidate profiles" on public.candidate_profiles;
create policy "anyone can read live candidate profiles"
  on public.candidate_profiles for select
  using (is_live = true and (is_open_to_opportunities or public.company_knows_candidate(id)));
